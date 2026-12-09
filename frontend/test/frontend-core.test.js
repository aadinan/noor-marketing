import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  generateClientSyncId,
  enqueueOfflineCollection,
  readOfflineCollections,
  readDeadLetterCollections,
  clearDeadLetterCollections,
  flushOfflineCollections,
} from '../src/utils/offlineSync.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function createMockStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

describe('Frontend Core: Offline Sync Queue & Retry Classification', () => {
  let storage;

  beforeEach(() => {
    storage = createMockStorage();
    clearDeadLetterCollections(storage);
  });

  it('generates RFC 4122 v4 UUIDs for clientSyncId', () => {
    const id = generateClientSyncId();
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  });

  it('deduplicates enqueued collections by clientSyncId, quarantines 4xx, and keeps 5xx for retry', async () => {
    const badSyncId = '550e8400-e29b-41d4-a716-446655440099';
    const retrySyncId = '550e8400-e29b-41d4-a716-446655440100';

    enqueueOfflineCollection({ clientSyncId: badSyncId, amount: 500, mode: 'Cash' }, storage);
    enqueueOfflineCollection({ clientSyncId: badSyncId, amount: 500, mode: 'Cash' }, storage);
    enqueueOfflineCollection({ clientSyncId: retrySyncId, amount: 900, mode: 'UPI' }, storage);
    assert.equal(readOfflineCollections(storage).length, 2);

    const mockApi = {
      async post(_url, body) {
        if (body.clientSyncId === badSyncId) {
          const err = new Error('Validation error');
          err.response = { status: 400, data: { message: 'Invalid retailer' } };
          throw err;
        }
        const err = new Error('Service Unavailable');
        err.response = { status: 503 };
        throw err;
      },
    };

    const result = await flushOfflineCollections(mockApi, storage);
    assert.deepEqual(result, { attempted: 2, synced: 0, failed: 1 });
    assert.equal(readOfflineCollections(storage).length, 1);
    assert.equal(readOfflineCollections(storage)[0].clientSyncId, retrySyncId);
    assert.equal(readDeadLetterCollections(storage).length, 1);
    assert.equal(readDeadLetterCollections(storage)[0].clientSyncId, badSyncId);
  });
});

describe('Frontend Core: API Client & Route Guard Invariants', () => {
  it('axios.js configures 15s timeout and global 401 session cleanup', () => {
    const axiosSrc = fs.readFileSync(path.join(__dirname, '../src/api/axios.js'), 'utf8');
    assert.match(axiosSrc, /timeout:\s*15000/);
    assert.match(axiosSrc, /status\s*===\s*401/);
    assert.match(axiosSrc, /localStorage\.removeItem\(['"]token['"]\)/);
    assert.match(axiosSrc, /localStorage\.removeItem\(['"]user['"]\)/);
  });

  it('ProtectedRoute.jsx guards JSON.parse and verifies token presence', () => {
    const guardSrc = fs.readFileSync(path.join(__dirname, '../src/components/ProtectedRoute.jsx'), 'utf8');
    assert.match(guardSrc, /localStorage\.getItem\(['"]token['"]\)/);
    assert.match(guardSrc, /try\s*\{[\s\S]*JSON\.parse/);
  });

  it('ProductFinder.jsx uses /products with keyword param instead of dead /products/search', () => {
    const finderSrc = fs.readFileSync(path.join(__dirname, '../src/components/ProductFinder.jsx'), 'utf8');
    assert.doesNotMatch(finderSrc, /\/products\/search/);
    assert.match(finderSrc, /['"]\/products['"]/);
    assert.match(finderSrc, /keyword/);
  });
});
