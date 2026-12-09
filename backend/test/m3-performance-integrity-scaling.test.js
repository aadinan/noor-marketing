const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-unit-suite';

const { getPaginationParams } = require('../utils/sanitizeQuery');
const {
  claimIdempotencyKey,
  acquireDistributedLock,
  clearMemoryFallback,
} = require('../utils/distributedStore');

const analyticsController = require('../controllers/analyticsController');
const quotationController = require('../controllers/quotationController');
const retailerController = require('../controllers/retailerController');
const userController = require('../controllers/userController');
const supplierController = require('../controllers/supplierController');
const { recordPaymentInSession } = require('../services/ledgerService');

const Product = require('../models/Product');
const Quotation = require('../models/Quotation');
const Retailer = require('../models/Retailer');
const Order = require('../models/Order');
const User = require('../models/User');
const Supplier = require('../models/Supplier');
const AuditLog = require('../models/AuditLog');
const CreditRequest = require('../models/CreditRequest');
const Delivery = require('../models/Delivery');
const Estimate = require('../models/Estimate');
const Incentive = require('../models/Incentive');
const Notification = require('../models/Notification');
const ProjectOrder = require('../models/ProjectOrder');
const PurchaseOrder = require('../models/PurchaseOrder');
const SystemLease = require('../models/SystemLease');
const Payment = require('../models/Payment');

function mockRes() {
  const res = {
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
  return res;
}

describe('M3: Pagination Clamping, N+1 Elimination & Schema Indexes (F-20)', () => {
  it('clamps limit to <= 200 and normalizes invalid page/limit values', () => {
    const clamped = getPaginationParams({ sanitizedQuery: { page: '2', limit: '9999' } });
    assert.deepEqual(clamped, { page: 2, limit: 200, skip: 200 });

    const floor = getPaginationParams({ sanitizedQuery: { page: '-5', limit: '0' } }, 50, 200);
    assert.deepEqual(floor, { page: 1, limit: 50, skip: 0 });
  });

  it('queries real inventory.restockStatus and metrics.reorderPoint in getReorderReport', async () => {
    const origFind = Product.find;
    let capturedFilter = null;
    try {
      Product.find = (filter) => {
        capturedFilter = filter;
        return {
          sort: () => ({
            limit: () => ({
              select: () => ({
                lean: async () => [
                  {
                    _id: '507f1f77bcf86cd799439011',
                    name: 'Wipro 18W Panel',
                    sku: 'WP-PNL-18W',
                    brand: 'Wipro',
                    category: 'Lighting',
                    mrp: 650,
                    inventory: { stockCount: 2, restockStatus: 'LOW', alertLevel: 10 },
                    metrics: { classification: 'A', reorderPoint: 15 },
                  },
                ],
              }),
            }),
          }),
        };
      };

      const res = mockRes();
      await analyticsController.getReorderReport({}, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.aClass.length, 1);
      assert.equal(res.body.aClass[0].reorderPoint, 15);
      assert.equal(res.body.aClass[0].restockStatus, 'LOW');
      assert.ok(
        JSON.stringify(capturedFilter).includes('inventory.restockStatus'),
        'Filter must query real inventory.restockStatus field'
      );
    } finally {
      Product.find = origFind;
    }
  });

  it('batch-fetches products in quotationController.createQuotation without N+1 Product.findById calls', async () => {
    const origFind = Product.find;
    const origFindById = Product.findById;
    const origCreate = Quotation.create;
    let findCalls = 0;
    let findByIdCalls = 0;

    try {
      Product.findById = () => {
        findByIdCalls += 1;
        throw new Error('N+1 Product.findById should not be called');
      };
      Product.find = () => {
        findCalls += 1;
        return {
          select: () => ({
            lean: async () => [
              { _id: '507f1f77bcf86cd799439011', basePrice: 100, name: 'A', sku: 'SKU-A' },
              { _id: '507f1f77bcf86cd799439012', basePrice: 200, name: 'B', sku: 'SKU-B' },
            ],
          }),
        };
      };
      Quotation.create = async (doc) => ({ _id: '507f1f77bcf86cd799439099', ...doc });

      const req = {
        user: { _id: '507f1f77bcf86cd799439001', role: 'Salesman' },
        body: {
          items: [
            { product: '507f1f77bcf86cd799439011', quantity: 2, quotedPrice: 120 },
            { product: '507f1f77bcf86cd799439012', quantity: 1, quotedPrice: 210 },
          ],
        },
      };
      const res = mockRes();
      await quotationController.createQuotation(req, res);

      assert.equal(res.statusCode, 201);
      assert.equal(findCalls, 1);
      assert.equal(findByIdCalls, 0);
      assert.equal(res.body.quote.marginStatus, 'Low_Margin');
      assert.equal(res.body.quote.status, 'PENDING_APPROVAL');
    } finally {
      Product.find = origFind;
      Product.findById = origFindById;
      Quotation.create = origCreate;
    }
  });

  it('declares compound and TTL indexes across all core & operational Mongoose models', () => {
    const models = [
      AuditLog,
      CreditRequest,
      Delivery,
      Estimate,
      Incentive,
      Notification,
      ProjectOrder,
      PurchaseOrder,
      Quotation,
      User,
      SystemLease,
    ];
    for (const Model of models) {
      const indexes = Model.schema.indexes();
      assert.ok(indexes.length > 0, `${Model.modelName} must declare explicit indexes`);
    }
    const ttlIndex = SystemLease.schema.indexes().find(([, opts]) => opts && opts.expireAfterSeconds === 0);
    assert.ok(ttlIndex, 'SystemLease must declare a MongoDB TTL index on expiresAt');
  });
});

describe('M3: Soft Deletes, FK Validation & Supplier Field Mapping (F-21, F-26, F-31)', () => {
  it('soft-deletes users (isActive=false, tokenVersion++) instead of calling deleteOne()', async () => {
    const origFindById = User.findById;
    const origAuditCreate = AuditLog.create;
    let saved = false;
    let deleted = false;
    const fakeUser = {
      _id: '507f1f77bcf86cd799439022',
      username: 'old_salesman',
      role: 'Salesman',
      isActive: true,
      tokenVersion: 1,
      async save() {
        saved = true;
      },
      async deleteOne() {
        deleted = true;
      },
    };

    try {
      User.findById = async () => fakeUser;
      AuditLog.create = async () => ({});

      const req = {
        params: { id: '507f1f77bcf86cd799439022' },
        user: { _id: '507f1f77bcf86cd799439001', id: '507f1f77bcf86cd799439001', role: 'Admin' },
        ip: '127.0.0.1',
      };
      const res = mockRes();
      await userController.deleteUser(req, res);

      assert.equal(res.statusCode, 200);
      assert.equal(res.body.softDeleted, true);
      assert.equal(fakeUser.isActive, false);
      assert.equal(fakeUser.tokenVersion, 2);
      assert.equal(saved, true);
      assert.equal(deleted, false);
    } finally {
      User.findById = origFindById;
      AuditLog.create = origAuditCreate;
    }
  });

  it('blocks retailer deactivation with 409 when outstandingBalance > 0 and soft-deletes when clear', async () => {
    const origFindById = Retailer.findById;
    const origOrderCount = Order.countDocuments;
    const origAuditCreate = AuditLog.create;

    try {
      Order.countDocuments = async () => 0;
      AuditLog.create = async () => ({});

      // Retailer with balance -> 409
      Retailer.findById = async () => ({
        _id: '507f1f77bcf86cd799439031',
        shopName: 'Debt Shop',
        outstandingBalance: 5000,
        isActive: true,
        async save() {},
      });
      const resBlocked = mockRes();
      await retailerController.deleteRetailer(
        { params: { id: '507f1f77bcf86cd799439031' }, user: { _id: '507f1f77bcf86cd799439001', role: 'Admin' } },
        resBlocked
      );
      assert.equal(resBlocked.statusCode, 409);

      // Clear retailer -> soft-delete 200
      let saved = false;
      const clearRetailer = {
        _id: '507f1f77bcf86cd799439032',
        shopName: 'Clear Shop',
        outstandingBalance: 0,
        isActive: true,
        creditFrozen: false,
        async save() {
          saved = true;
        },
      };
      Retailer.findById = async () => clearRetailer;
      const resOk = mockRes();
      await retailerController.deleteRetailer(
        { params: { id: '507f1f77bcf86cd799439032' }, user: { _id: '507f1f77bcf86cd799439001', role: 'Admin' } },
        resOk
      );
      assert.equal(resOk.statusCode, 200);
      assert.equal(resOk.body.softDeleted, true);
      assert.equal(clearRetailer.isActive, false);
      assert.equal(clearRetailer.creditFrozen, true);
      assert.equal(saved, true);
    } finally {
      Retailer.findById = origFindById;
      Order.countDocuments = origOrderCount;
      AuditLog.create = origAuditCreate;
    }
  });

  it('rejects recordPaymentInSession with 404 before creating Payment when retailer does not exist', async () => {
    const origRetailerFindById = Retailer.findById;
    const origPaymentCreate = Payment.create;
    let paymentCreated = false;

    try {
      Retailer.findById = () => ({ session: async () => null });
      Payment.create = async () => {
        paymentCreated = true;
        return [{}];
      };

      await assert.rejects(
        () =>
          recordPaymentInSession({
            session: null,
            retailerId: '507f1f77bcf86cd799439099',
            collectedBy: '507f1f77bcf86cd799439001',
            amount: 500,
            method: 'CASH',
          }),
        (err) => err.statusCode === 404
      );
      assert.equal(paymentCreated, false);
    } finally {
      Retailer.findById = origRetailerFindById;
      Payment.create = origPaymentCreate;
    }
  });

  it('deduplicates idempotency keys & distributed locks via distributedStore and maps Supplier paymentTerms', async () => {
    clearMemoryFallback();
    const first = await claimIdempotencyKey('wa:test-msg-1', 60);
    const second = await claimIdempotencyKey('wa:test-msg-1', 60);
    assert.equal(first, false);
    assert.equal(second, true);

    const lock1 = await acquireDistributedLock('weekly-credit-test', 60);
    const lock2 = await acquireDistributedLock('weekly-credit-test', 60);
    assert.equal(lock1, true);
    assert.equal(lock2, false);

    // Supplier paymentTerms -> creditPeriodDays mapping (F-31)
    const origCreate = Supplier.create;
    let capturedDoc = null;
    try {
      Supplier.create = async (doc) => {
        capturedDoc = doc;
        return { _id: '507f1f77bcf86cd799439088', ...doc };
      };
      const res = mockRes();
      await supplierController.createSupplier(
        { body: { name: 'Wipro Dist', paymentTerms: '45 Days' } },
        res
      );
      assert.equal(res.statusCode, 201);
      assert.equal(capturedDoc.creditPeriodDays, 45);
    } finally {
      Supplier.create = origCreate;
    }
  });
});
