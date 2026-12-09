const OFFLINE_COLLECTIONS_KEY = 'offlineCollections';
const OFFLINE_DEAD_LETTER_KEY = 'offlineCollectionsDeadLetter';

let isFlushingCollections = false;

/**
 * Generates a deterministic RFC 4122 v4 UUID suitable as a clientSyncId idempotency key.
 */
export function generateClientSyncId() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'));
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10, 16).join('')}`;
}

export function readOfflineCollections(storage = window.localStorage) {
  try {
    const raw = storage.getItem(OFFLINE_COLLECTIONS_KEY);
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function readDeadLetterCollections(storage = window.localStorage) {
  try {
    const raw = storage.getItem(OFFLINE_DEAD_LETTER_KEY);
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function clearDeadLetterCollections(storage = window.localStorage) {
  storage.removeItem(OFFLINE_DEAD_LETTER_KEY);
}

export function enqueueOfflineCollection(payload, storage = window.localStorage) {
  const queue = readOfflineCollections(storage);
  const syncId = payload.clientSyncId || generateClientSyncId();
  const existingIdx = queue.findIndex((item) => item.clientSyncId === syncId);
  if (existingIdx >= 0) {
    return queue[existingIdx];
  }
  const record = {
    ...payload,
    clientSyncId: syncId,
    isOffline: true,
    retryCount: Number(payload.retryCount || 0),
    queuedAt: payload.queuedAt || new Date().toISOString(),
  };
  queue.push(record);
  storage.setItem(OFFLINE_COLLECTIONS_KEY, JSON.stringify(queue));
  return record;
}

function isPermanentClientError(errOrRes) {
  const status = errOrRes?.response?.status ?? errOrRes?.status;
  if (typeof status !== 'number') return false;
  // 408 Request Timeout and 429 Too Many Requests are retryable; other 4xx are permanent validation/auth errors
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/**
 * Flushes queued offline collections with idempotent clientSyncId + Idempotency-Key header.
 * - Uses a concurrency mutex to prevent parallel double-flushes.
 * - Keeps transient network/5xx/408/429 failures in the retry queue with the same clientSyncId.
 * - Quarantines permanent 4xx poison-pill failures into offlineCollectionsDeadLetter so they don't loop forever.
 */
export async function flushOfflineCollections(apiClient, storage = window.localStorage) {
  if (isFlushingCollections) {
    return { attempted: 0, synced: 0, failed: 0 };
  }

  const queue = readOfflineCollections(storage);
  if (queue.length === 0) {
    return { attempted: 0, synced: 0, failed: 0 };
  }

  isFlushingCollections = true;
  try {
    const normalizedQueue = queue.map((record) => ({
      ...record,
      clientSyncId: record.clientSyncId || generateClientSyncId(),
      isOffline: true,
      retryCount: Number(record.retryCount || 0),
    }));
    storage.setItem(OFFLINE_COLLECTIONS_KEY, JSON.stringify(normalizedQueue));

    const remaining = [];
    const deadLetters = readDeadLetterCollections(storage);
    let synced = 0;

    for (const record of normalizedQueue) {
      try {
        const res = await apiClient.post('/collections', record, {
          headers: { 'Idempotency-Key': record.clientSyncId },
        });
        if (res && (res.status === 200 || res.status === 201 || res.data?.success)) {
          synced += 1;
        } else if (isPermanentClientError(res)) {
          deadLetters.push({
            ...record,
            failedAt: new Date().toISOString(),
            lastError: res?.data?.message || `HTTP ${res?.status}`,
          });
        } else {
          remaining.push({
            ...record,
            retryCount: (record.retryCount || 0) + 1,
            lastError: res?.data?.message || 'Unexpected response',
          });
        }
      } catch (err) {
        if (isPermanentClientError(err)) {
          deadLetters.push({
            ...record,
            failedAt: new Date().toISOString(),
            lastError: err?.response?.data?.message || err?.message || `HTTP ${err?.response?.status}`,
          });
        } else {
          remaining.push({
            ...record,
            retryCount: (record.retryCount || 0) + 1,
            lastError: err?.response?.data?.message || err?.message || 'Network error',
          });
        }
      }
    }

    if (remaining.length === 0) {
      storage.removeItem(OFFLINE_COLLECTIONS_KEY);
    } else {
      storage.setItem(OFFLINE_COLLECTIONS_KEY, JSON.stringify(remaining));
    }

    if (deadLetters.length > 0) {
      storage.setItem(OFFLINE_DEAD_LETTER_KEY, JSON.stringify(deadLetters));
    }

    return {
      attempted: normalizedQueue.length,
      synced,
      failed: remaining.length,
    };
  } finally {
    isFlushingCollections = false;
  }
}
