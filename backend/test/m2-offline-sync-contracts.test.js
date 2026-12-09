const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-unit-suite';

const app = require('../server');
const mongoose = require('mongoose');
const { getJwtSecret } = require('../utils/jwtSecret');
const Product = require('../models/Product');
const User = require('../models/User');

let server;
let baseUrl;

function signRoleToken(role, id = '507f1f77bcf86cd799439011') {
  return jwt.sign({ id, role, username: `m2_${role.toLowerCase()}` }, getJwtSecret(), {
    expiresIn: '1h',
  });
}

before(async () => {
  await new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

describe('M2: Barcode Lookup Endpoint (F-13)', () => {
  it('resolves GET /api/products/barcode/:barcode by SKU/productCode and returns 404 when missing', async () => {
    const token = signRoleToken('Warehouse');
    const origFindOne = Product.findOne;
    const origUserFindById = User.findById;
    const origReadyStateDescriptor = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');

    try {
      Object.defineProperty(mongoose.connection, 'readyState', {
        value: 1,
        configurable: true,
        writable: true,
      });
      User.findById = () => ({
        select: async () => ({
          _id: '507f1f77bcf86cd799439011',
          role: 'Warehouse',
          username: 'm2_warehouse',
          isActive: true,
          tokenVersion: 0,
        }),
      });

      // Unauthenticated -> 401
      const unauth = await fetch(`${baseUrl}/api/products/barcode/WP-LED-9W`);
      assert.equal(unauth.status, 401);

      // Found -> 200
      Product.findOne = () => ({
        lean: async () => ({
          _id: '507f1f77bcf86cd799439099',
          name: 'Wipro 9W LED',
          sku: 'WP-LED-9W',
          basePrice: 120,
          inventory: { stockCount: 45, physicalPath: 'Zone A > Rack 1' },
        }),
      });
      const found = await fetch(`${baseUrl}/api/products/barcode/wp-led-9w`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(found.status, 200);
      const body = await found.json();
      assert.equal(body.success, true);
      assert.equal(body.sku, 'WP-LED-9W');
      assert.equal(body.data.sku, 'WP-LED-9W');

      // Missing -> 404
      Product.findOne = () => ({ lean: async () => null });
      const missing = await fetch(`${baseUrl}/api/products/barcode/DOES-NOT-EXIST`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(missing.status, 404);
    } finally {
      Product.findOne = origFindOne;
      User.findById = origUserFindById;
      if (origReadyStateDescriptor) {
        Object.defineProperty(mongoose.connection, 'readyState', origReadyStateDescriptor);
      } else {
        delete mongoose.connection.readyState;
      }
    }
  });
});

describe('M2: Web Offline Sync Dead-Letter Quarantine, Dedup & Mutex (F-14)', () => {
  it('quarantines permanent 4xx errors, preserves 5xx retries with same clientSyncId, and deduplicates enqueue', async () => {
    const moduleUrl = pathToFileURL(path.join(__dirname, '../../frontend/src/utils/offlineSync.js')).href;
    const {
      enqueueOfflineCollection,
      flushOfflineCollections,
      readOfflineCollections,
      readDeadLetterCollections,
      clearDeadLetterCollections,
    } = await import(moduleUrl);

    const store = new Map();
    const mockStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };

    const rBad = enqueueOfflineCollection({ clientId: 'bad-400', amount: -5, mode: 'Cash' }, mockStorage);
    const rTransient = enqueueOfflineCollection({ clientId: 'retry-503', amount: 1000, mode: 'UPI' }, mockStorage);
    // Duplicate enqueue with same clientSyncId must not duplicate queue entry
    enqueueOfflineCollection({ clientSyncId: rTransient.clientSyncId, clientId: 'retry-503', amount: 1000, mode: 'UPI' }, mockStorage);
    assert.equal(readOfflineCollections(mockStorage).length, 2);

    const mockApi = {
      post: async (_url, body) => {
        if (body.clientId === 'bad-400') {
          const err = new Error('Validation failed');
          err.response = { status: 400, data: { message: 'Positive amount required' } };
          throw err;
        }
        const err = new Error('Service unavailable');
        err.response = { status: 503, data: { message: 'DB temporarily offline' } };
        throw err;
      },
    };

    const result = await flushOfflineCollections(mockApi, mockStorage);
    assert.deepEqual(result, { attempted: 2, synced: 0, failed: 1 });

    // Permanent 400 moved to dead-letter queue; 503 stays in retry queue with same clientSyncId
    const remaining = readOfflineCollections(mockStorage);
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].clientSyncId, rTransient.clientSyncId);
    assert.equal(remaining[0].retryCount, 1);

    const dead = readDeadLetterCollections(mockStorage);
    assert.equal(dead.length, 1);
    assert.equal(dead[0].clientSyncId, rBad.clientSyncId);
    assert.match(dead[0].lastError, /Positive amount required/);

    clearDeadLetterCollections(mockStorage);
    assert.equal(readDeadLetterCollections(mockStorage).length, 0);
  });

  it('prevents concurrent overlapping flushOfflineCollections executions via mutex', async () => {
    const moduleUrl = pathToFileURL(path.join(__dirname, '../../frontend/src/utils/offlineSync.js')).href;
    const { enqueueOfflineCollection, flushOfflineCollections } = await import(moduleUrl);

    const store = new Map();
    const mockStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };

    enqueueOfflineCollection({ clientId: 'shop-mutex', amount: 750, mode: 'Cash' }, mockStorage);

    let callCount = 0;
    const slowApi = {
      post: async () => {
        callCount += 1;
        await new Promise((r) => setTimeout(r, 40));
        return { status: 201, data: { success: true } };
      },
    };

    const [first, second] = await Promise.all([
      flushOfflineCollections(slowApi, mockStorage),
      flushOfflineCollections(slowApi, mockStorage),
    ]);

    assert.equal(callCount, 1);
    assert.deepEqual(first, { attempted: 1, synced: 1, failed: 0 });
    assert.deepEqual(second, { attempted: 0, synced: 0, failed: 0 });
  });
});
