const OFFLINE_COLLECTIONS_KEY = 'offlineCollections';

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

export function enqueueOfflineCollection(payload, storage = window.localStorage) {
  const queue = readOfflineCollections(storage);
  const record = {
    ...payload,
    clientSyncId: payload.clientSyncId || generateClientSyncId(),
    isOffline: true,
    queuedAt: payload.queuedAt || new Date().toISOString(),
  };
  queue.push(record);
  storage.setItem(OFFLINE_COLLECTIONS_KEY, JSON.stringify(queue));
  return record;
}

/**
 * Flushes queued offline collections with idempotent clientSyncId + Idempotency-Key header.
 * Keeps failed items in localStorage so retries never drop or duplicate records.
 */
export async function flushOfflineCollections(apiClient, storage = window.localStorage) {
  const queue = readOfflineCollections(storage);
  if (queue.length === 0) {
    return { attempted: 0, synced: 0, failed: 0 };
  }

  // Ensure legacy queued items receive a stable clientSyncId before the first sync attempt
  const normalizedQueue = queue.map((record) => ({
    ...record,
    clientSyncId: record.clientSyncId || generateClientSyncId(),
    isOffline: true,
  }));
  storage.setItem(OFFLINE_COLLECTIONS_KEY, JSON.stringify(normalizedQueue));

  const remaining = [];
  let synced = 0;

  for (const record of normalizedQueue) {
    try {
      const res = await apiClient.post('/collections', record, {
        headers: { 'Idempotency-Key': record.clientSyncId },
      });
      if (res && (res.status === 200 || res.status === 201 || res.data?.success)) {
        synced += 1;
      } else {
        remaining.push(record);
      }
    } catch {
      remaining.push(record);
    }
  }

  if (remaining.length === 0) {
    storage.removeItem(OFFLINE_COLLECTIONS_KEY);
  } else {
    storage.setItem(OFFLINE_COLLECTIONS_KEY, JSON.stringify(remaining));
  }

  return {
    attempted: normalizedQueue.length,
    synced,
    failed: remaining.length,
  };
}
