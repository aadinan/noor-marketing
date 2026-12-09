const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { body } = require('express-validator');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-unit-suite';

const { errorHandler } = require('../middleware/errorHandler');
const { validateRequest } = require('../middleware/validationMiddleware');
const dashboardController = require('../controllers/dashboardController');
const inventoryController = require('../controllers/inventoryController');
const creditController = require('../controllers/creditController');

const Order = require('../models/Order');
const Payment = require('../models/Payment');
const Collection = require('../models/Collection');
const Product = require('../models/Product');
const Retailer = require('../models/Retailer');
const StockException = require('../models/StockException');
const AuditLog = require('../models/AuditLog');

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

describe('M4: errorHandler & validationMiddleware Coverage (F-21)', () => {
  it('maps CastError (404), duplicate key 11000 (409), ValidationError (422), and generic 500', () => {
    const origConsoleError = console.error;
    console.error = () => {};
    try {
      const resCast = mockRes();
      errorHandler({ name: 'CastError', message: 'Cast to ObjectId failed' }, { method: 'GET', path: '/orders/bad' }, resCast, () => {});
      assert.equal(resCast.statusCode, 404);
      assert.equal(resCast.body.success, false);

      const resDup = mockRes();
      errorHandler({ code: 11000, message: 'E11000 duplicate key' }, { method: 'POST', path: '/products' }, resDup, () => {});
      assert.equal(resDup.statusCode, 409);

      const resVal = mockRes();
      errorHandler(
        { name: 'ValidationError', errors: { name: { message: 'Name is required' } }, message: 'Validation failed' },
        { method: 'POST', path: '/products' },
        resVal,
        () => {}
      );
      assert.equal(resVal.statusCode, 422);
      assert.match(resVal.body.message, /Name is required/);

      const resCustom = mockRes();
      errorHandler({ statusCode: 403, message: 'Forbidden action' }, { method: 'POST', path: '/orders' }, resCustom, () => {});
      assert.equal(resCustom.statusCode, 403);
      assert.equal(resCustom.body.message, 'Forbidden action');

      const resDefault = mockRes();
      errorHandler(new Error('Unexpected crash'), { method: 'GET', path: '/x' }, resDefault, () => {});
      assert.equal(resDefault.statusCode, 500);
    } finally {
      console.error = origConsoleError;
    }
  });

  it('returns 503 for mutating DB-offline requests in non-prod and 503 for all DB-offline requests in prod', () => {
    const origNodeEnv = process.env.NODE_ENV;
    const origConsoleError = console.error;
    const origConsoleWarn = console.warn;
    console.error = () => {};
    console.warn = () => {};
    try {
      process.env.NODE_ENV = 'development';
      const resDevPost = mockRes();
      errorHandler({ name: 'MongoNetworkError', message: 'offline' }, { method: 'POST', path: '/orders' }, resDevPost, () => {});
      assert.equal(resDevPost.statusCode, 503);

      const resDevGet = mockRes();
      errorHandler({ name: 'MongoNetworkError', message: 'offline' }, { method: 'GET', path: '/orders' }, resDevGet, () => {});
      assert.equal(resDevGet.statusCode, 200);
      assert.deepEqual(resDevGet.body, []);

      process.env.NODE_ENV = 'production';
      const resProdGet = mockRes();
      errorHandler({ name: 'MongoNetworkError', message: 'offline' }, { method: 'GET', path: '/orders' }, resProdGet, () => {});
      assert.equal(resProdGet.statusCode, 503);
    } finally {
      process.env.NODE_ENV = origNodeEnv;
      console.error = origConsoleError;
      console.warn = origConsoleWarn;
    }
  });

  it('validateRequest returns 422 on invalid input and calls next() on valid input', async () => {
    const rule = body('amount').isFloat({ gt: 0 }).withMessage('Amount must be positive');

    // Invalid
    const badReq = { body: { amount: -10 } };
    await rule.run(badReq);
    const badRes = mockRes();
    let badNextCalled = false;
    validateRequest(badReq, badRes, () => {
      badNextCalled = true;
    });
    assert.equal(badNextCalled, false);
    assert.equal(badRes.statusCode, 422);
    assert.equal(badRes.body.success, false);
    assert.equal(badRes.body.errors.length, 1);

    // Valid
    const goodReq = { body: { amount: 250 } };
    await rule.run(goodReq);
    const goodRes = mockRes();
    let goodNextCalled = false;
    validateRequest(goodReq, goodRes, () => {
      goodNextCalled = true;
    });
    assert.equal(goodNextCalled, true);
  });
});

describe('M4: Controller Logic Coverage (Dashboard, Inventory, Credit Reminders)', () => {
  it('dashboardController.getDashboardStats exposes days90 aging bucket and unified collections', async () => {
    const origOrderAgg = Order.aggregate;
    const origPaymentAgg = Payment.aggregate;
    const origCollectionAgg = Collection.aggregate;
    const origRetailerAgg = Retailer.aggregate;
    const origProductFind = Product.find;

    try {
      Order.aggregate = async (pipeline) => {
        // Distinguish $facet call vs 7-day trend call
        if (pipeline.some((stage) => stage.$facet)) {
          return [
            {
              dailyStats: [{ totalRevenue: 50000, totalIncentives: 500, orderCount: 4 }],
              brandStats: [{ _id: 'Wipro', totalSold: 30000, quantity: 100 }],
              agingData: [{ days30: 10000, days60: 8000, days90: 6000, days90plus: 2000 }],
            },
          ];
        }
        return [];
      };
      Payment.aggregate = async () => [{ _id: 'CASH', totalAmount: 12000 }];
      Collection.aggregate = async () => [{ _id: 'Cash', totalAmount: 8000 }];
      Retailer.aggregate = async () => [{ _id: null, outstanding: 26000 }];
      Product.find = () => ({
        select: () => ({
          limit: () => ({
            lean: async () => [],
          }),
        }),
      });

      const res = mockRes();
      await dashboardController.getDashboardStats({}, res);

      assert.equal(res.statusCode, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.agingLedger.days90, 6000);
      assert.equal(res.body.today.collected, 20000);
      assert.equal(res.body.today.outstandingDebts, 26000);
    } finally {
      Order.aggregate = origOrderAgg;
      Payment.aggregate = origPaymentAgg;
      Collection.aggregate = origCollectionAgg;
      Retailer.aggregate = origRetailerAgg;
      Product.find = origProductFind;
    }
  });

  it('inventoryController.reportStockException rejects negative actualCount and logs valid discrepancy', async () => {
    const origFindById = Product.findById;
    const origCreate = StockException.create;
    try {
      Product.findById = async () => ({
        _id: '507f1f77bcf86cd799439011',
        inventory: { stockCount: 25 },
      });
      StockException.create = async (doc) => ({ _id: '507f1f77bcf86cd799439055', ...doc });

      const badRes = mockRes();
      await inventoryController.reportStockException(
        {
          user: { _id: '507f1f77bcf86cd799439001' },
          body: { productId: '507f1f77bcf86cd799439011', actualCount: -5 },
        },
        badRes
      );
      assert.equal(badRes.statusCode, 400);

      const okRes = mockRes();
      await inventoryController.reportStockException(
        {
          user: { _id: '507f1f77bcf86cd799439001' },
          body: { productId: '507f1f77bcf86cd799439011', actualCount: 20, notes: 'Damaged box' },
        },
        okRes
      );
      assert.equal(okRes.statusCode, 201);
      assert.equal(okRes.body.data.discrepancy, -5);
    } finally {
      Product.findById = origFindById;
      StockException.create = origCreate;
    }
  });

  it('creditController.sendCreditReminders deduplicates targets and dispatches with bounded concurrency', async () => {
    const origRetailerFind = Retailer.find;
    const origOrderFind = Order.find;
    const origAuditCreate = AuditLog.create;

    try {
      Retailer.find = () => ({
        select: () => ({
          lean: async () => [
            {
              _id: '507f1f77bcf86cd799439071',
              shopName: 'Alpha Electricals',
              ownerName: 'Ravi',
              phoneNumber: '9876543210',
              outstandingBalance: 15000,
              creditLimit: 20000,
              creditTermsDays: 30,
              createdAt: new Date(Date.now() - 60 * 86400000),
            },
            {
              _id: '507f1f77bcf86cd799439071', // duplicate ID should be deduped
              shopName: 'Alpha Electricals',
              ownerName: 'Ravi',
              phoneNumber: '9876543210',
              outstandingBalance: 15000,
              creditLimit: 20000,
              creditTermsDays: 30,
              createdAt: new Date(Date.now() - 60 * 86400000),
            },
          ],
        }),
      });
      Order.find = () => ({
        select: () => ({
          sort: () => ({
            lean: async () => [],
          }),
        }),
      });
      AuditLog.create = async () => ({});

      const res = mockRes();
      await creditController.sendCreditReminders(
        {
          user: { _id: '507f1f77bcf86cd799439001', role: 'Manager' },
          body: { minDaysOverdue: 0 },
          ip: '127.0.0.1',
        },
        res
      );
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.results.length, 1);
    } finally {
      Retailer.find = origRetailerFind;
      Order.find = origOrderFind;
      AuditLog.create = origAuditCreate;
    }
  });
});
