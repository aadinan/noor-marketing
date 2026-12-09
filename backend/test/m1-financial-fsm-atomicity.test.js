const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-unit-suite';

const app = require('../server');
const { getJwtSecret } = require('../utils/jwtSecret');
const {
  assertValidOrderTransition,
  assertGenericStatusEndpointAllowed,
  STOCK_RESERVED_STATUSES,
} = require('../utils/orderStateMachine');
const {
  assertValidPaymentTransition,
} = require('../services/ledgerService');
const {
  ALLOWED_PO_STATUSES,
  assertValidPoTransition,
} = require('../controllers/purchaseOrderController');
const runCreditEngine = require('../utils/creditEngine');
const { calculateCreditAging } = require('../utils/creditAging');
const { classifyProductInventory } = require('../utils/inventoryEngine');
const {
  isValidCoordinate,
  haversineDistanceMeters,
  getIstDayRange,
} = require('../utils/geofence');
const {
  runInTransaction,
  runWithCompensatingRollback,
} = require('../utils/transaction');

const Order = require('../models/Order');
const Retailer = require('../models/Retailer');
const PurchaseOrder = require('../models/PurchaseOrder');

let server;
let baseUrl;

function signRoleToken(role, id = '507f1f77bcf86cd799439011') {
  return jwt.sign({ id, role, username: `m1_${role.toLowerCase()}` }, getJwtSecret(), {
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

describe('M1: Order FSM, Delivery Failed, Generic Endpoint Guards & Schema', () => {
  it('supports Delivery Failed re-dispatch and atomic cancellation from Out for Delivery / Delivery Failed', () => {
    assert.equal(assertValidOrderTransition('Out for Delivery', 'Delivery Failed', 'Salesman'), true);
    assert.equal(assertValidOrderTransition('Out for Delivery', 'Delivery Failed', 'Warehouse'), true);
    assert.equal(assertValidOrderTransition('Out for Delivery', 'Delivery Failed', 'Manager'), true);
    assert.equal(assertValidOrderTransition('Delivery Failed', 'Packed', 'Warehouse'), true);
    assert.equal(assertValidOrderTransition('Delivery Failed', 'Packed', 'Manager'), true);
    assert.equal(assertValidOrderTransition('Out for Delivery', 'Cancelled', 'Boss'), true);
    assert.equal(assertValidOrderTransition('Delivery Failed', 'Cancelled', 'Manager'), true);

    // Boss remains excluded from warehouse fulfillment stages
    assert.throws(
      () => assertValidOrderTransition('Processing', 'Packed', 'Boss'),
      (err) => err.statusCode === 403
    );
    assert.throws(
      () => assertValidOrderTransition('Packed', 'Out for Delivery', 'Boss'),
      (err) => err.statusCode === 403
    );
    assert.throws(
      () => assertValidOrderTransition('Delivery Failed', 'Packed', 'Boss'),
      (err) => err.statusCode === 403
    );

    assert.deepEqual(
      [...STOCK_RESERVED_STATUSES],
      ['Processing', 'Packed', 'Out for Delivery', 'Delivery Failed']
    );
  });

  it('blocks Pending -> Processing and * -> Cancelled on generic status endpoints', () => {
    assert.throws(
      () => assertGenericStatusEndpointAllowed('Pending', 'Processing'),
      (err) => err.statusCode === 400
    );
    assert.throws(
      () => assertGenericStatusEndpointAllowed('Processing', 'Cancelled'),
      (err) => err.statusCode === 400
    );
    assert.throws(
      () => assertGenericStatusEndpointAllowed('Delivery Failed', 'Cancelled'),
      (err) => err.statusCode === 400
    );
    assert.equal(assertGenericStatusEndpointAllowed('Processing', 'Packed'), true);
    assert.equal(assertGenericStatusEndpointAllowed('Out for Delivery', 'Delivery Failed'), true);
    assert.equal(assertGenericStatusEndpointAllowed('Delivery Failed', 'Packed'), true);
  });

  it('removed duplicate PUT /api/manager/order-status/:id route', async () => {
    const managerToken = signRoleToken('Manager');
    const res = await fetch(`${baseUrl}/api/manager/order-status/507f1f77bcf86cd799439012`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${managerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ status: 'Packed' }),
    });
    assert.equal(res.status, 404);
  });

  it('declares paymentTerms and Delivery Failed on OrderSchema', () => {
    const statusEnum = Order.schema.path('status').enumValues;
    assert.ok(statusEnum.includes('Delivery Failed'));
    const paymentTermsEnum = Order.schema.path('paymentTerms').enumValues;
    assert.deepEqual(paymentTermsEnum, ['Credit', 'Ready Cash']);
  });
});

describe('M1: Payment FSM & PurchaseOrder Enum/FSM', () => {
  it('enforces strict Payment FSM with terminal CLEARED and BOUNCED states', () => {
    assert.equal(assertValidPaymentTransition('COLLECTED', 'VERIFIED'), true);
    assert.equal(assertValidPaymentTransition('COLLECTED', 'CLEARED'), true);
    assert.equal(assertValidPaymentTransition('COLLECTED', 'BOUNCED'), true);
    assert.equal(assertValidPaymentTransition('VERIFIED', 'CLEARED'), true);
    assert.equal(assertValidPaymentTransition('VERIFIED', 'BOUNCED'), true);

    assert.throws(
      () => assertValidPaymentTransition('CLEARED', 'BOUNCED'),
      (err) => err.statusCode === 400
    );
    assert.throws(
      () => assertValidPaymentTransition('BOUNCED', 'CLEARED'),
      (err) => err.statusCode === 400
    );
    assert.throws(
      () => assertValidPaymentTransition('BOUNCED', 'BOUNCED'),
      (err) => err.statusCode === 400
    );
  });

  it('unifies PurchaseOrder status enum and blocks re-receipt of COMPLETED/CANCELLED POs', () => {
    const modelEnum = PurchaseOrder.schema.path('status').enumValues;
    assert.deepEqual(modelEnum, ['DRAFT', 'ORDERED', 'PARTIALLY_RECEIVED', 'COMPLETED', 'CANCELLED']);
    assert.deepEqual(ALLOWED_PO_STATUSES, modelEnum);

    assert.equal(assertValidPoTransition('DRAFT', 'ORDERED'), true);
    assert.equal(assertValidPoTransition('ORDERED', 'PARTIALLY_RECEIVED'), true);
    assert.equal(assertValidPoTransition('PARTIALLY_RECEIVED', 'COMPLETED'), true);

    assert.throws(
      () => assertValidPoTransition('COMPLETED', 'COMPLETED'),
      (err) => err.statusCode === 400
    );
    assert.throws(
      () => assertValidPoTransition('CANCELLED', 'COMPLETED'),
      (err) => err.statusCode === 400
    );
    assert.throws(
      () => assertValidPoTransition('DRAFT', 'PARTIAL_RECEIVED'),
      (err) => err.statusCode === 400
    );
  });
});

describe('M1: Credit Engine, Credit Aging, Inventory Engine & Geofence Fixes', () => {
  it('preserves manual credit limits, uses fixed 3-month AMV denominator, and smooths payment days', () => {
    assert.ok(Retailer.schema.path('metrics.isManualLimit'));
    assert.ok(Retailer.schema.path('metrics.manualLimitValue'));
    assert.ok(Retailer.schema.path('creditTermsDays'));

    const now = Date.UTC(2026, 5, 1);
    const manualShop = {
      shopName: 'Manual Override Mart',
      creditLimit: 75000,
      createdAt: new Date(now - 120 * 24 * 60 * 60 * 1000),
      metrics: { isManualLimit: true, manualLimitValue: 75000, averagePaymentDays: 10 },
    };

    const manualRes = runCreditEngine.computeRetailerCreditLimit(manualShop, [{ monthlyTotal: 1000 }], now);
    assert.equal(manualRes.skippedReason, 'MANUAL_LIMIT');
    assert.equal(manualRes.newLimit, 75000);

    // 1 month with 60,000 sales -> fixed 3-month AMV = 20,000 (not 60,000!)
    const autoShop = {
      shopName: 'Auto Shop',
      creditLimit: 10000,
      createdAt: new Date(now - 120 * 24 * 60 * 60 * 1000),
      metrics: { isManualLimit: false, averagePaymentDays: 30 },
    };
    const oneMonthRes = runCreditEngine.computeRetailerCreditLimit(autoShop, [{ monthlyTotal: 60000 }], now);
    assert.equal(oneMonthRes.averageMonthlySales, 20000);
    assert.equal(oneMonthRes.newLimit, 30000); // 20000 * 1.5 * 1.0

    // Smoothed averagePaymentDays
    assert.equal(runCreditEngine.computeUpdatedAveragePaymentDays(30, 10), 24);
  });

  it('computes FIFO credit aging buckets, guards Invalid Date, and respects zero creditTermsDays', () => {
    const now = new Date('2026-06-01T00:00:00.000Z');
    const daysAgo = (d) => new Date(now.getTime() - d * 24 * 60 * 60 * 1000).toISOString();

    const retailers = [
      {
        _id: 'r-fifo',
        shopName: 'FIFO Traders',
        ownerName: 'F',
        phoneNumber: '9000000010',
        outstandingBalance: 15000,
        creditTermsDays: 0,
        metrics: { lastPaymentDate: 'not-a-valid-date' },
      },
      {
        _id: 'r-bad-date',
        shopName: 'Bad Date Shop',
        ownerName: 'G',
        phoneNumber: '9000000011',
        outstandingBalance: 4000,
        metrics: { lastPaymentDate: 'invalid-date' },
      },
    ];

    const ordersByRetailer = new Map([
      [
        'r-fifo',
        [
          { netPayable: 10000, createdAt: daysAgo(10) }, // 0-30 bucket: 10000
          { netPayable: 8000, createdAt: daysAgo(45) },  // 31-60 bucket: 5000 remaining
        ],
      ],
    ]);

    const report = calculateCreditAging(retailers, now, ordersByRetailer);
    assert.equal(report.summary.days0to30, 14000); // 10000 FIFO + 4000 fallback (now)
    assert.equal(report.summary.days31to60, 5000);
    assert.equal(report.summary.totalOutstanding, 19000);

    const fifoRow = report.retailers.find((r) => r._id === 'r-fifo');
    assert.equal(fifoRow.creditTermsDays, 0);
    assert.equal(fifoRow.daysOutstanding, 45);
    assert.equal(fifoRow.daysOverdue, 45);

    const badDateRow = report.retailers.find((r) => r._id === 'r-bad-date');
    assert.equal(Number.isNaN(badDateRow.daysOutstanding), false);
    assert.equal(badDateRow.daysOutstanding, 0);
  });

  it('respects explicit zero leadTimeDays and safetyStock in inventoryEngine', () => {
    const product = {
      name: 'Zero Buffer Item',
      sku: 'ZB-1',
      inventory: { stockCount: 5, maxCapacity: 100 },
      metrics: { leadTimeDays: 0, safetyStock: 0 },
    };
    const res = classifyProductInventory(product, 30); // 1/day, ROP = ceil(1*0 + 0) = 0
    assert.equal(res.reorderPoint, 0);
    assert.equal(res.restockStatus, 'OK');
  });

  it('rejects null/empty coordinates, clamps antipodal Haversine, and computes IST EOD boundaries', () => {
    assert.equal(isValidCoordinate({ lat: null, lng: 72.8 }), false);
    assert.equal(isValidCoordinate({ lat: '', lng: 72.8 }), false);
    assert.equal(isValidCoordinate({ lat: 19.07, lng: '' }), false);
    assert.equal(isValidCoordinate({ lat: 0, lng: 0 }), true);

    const antipodal = haversineDistanceMeters({ lat: 0, lng: 0 }, { lat: 0, lng: 180 });
    assert.equal(Number.isFinite(antipodal), true);
    assert.ok(antipodal > 20000000);

    // 2026-06-01T00:30:00+05:30 is 2026-05-31T19:00:00.000Z -> IST date key 2026-06-01
    const range = getIstDayRange(new Date('2026-05-31T19:00:00.000Z'));
    assert.equal(range.istDateKey, '2026-06-01');
    assert.equal(range.startUtc.toISOString(), '2026-05-31T18:30:00.000Z');
    assert.equal(range.endUtc.toISOString(), '2026-06-01T18:29:59.999Z');
  });
});

describe('M1: Transaction Production Guard & Compensating Rollback', () => {
  it('runs registered compensations in LIFO order on failure and skips them on success', async () => {
    const log = [];
    await assert.rejects(
      () =>
        runWithCompensatingRollback(async (_session, { registerCompensation }) => {
          log.push('step1');
          registerCompensation(async () => log.push('undo1'));
          log.push('step2');
          registerCompensation(async () => log.push('undo2'));
          throw new Error('simulated failure');
        }),
      /simulated failure/
    );
    assert.deepEqual(log, ['step1', 'step2', 'undo2', 'undo1']);

    const okLog = [];
    const value = await runWithCompensatingRollback(async (_session, { registerCompensation }) => {
      okLog.push('step1');
      registerCompensation(async () => okLog.push('undo1'));
      return 'done';
    });
    assert.equal(value, 'done');
    assert.deepEqual(okLog, ['step1']);
  });

  it('fails fast with 503 on standalone MongoDB in production unless ALLOW_STANDALONE_MONGO_IN_PROD=true', async () => {
    const origStartSession = mongoose.startSession;
    const prevNodeEnv = process.env.NODE_ENV;
    const prevAllow = process.env.ALLOW_STANDALONE_MONGO_IN_PROD;

    mongoose.startSession = async () => ({
      withTransaction: async () => {
        const err = new Error('Transaction numbers are only allowed on a replica set member or mongos');
        err.code = 20;
        throw err;
      },
      endSession: async () => {},
    });

    try {
      process.env.NODE_ENV = 'production';
      delete process.env.ALLOW_STANDALONE_MONGO_IN_PROD;

      await assert.rejects(
        () => runInTransaction(async () => 'should-not-run'),
        (err) => err.statusCode === 503 && /replica set/i.test(err.message)
      );

      process.env.ALLOW_STANDALONE_MONGO_IN_PROD = 'true';
      const fallbackResult = await runInTransaction(async (session) => {
        assert.equal(session, null);
        return 'fallback-ok';
      });
      assert.equal(fallbackResult, 'fallback-ok');
    } finally {
      mongoose.startSession = origStartSession;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevAllow === undefined) delete process.env.ALLOW_STANDALONE_MONGO_IN_PROD;
      else process.env.ALLOW_STANDALONE_MONGO_IN_PROD = prevAllow;
    }
  });
});
