const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-unit-suite';

const app = require('../server');
const { getJwtSecret } = require('../utils/jwtSecret');
const { errorHandler } = require('../middleware/errorHandler');
const { protect, authorize } = require('../middleware/authMiddleware');
const { buildInvoiceData } = require('../utils/invoiceGenerator');

const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const Order = require('../models/Order');
const Quotation = require('../models/Quotation');
const Estimate = require('../models/Estimate');
const ProjectOrder = require('../models/ProjectOrder');
const Delivery = require('../models/Delivery');
const Retailer = require('../models/Retailer');
const Product = require('../models/Product');
const Notification = require('../models/Notification');

const orderController = require('../controllers/orderController');
const quotationController = require('../controllers/quotationController');
const estimateController = require('../controllers/estimateController');
const projectOrderController = require('../controllers/projectOrderController');
const deliveryController = require('../controllers/deliveryController');
const retailerController = require('../controllers/retailerController');
const productController = require('../controllers/productController');
const notificationController = require('../controllers/notificationController');
const userController = require('../controllers/userController');

let server;
let baseUrl;

function signRoleToken(role, id = '000000000000000000000099', tokenVersion = 0) {
  return jwt.sign(
    { id, role, username: `${role}User`, tokenVersion },
    getJwtSecret(),
    { expiresIn: '1h' }
  );
}

function createMockRes() {
  const res = {
    statusCode: 200,
    body: undefined,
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

describe('M0 — Production Safety, Health Endpoint & Headers (F-05, F-16, F-22, F-27)', () => {
  it('returns HTTP 503 (never 200 []) from errorHandler on DB outage in production', () => {
    const prevEnv = process.env.NODE_ENV;
    const origError = console.error;
    const origWarn = console.warn;
    console.error = () => {};
    console.warn = () => {};

    try {
      const mongoErr = new Error('Client must be connected before running operations');
      mongoErr.name = 'MongoNetworkError';

      process.env.NODE_ENV = 'production';
      const prodRes = createMockRes();
      errorHandler(mongoErr, { method: 'GET', path: '/api/products' }, prodRes, () => {});
      assert.equal(prodRes.statusCode, 503);
      assert.equal(prodRes.body.success, false);

      process.env.NODE_ENV = 'development';
      const devRes = createMockRes();
      errorHandler(mongoErr, { method: 'GET', path: '/api/products' }, devRes, () => {});
      assert.equal(devRes.statusCode, 200);
      assert.deepEqual(devRes.body, []);
    } finally {
      process.env.NODE_ENV = prevEnv;
      console.error = origError;
      console.warn = origWarn;
    }
  });

  it('exposes public GET /api/health reporting liveness and DB readiness (503 when offline)', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.liveness, 'ok');
    assert.equal(body.status, 'degraded');
    assert.equal(body.db.connected, false);
  });

  it('enables strict Helmet CSP & frameguard headers and fails fast on missing prod env vars', async () => {
    const prevEnv = process.env.NODE_ENV;
    const prevMongo = process.env.MONGO_URI;
    const prevCors = process.env.CORS_ORIGIN;
    const prevGstin = process.env.COMPANY_GSTIN;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.MONGO_URI;
      delete process.env.CORS_ORIGIN;
      delete process.env.COMPANY_GSTIN;

      assert.throws(() => app.validateProductionEnv(), /MONGO_URI.*CORS_ORIGIN.*COMPANY_GSTIN/);
      assert.throws(() => buildInvoiceData({ _id: '123', items: [] }), /COMPANY_GSTIN/);

      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.ok(healthRes.headers.get('content-security-policy'), 'Expected CSP header in production');
      assert.equal(healthRes.headers.get('x-frame-options'), 'SAMEORIGIN');

      process.env.MONGO_URI = 'mongodb://localhost:27017/test';
      process.env.CORS_ORIGIN = 'https://erp.example.com';
      process.env.COMPANY_GSTIN = '27AABCN1234F1Z5';
      assert.doesNotThrow(() => app.validateProductionEnv());
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevMongo === undefined) delete process.env.MONGO_URI; else process.env.MONGO_URI = prevMongo;
      if (prevCors === undefined) delete process.env.CORS_ORIGIN; else process.env.CORS_ORIGIN = prevCors;
      if (prevGstin === undefined) delete process.env.COMPANY_GSTIN; else process.env.COMPANY_GSTIN = prevGstin;
    }
  });
});

describe('M0 — Parameterized RBAC Lockdown Across Route Modules (F-10)', () => {
  const sampleId = '507f1f77bcf86cd799439011';
  const deniedMatrix = [
    { role: 'Warehouse', method: 'POST', path: '/api/orders' },
    { role: 'Warehouse', method: 'POST', path: '/api/collections' },
    { role: 'Warehouse', method: 'POST', path: '/api/payments' },
    { role: 'Warehouse', method: 'POST', path: '/api/retailers' },
    { role: 'Warehouse', method: 'POST', path: '/api/quotations' },
    { role: 'Warehouse', method: 'POST', path: '/api/estimates' },
    { role: 'Warehouse', method: 'POST', path: '/api/project-orders' },
    { role: 'Warehouse', method: 'PATCH', path: `/api/deliveries/${sampleId}/deliver` },
    { role: 'Warehouse', method: 'POST', path: '/api/credit/request' },
    { role: 'Salesman', method: 'POST', path: '/api/products' },
    { role: 'Salesman', method: 'PUT', path: `/api/products/${sampleId}` },
    { role: 'Salesman', method: 'POST', path: '/api/suppliers' },
    { role: 'Salesman', method: 'PUT', path: `/api/collections/${sampleId}/approve-discount` },
    { role: 'Salesman', method: 'PUT', path: `/api/estimates/${sampleId}/approve` },
    { role: 'Salesman', method: 'PUT', path: `/api/project-orders/${sampleId}/approve` },
  ];

  for (const tc of deniedMatrix) {
    it(`denies ${tc.role} on ${tc.method} ${tc.path} with 403`, async () => {
      const prevEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'development';
      try {
        const token = signRoleToken(tc.role);
        const res = await fetch(`${baseUrl}${tc.path}`, {
          method: tc.method,
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({}),
        });
        assert.equal(res.status, 403, `Expected 403 for ${tc.role} on ${tc.method} ${tc.path}, got ${res.status}`);
      } finally {
        process.env.NODE_ENV = prevEnv;
      }
    });
  }

  it('guards authorize() against missing req.user without crashing (returns 401)', () => {
    const mw = authorize('Admin');
    const res = createMockRes();
    let nextCalled = false;
    mw({}, res, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
  });
});

describe('M0 — Salesman IDOR / BOLA Enforcement (F-01)', () => {
  const salesmanA = { _id: 'salesman-a', id: 'salesman-a', role: 'Salesman' };
  const salesmanBId = 'salesman-b';

  it('scopes getOrders to req.user._id for Salesman and blocks cross-salesman order/invoice/WhatsApp access', async () => {
    const origFind = Order.find;
    const origFindById = Order.findById;
    let capturedQuery = null;

    try {
      Order.find = (q) => {
        capturedQuery = q;
        return {
          populate() { return this; },
          sort() { return this; },
          lean: async () => [],
        };
      };
      const listRes = createMockRes();
      await orderController.getOrders({ user: salesmanA, query: {} }, listRes);
      assert.equal(capturedQuery.salesman, 'salesman-a');

      // Another salesman's order -> 403 on getOrderById & getOrderInvoice
      Order.findById = () => ({
        populate() { return this; },
        lean: async () => ({ _id: 'ord-1', salesman: { _id: salesmanBId }, items: [] }),
      });

      const detailRes = createMockRes();
      await orderController.getOrderById({ user: salesmanA, params: { id: 'ord-1' } }, detailRes);
      assert.equal(detailRes.statusCode, 403);

      const invRes = createMockRes();
      await orderController.getOrderInvoice({ user: salesmanA, params: { id: 'ord-1' } }, invRes);
      assert.equal(invRes.statusCode, 403);

      // Own order, but unauthorized WhatsApp phoneNumber override -> 403
      const ownOrderDoc = {
        _id: 'ord-2',
        salesman: { _id: 'salesman-a' },
        retailer: { shopName: 'Alpha Shop', phoneNumber: '9876543210' },
        items: [],
        toObject() { return this; },
      };
      Order.findById = () => {
        const chain = {
          populate() { return chain; },
          then(resolve) { resolve(ownOrderDoc); },
        };
        return chain;
      };
      const waRes = createMockRes();
      await orderController.sendOrderInvoiceWhatsApp(
        { user: salesmanA, params: { id: 'ord-2' }, body: { phoneNumber: '9999999999' } },
        waRes
      );
      assert.equal(waRes.statusCode, 403);
    } finally {
      Order.find = origFind;
      Order.findById = origFindById;
    }
  });

  it('blocks cross-salesman access on Quotations, Estimates, ProjectOrders, Deliveries, Retailers & Notifications', async () => {
    const origQuoteById = Quotation.findById;
    const origEstById = Estimate.findById;
    const origProjById = ProjectOrder.findById;
    const origDelById = Delivery.findById;
    const origRetById = Retailer.findById;
    const origNotifUpdate = Notification.findOneAndUpdate;

    try {
      Quotation.findById = () => ({
        populate() { return this; },
        then(resolve) { resolve({ _id: 'q1', salesman: salesmanBId }); },
      });
      const qRes = createMockRes();
      await quotationController.getQuotationById({ user: salesmanA, params: { id: 'q1' } }, qRes);
      assert.equal(qRes.statusCode, 403);

      Estimate.findById = () => ({
        populate() { return this; },
        then(resolve) { resolve({ _id: 'e1', salesman: { _id: salesmanBId } }); },
      });
      const eRes = createMockRes();
      await estimateController.getEstimateById({ user: salesmanA, params: { id: 'e1' } }, eRes);
      assert.equal(eRes.statusCode, 403);

      ProjectOrder.findById = () => ({
        populate() { return this; },
        then(resolve) { resolve({ _id: 'p1', salesman: { _id: salesmanBId } }); },
      });
      const pRes = createMockRes();
      await projectOrderController.getProjectOrderById({ user: salesmanA, params: { id: 'p1' } }, pRes);
      assert.equal(pRes.statusCode, 403);

      Delivery.findById = async () => ({ _id: 'd1', salesman: salesmanBId });
      const dRes = createMockRes();
      await deliveryController.markDelivered({ user: salesmanA, params: { id: 'd1' }, body: {} }, dRes);
      assert.equal(dRes.statusCode, 403);

      Retailer.findById = async () => ({ _id: 'r1', assignedSalesman: salesmanBId });
      const rGetRes = createMockRes();
      await retailerController.getRetailerById({ user: salesmanA, params: { id: 'r1' } }, rGetRes);
      assert.equal(rGetRes.statusCode, 403);

      const rPutRes = createMockRes();
      await retailerController.updateRetailer({ user: salesmanA, params: { id: 'r1' }, body: { shopName: 'X' } }, rPutRes);
      assert.equal(rPutRes.statusCode, 403);

      let capturedNotifFilter = null;
      Notification.findOneAndUpdate = async (filter) => {
        capturedNotifFilter = filter;
        return null;
      };
      const nRes = createMockRes();
      await notificationController.markRead({ user: salesmanA, params: { id: 'boss-notif-1' } }, nRes);
      assert.equal(nRes.statusCode, 404);
      assert.ok(Array.isArray(capturedNotifFilter.$or), 'Expected ownership $or filter on Notification.markRead');
    } finally {
      Quotation.findById = origQuoteById;
      Estimate.findById = origEstById;
      ProjectOrder.findById = origProjById;
      Delivery.findById = origDelById;
      Retailer.findById = origRetById;
      Notification.findOneAndUpdate = origNotifUpdate;
    }
  });
});

describe('M0 — Mass Assignment Prevention & User Auth Hardening (F-11, F-12)', () => {
  it('blocks Warehouse from overwriting basePrice/mrp/metrics on PUT /api/products/:id and strips metrics on create', async () => {
    const origCreate = Product.create;
    let capturedCreate = null;
    try {
      const updRes = createMockRes();
      await productController.updateProduct(
        {
          user: { _id: 'wh-1', role: 'Warehouse' },
          params: { id: 'prod-1' },
          body: { basePrice: 1, mrp: 1, metrics: { classification: 'A' } },
        },
        updRes
      );
      assert.equal(updRes.statusCode, 400);

      Product.create = async (payload) => {
        capturedCreate = payload;
        return { _id: 'prod-new', ...payload };
      };
      const createRes = createMockRes();
      await productController.createProduct(
        {
          user: { _id: 'adm-1', role: 'Admin' },
          body: {
            sku: 'SKU-1',
            productCode: 'PC-1',
            name: 'LED Bulb',
            brand: 'Wipro',
            category: 'Lighting',
            basePrice: 100,
            mrp: 150,
            metrics: { classification: 'A', reorderPoint: 999 },
            inventory: { stockCount: 10, restockStatus: 'OVERSTOCK', location: { zone: 'A' } },
          },
        },
        createRes
      );
      assert.equal(createRes.statusCode, 201);
      assert.equal(capturedCreate.metrics, undefined);
      assert.equal(capturedCreate.inventory.restockStatus, undefined);
    } finally {
      Product.create = origCreate;
    }
  });

  it('ignores Salesman-supplied creditLimit on POST /api/retailers (defaults to 10000)', async () => {
    const origFindOne = Retailer.findOne;
    const origSave = Retailer.prototype.save;
    try {
      Retailer.findOne = async () => null;
      Retailer.prototype.save = async function saveStub() { return this; };

      const res = createMockRes();
      await retailerController.createRetailer(
        {
          user: { _id: '507f1f77bcf86cd799439011', role: 'Salesman' },
          body: {
            shopName: 'Fraud Shop',
            ownerName: 'Owner',
            phoneNumber: '9876543210',
            gstNumber: '27AAAAA0000A1Z5',
            address: { city: 'Mumbai' },
            creditLimit: 9999999,
          },
        },
        res
      );
      assert.equal(res.statusCode, 201);
      assert.equal(res.body.data.creditLimit, 10000);
    } finally {
      Retailer.findOne = origFindOne;
      Retailer.prototype.save = origSave;
    }
  });

  it('enforces select:false on User.password and omits password hash from POST /api/users response', async () => {
    assert.equal(User.schema.path('password').options.select, false);

    const origFindOne = User.findOne;
    const origCreate = User.create;
    const origAudit = AuditLog.create;
    try {
      User.findOne = async () => null;
      User.create = async (data) => ({
        _id: '507f1f77bcf86cd799439022',
        username: data.username,
        role: data.role,
        password: '$2b$12$fakehashedpassword',
        isActive: true,
        createdAt: new Date(),
      });
      AuditLog.create = async () => ({});

      const res = createMockRes();
      await userController.createUser(
        {
          user: { id: '507f1f77bcf86cd799439001', role: 'Admin' },
          ip: '127.0.0.1',
          body: { username: 'newstaff', password: 'Password123', role: 'Salesman' },
        },
        res
      );
      assert.equal(res.statusCode, 201);
      assert.equal(res.body.user.password, undefined);
      assert.equal(res.body.user.username, 'newstaff');
    } finally {
      User.findOne = origFindOne;
      User.create = origCreate;
      AuditLog.create = origAudit;
    }
  });

  it('rejects deactivated (isActive: false) and revoked (tokenVersion mismatch) users with 401 in protect()', async () => {
    const origDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
    const origFindById = User.findById;

    try {
      Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });

      // 1. Deactivated user -> 401
      User.findById = () => ({
        select: async () => ({ _id: 'u1', username: 'fired', role: 'Salesman', isActive: false, tokenVersion: 0 }),
      });
      const token1 = signRoleToken('Salesman', 'u1', 0);
      const res1 = createMockRes();
      let next1 = false;
      await protect({ headers: { authorization: `Bearer ${token1}` } }, res1, () => { next1 = true; });
      assert.equal(next1, false);
      assert.equal(res1.statusCode, 401);

      // 2. Revoked tokenVersion -> 401
      User.findById = () => ({
        select: async () => ({ _id: 'u2', username: 'active', role: 'Salesman', isActive: true, tokenVersion: 2 }),
      });
      const staleToken = signRoleToken('Salesman', 'u2', 1);
      const res2 = createMockRes();
      let next2 = false;
      await protect({ headers: { authorization: `Bearer ${staleToken}` } }, res2, () => { next2 = true; });
      assert.equal(next2, false);
      assert.equal(res2.statusCode, 401);
    } finally {
      User.findById = origFindById;
      if (origDesc) {
        Object.defineProperty(mongoose.connection, 'readyState', origDesc);
      } else {
        delete mongoose.connection.readyState;
      }
    }
  });
});
