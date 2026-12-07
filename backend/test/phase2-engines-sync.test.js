const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-unit-suite';

const app = require('../server');
const { getJwtSecret } = require('../utils/jwtSecret');
const runCreditEngine = require('../utils/creditEngine');
const { classifyProductInventory } = require('../utils/inventoryEngine');
const { buildSevenDaySeries } = require('../controllers/dashboardController');
const { aggregateOrderItems } = require('../controllers/orderController');
const { isStandaloneTransactionUnsupported } = require('../utils/transaction');

const Order = require('../models/Order');
const Collection = require('../models/Collection');
const Payment = require('../models/Payment');
const Product = require('../models/Product');
const Retailer = require('../models/Retailer');
const InventoryTransaction = require('../models/InventoryTransaction');

let server;
let baseUrl;

function signRoleToken(role) {
  return jwt.sign(
    { id: '000000000000000000000099', role, username: `${role}User` },
    getJwtSecret(),
    { expiresIn: '1h' }
  );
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
  await new Promise((resolve) => server.close(resolve));
});

describe('Phase 2: Consolidated Credit Engine & Inventory ABC Engine', () => {
  it('removed duplicate backend/services/creditEngine.js and exports default + named creditEngine helpers', () => {
    const duplicatePath = path.join(__dirname, '../services/creditEngine.js');
    assert.equal(fs.existsSync(duplicatePath), false);
    assert.equal(typeof runCreditEngine, 'function');
    assert.equal(typeof runCreditEngine.recalculateCreditLimit, 'function');
    assert.equal(typeof runCreditEngine.evaluateAllRetailers, 'function');
    assert.equal(typeof runCreditEngine.computeRetailerCreditLimit, 'function');
  });

  it('computes scientific credit limits with grace period, trust multipliers, floor, and ceiling', () => {
    const now = Date.UTC(2026, 5, 1);
    const oldShop = {
      shopName: 'Alpha Traders',
      creditLimit: 20000,
      createdAt: new Date(now - 90 * 24 * 60 * 60 * 1000),
      metrics: { averagePaymentDays: 5 },
    };
    const newShop = {
      shopName: 'Fresh Mart',
      creditLimit: 10000,
      createdAt: new Date(now - 10 * 24 * 60 * 60 * 1000),
      metrics: { averagePaymentDays: 5 },
    };

    const graceRes = runCreditEngine.computeRetailerCreditLimit(newShop, [{ monthlyTotal: 50000 }], now);
    assert.equal(graceRes.skippedReason, 'GRACE_PERIOD');
    assert.equal(graceRes.newLimit, 10000);

    // 3 consistent months averaging 30,000 => multiplier = 1.5 + 0.1 = 1.6 => 30000 * 1.5 * 1.6 = 72000
    const fastRes = runCreditEngine.computeRetailerCreditLimit(
      oldShop,
      [{ monthlyTotal: 30000 }, { monthlyTotal: 30000 }, { monthlyTotal: 30000 }],
      now
    );
    assert.equal(fastRes.skippedReason, null);
    assert.equal(fastRes.newLimit, 72000);

    // Floor guard (never below 5000)
    const floorRes = runCreditEngine.computeRetailerCreditLimit(
      { ...oldShop, metrics: { averagePaymentDays: 90 } },
      [{ monthlyTotal: 1000 }],
      now
    );
    assert.equal(floorRes.newLimit, 5000);

    // Ceiling guard (never above 500000)
    const capRes = runCreditEngine.computeRetailerCreditLimit(
      oldShop,
      [{ monthlyTotal: 1000000 }],
      now
    );
    assert.equal(capRes.newLimit, 500000);
  });

  it('classifies products into ABC/Dead velocity and computes dynamic ROP & alerts', () => {
    const fastProduct = {
      name: 'LED Panel 18W',
      sku: 'WIP-18W',
      inventory: { stockCount: 12, maxCapacity: 500 },
      metrics: { leadTimeDays: 7, safetyStock: 5 },
    };
    // 60 units in 30 days => 2/day => Class A, ROP = 2*7 + 5 = 19, stock 12 <= 19 => LOW + alert
    const fastResult = classifyProductInventory(fastProduct, 60);
    assert.equal(fastResult.classification, 'A');
    assert.equal(fastResult.reorderPoint, 19);
    assert.equal(fastResult.restockStatus, 'LOW');
    assert.ok(fastResult.alert && fastResult.alert.sku === 'WIP-18W');

    const deadProduct = {
      name: 'Legacy Switch',
      sku: 'OLD-SW',
      inventory: { stockCount: 40, maxCapacity: 500 },
      metrics: { leadTimeDays: 7, safetyStock: 5 },
    };
    const deadResult = classifyProductInventory(deadProduct, 0);
    assert.equal(deadResult.classification, 'Dead');
    assert.equal(deadResult.restockStatus, 'OVERSTOCK');
    assert.equal(deadResult.alert, null);
  });
});

describe('Phase 2: Dashboard Trend Aggregation, Order Merging & Transaction Fallback', () => {
  it('builds a contiguous 7-day trend series from sparse aggregation rows', () => {
    const fixedNow = new Date(2026, 4, 10, 12, 0, 0); // May 10, 2026
    const series = buildSevenDaySeries(
      [{ _id: '2026-05-10', total: 15000 }, { _id: '2026-05-08', total: 4200 }],
      [{ _id: '2026-05-10', total: 9000 }],
      fixedNow
    );
    assert.equal(series.length, 7);
    assert.equal(series[6].Sales, 15000);
    assert.equal(series[6].Collection, 9000);
    assert.equal(series[4].Sales, 4200);
    assert.equal(series[0].Sales, 0);
    assert.equal(series[0].Collection, 0);
  });

  it('aggregates duplicate product lines in order payloads and rejects invalid quantities', () => {
    const merged = aggregateOrderItems([
      { product: 'p1', quantity: 2 },
      { productId: 'p1', qty: 3 },
      { id: 'p2', quantity: 4 },
    ]);
    assert.deepEqual(merged, [
      { product: 'p1', quantity: 5 },
      { product: 'p2', quantity: 4 },
    ]);

    assert.throws(
      () => aggregateOrderItems([{ product: 'p1', quantity: 0 }]),
      (err) => err.statusCode === 400
    );
  });

  it('detects standalone MongoDB transaction-unsupported errors without swallowing domain errors', () => {
    assert.equal(isStandaloneTransactionUnsupported({ code: 20, message: 'IllegalOperation' }), true);
    assert.equal(
      isStandaloneTransactionUnsupported(new Error('Transaction numbers are only allowed on a replica set member or mongos')),
      true
    );
    assert.equal(isStandaloneTransactionUnsupported(new Error('Insufficient stock for LED Panel')), false);
  });
});

describe('Phase 2: Schema Indexes, clientSyncId & Route Ordering', () => {
  it('declares sparse unique clientSyncId and compound indexes across core ERP models', () => {
    const hasIndex = (model, keySubset, requireUniqueSparse = false) => {
      const indexes = model.schema.indexes();
      return indexes.some(([keys, opts]) => {
        const keysMatch = Object.entries(keySubset).every(([k, v]) => keys[k] === v);
        if (!keysMatch) return false;
        if (requireUniqueSparse) return Boolean(opts?.unique && opts?.sparse);
        return true;
      });
    };

    assert.equal(hasIndex(Order, { clientSyncId: 1 }, true), true);
    assert.equal(hasIndex(Order, { retailer: 1, status: 1, createdAt: -1 }), true);
    assert.equal(hasIndex(Collection, { clientSyncId: 1 }, true), true);
    assert.equal(hasIndex(Collection, { salesman: 1, createdAt: -1 }), true);
    assert.equal(hasIndex(Payment, { clientSyncId: 1 }, true), true);
    assert.equal(hasIndex(Payment, { retailer: 1, createdAt: -1 }), true);
    assert.equal(hasIndex(Product, { category: 1, isActive: 1 }), true);
    assert.equal(hasIndex(Retailer, { assignedSalesman: 1, isActive: 1 }), true);
    assert.equal(hasIndex(Retailer, { creditFrozen: 1, outstandingBalance: -1 }), true);
    assert.equal(hasIndex(InventoryTransaction, { productId: 1, createdAt: -1 }), true);
  });

  it('routes /api/suppliers/purchase-orders to PO handlers (not shadowed by /:id)', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    const salesmanToken = signRoleToken('Salesman');
    try {
      // POST /api/suppliers/purchase-orders should hit authorize('Admin','Boss','Manager','Warehouse') -> 403 for Salesman
      const res = await fetch(`${baseUrl}/api/suppliers/purchase-orders`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${salesmanToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ supplierId: '507f1f77bcf86cd799439011', items: [] }),
      });
      assert.equal(res.status, 403);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  it('web offlineSync utility assigns UUID clientSyncId and preserves failed records for safe retry', async () => {
    const moduleUrl = pathToFileURL(path.join(__dirname, '../../frontend/src/utils/offlineSync.js')).href;
    const {
      generateClientSyncId,
      enqueueOfflineCollection,
      flushOfflineCollections,
      readOfflineCollections,
    } = await import(moduleUrl);

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    assert.match(generateClientSyncId(), uuidRegex);

    const store = new Map();
    const mockStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };

    const r1 = enqueueOfflineCollection({ clientId: 'shop-1', amount: 500, mode: 'Cash' }, mockStorage);
    const r2 = enqueueOfflineCollection({ clientId: 'shop-2', amount: 1200, mode: 'UPI' }, mockStorage);
    assert.match(r1.clientSyncId, uuidRegex);
    assert.notEqual(r1.clientSyncId, r2.clientSyncId);

    const sentHeaders = [];
    const mockApi = {
      post: async (_url, body, config) => {
        sentHeaders.push(config?.headers?.['Idempotency-Key']);
        if (body.clientId === 'shop-1') {
          return { status: 201, data: { success: true } };
        }
        throw new Error('Transient network failure');
      },
    };

    const firstFlush = await flushOfflineCollections(mockApi, mockStorage);
    assert.deepEqual(firstFlush, { attempted: 2, synced: 1, failed: 1 });
    assert.deepEqual(sentHeaders, [r1.clientSyncId, r2.clientSyncId]);

    // Failed item must remain queued with the exact same clientSyncId for idempotent retry
    const remaining = readOfflineCollections(mockStorage);
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].clientSyncId, r2.clientSyncId);

    // Retry succeeds (including 200 duplicate replay) and empties queue
    const retryFlush = await flushOfflineCollections(
      { post: async () => ({ status: 200, data: { success: true, duplicate: true } }) },
      mockStorage
    );
    assert.deepEqual(retryFlush, { attempted: 1, synced: 1, failed: 0 });
    assert.equal(readOfflineCollections(mockStorage).length, 0);
  });
});
