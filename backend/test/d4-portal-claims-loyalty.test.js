const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

const app = require('../server');
const { getJwtSecret } = require('../utils/jwtSecret');
const {
  processClaimReconciliation,
  createSchemeClaimAtomic,
  settleSchemeClaimAtomic,
  rejectSchemeClaimAtomic,
  calculateLoyaltyPoints,
  adjustOrEarnLoyaltyAtomic,
  redeemLoyaltyPointsAtomic,
} = require('../services/claimAndLoyaltyService');

const User = require('../models/User');
const Retailer = require('../models/Retailer');
const Order = require('../models/Order');
const TradeScheme = require('../models/TradeScheme');
const SchemeClaim = require('../models/SchemeClaim');
const LoyaltyLedger = require('../models/LoyaltyLedger');
const Collection = require('../models/Collection');
const AuditLog = require('../models/AuditLog');

function requestApp(method, reqPath, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const payload = body !== undefined ? JSON.stringify(body) : null;
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: reqPath,
          method,
          headers: {
            ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
            ...headers,
          },
        },
        (res) => {
          let raw = '';
          res.on('data', (chunk) => { raw += chunk; });
          res.on('end', () => {
            server.close(() => {
              let json = null;
              try { json = JSON.parse(raw); } catch { /* non-json */ }
              resolve({ status: res.statusCode, headers: res.headers, raw, json });
            });
          });
        }
      );
      req.on('error', (err) => {
        server.close(() => reject(err));
      });
      if (payload) req.write(payload);
      req.end();
    });
  });
}

function makeChainable(result) {
  const chain = {
    session() { return chain; },
    select() { return chain; },
    populate() { return chain; },
    sort() { return chain; },
    skip() { return chain; },
    limit() { return chain; },
    lean() { return Promise.resolve(result); },
    then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); },
  };
  return chain;
}

function makeAuthHeader(role, userId = new mongoose.Types.ObjectId().toString()) {
  const token = jwt.sign({ id: userId, role }, getJwtSecret(), { expiresIn: '1h' });
  return { Authorization: `Bearer ${token}`, userId };
}

describe('Phase D4 Pure Functions: processClaimReconciliation & calculateLoyaltyPoints', () => {
  it('compiles qualifying non-cancelled orders matching schemeId within period bounds', () => {
    const schemeId = new mongoose.Types.ObjectId();
    const otherSchemeId = new mongoose.Types.ObjectId();
    const orders = [
      {
        _id: new mongoose.Types.ObjectId(),
        createdAt: new Date('2026-06-10T10:00:00Z'),
        status: 'Delivered',
        appliedSchemes: [
          { schemeId, discountAmount: 500, freeItems: [{ valuation: 300 }], schemeLiability: 800 },
          { schemeId: otherSchemeId, discountAmount: 999, schemeLiability: 999 },
        ],
      },
      {
        _id: new mongoose.Types.ObjectId(),
        createdAt: new Date('2026-06-15T10:00:00Z'),
        status: 'Processing',
        appliedSchemes: [{ schemeId, discountAmount: 250, freeItems: [] }], // fallback sum
      },
      {
        _id: new mongoose.Types.ObjectId(),
        createdAt: new Date('2026-06-16T10:00:00Z'),
        status: 'Cancelled', // excluded
        appliedSchemes: [{ schemeId, discountAmount: 1000, schemeLiability: 1000 }],
      },
      {
        _id: new mongoose.Types.ObjectId(),
        createdAt: new Date('2026-05-01T10:00:00Z'), // out of period
        status: 'Delivered',
        appliedSchemes: [{ schemeId, discountAmount: 700, schemeLiability: 700 }],
      },
    ];

    const res = processClaimReconciliation({
      orders,
      scheme: { _id: schemeId, name: 'Summer Wire Bonanza' },
      periodFrom: '2026-06-01',
      periodTo: '2026-06-30',
    });

    assert.equal(res.orderCount, 2);
    assert.equal(res.claimedAmount, 1050);
    assert.equal(res.approvedAmount, 1050);
    assert.equal(res.schemeName, 'Summer Wire Bonanza');
  });

  it('computes floor loyalty points at 1 pt per ₹100', () => {
    assert.equal(calculateLoyaltyPoints({ netPayable: 5950 }), 59);
    assert.equal(calculateLoyaltyPoints({ netPayable: 99 }), 0);
    assert.equal(calculateLoyaltyPoints({ netPayable: -500 }), 0);
    assert.equal(calculateLoyaltyPoints({ netPayable: 1000, ratePer100: 2 }), 20);
  });
});

describe('Phase D4 Atomic Services: SchemeClaim FSM & Manual Loyalty $gte Guard', () => {
  const originals = {};
  const actorId = new mongoose.Types.ObjectId();
  const schemeId = new mongoose.Types.ObjectId();
  const retailerId = new mongoose.Types.ObjectId();
  const claimId = new mongoose.Types.ObjectId();

  beforeEach(() => {
    originals.startSession = mongoose.startSession;
    originals.TradeSchemeFindById = TradeScheme.findById;
    originals.OrderFind = Order.find;
    originals.SchemeClaimCreate = SchemeClaim.create;
    originals.SchemeClaimFindById = SchemeClaim.findById;
    originals.SchemeClaimFindOneAndUpdate = SchemeClaim.findOneAndUpdate;
    originals.RetailerFindById = Retailer.findById;
    originals.RetailerFindOneAndUpdate = Retailer.findOneAndUpdate;
    originals.RetailerFindByIdAndUpdate = Retailer.findByIdAndUpdate;
    originals.LoyaltyLedgerCreate = LoyaltyLedger.create;
    originals.AuditLogCreate = AuditLog.create;

    mongoose.startSession = async () => {
      throw new Error('Transaction numbers are only allowed on a replica set member');
    };
    AuditLog.create = async (docs) => docs;
  });

  afterEach(() => {
    mongoose.startSession = originals.startSession;
    TradeScheme.findById = originals.TradeSchemeFindById;
    Order.find = originals.OrderFind;
    SchemeClaim.create = originals.SchemeClaimCreate;
    SchemeClaim.findById = originals.SchemeClaimFindById;
    SchemeClaim.findOneAndUpdate = originals.SchemeClaimFindOneAndUpdate;
    Retailer.findById = originals.RetailerFindById;
    Retailer.findOneAndUpdate = originals.RetailerFindOneAndUpdate;
    Retailer.findByIdAndUpdate = originals.RetailerFindByIdAndUpdate;
    LoyaltyLedger.create = originals.LoyaltyLedgerCreate;
    AuditLog.create = originals.AuditLogCreate;
  });

  it('executes 2-step SUBMITTED -> SETTLED workflow and blocks concurrent double-settlement with 409', async () => {
    let claimState = 'SUBMITTED';

    TradeScheme.findById = () => makeChainable({ _id: schemeId, name: 'Diwali Fan Promo' });
    Order.find = () =>
      makeChainable([
        {
          _id: new mongoose.Types.ObjectId(),
          createdAt: new Date('2026-06-05T00:00:00Z'),
          status: 'Delivered',
          appliedSchemes: [{ schemeId, schemeLiability: 1500, discountAmount: 1500 }],
        },
      ]);
    SchemeClaim.create = async ([doc]) => [{ _id: claimId, ...doc }];

    const created = await createSchemeClaimAtomic({
      schemeId,
      brand: 'Havells',
      periodFrom: '2026-06-01',
      periodTo: '2026-06-30',
      actorId,
    });
    assert.equal(created.status, 'SUBMITTED');
    assert.match(created.claimNumber, /^CLM-/);
    assert.equal(created.claimedAmount, 1500);

    SchemeClaim.findById = () =>
      makeChainable({
        _id: claimId,
        claimNumber: created.claimNumber,
        claimedAmount: 1500,
        status: claimState,
      });
    SchemeClaim.findOneAndUpdate = async (filter, update) => {
      if (filter.status !== claimState) return null;
      claimState = update.$set.status;
      return { _id: claimId, claimNumber: created.claimNumber, ...update.$set };
    };

    const settled = await settleSchemeClaimAtomic({
      claimId,
      approvedAmount: 1400,
      settlementNoteNumber: 'CN-HAV-99',
      actorId,
    });
    assert.equal(settled.status, 'SETTLED');
    assert.equal(settled.approvedAmount, 1400);
    assert.equal(settled.settlementNoteNumber, 'CN-HAV-99');

    // Concurrent/retry settle must fail with 409
    await assert.rejects(
      () => settleSchemeClaimAtomic({ claimId, approvedAmount: 1400, actorId }),
      (err) => err.statusCode === 409
    );

    // Reject after SETTLED must also fail with 409
    await assert.rejects(
      () => rejectSchemeClaimAtomic({ claimId, reason: 'late', actorId }),
      (err) => err.statusCode === 409
    );
  });

  it('awards and redeems loyalty points atomically with $gte guard and AR Credit Note deduction', async () => {
    let pointsBalance = 100;
    let arBalance = 5000;

    Retailer.findById = () =>
      makeChainable({
        _id: retailerId,
        shopName: 'Al-Noor Electricals',
        loyaltyPoints: pointsBalance,
        outstandingBalance: arBalance,
      });

    Retailer.findOneAndUpdate = async (filter, update) => {
      if (filter.loyaltyPoints?.$gte !== undefined && pointsBalance < filter.loyaltyPoints.$gte) {
        return null;
      }
      pointsBalance += update.$inc.loyaltyPoints || 0;
      arBalance += update.$inc.outstandingBalance || 0;
      return {
        _id: retailerId,
        shopName: 'Al-Noor Electricals',
        loyaltyPoints: pointsBalance,
        outstandingBalance: arBalance,
      };
    };
    Retailer.findByIdAndUpdate = async (_id, update) => {
      pointsBalance += update.$inc?.loyaltyPoints || 0;
      arBalance += update.$inc?.outstandingBalance || 0;
    };
    LoyaltyLedger.create = async ([doc]) => [{ _id: new mongoose.Types.ObjectId(), ...doc }];

    // Manual EARN (+250 -> 350 pts)
    const earned = await adjustOrEarnLoyaltyAtomic({
      retailerId,
      type: 'EARN',
      points: 250,
      description: 'Q2 Bonus',
      actorId,
    });
    assert.equal(earned.retailer.loyaltyPoints, 350);
    assert.equal(earned.ledgerEntry.balanceAfter, 350);

    // REDEEM exceeding balance (400 > 350) rejected cleanly with 400
    await assert.rejects(
      () => redeemLoyaltyPointsAtomic({ retailerId, points: 400, actorId }),
      (err) => err.statusCode === 400 && /Insufficient loyalty points/i.test(err.message)
    );
    assert.equal(pointsBalance, 350);
    assert.equal(arBalance, 5000);

    // Valid REDEEM (200 pts -> 150 pts, ₹200 deducted from AR -> ₹4800)
    const redeemed = await redeemLoyaltyPointsAtomic({
      retailerId,
      points: 200,
      applyAsCreditNote: true,
      rupeePerPoint: 1,
      actorId,
    });
    assert.equal(redeemed.retailer.loyaltyPoints, 150);
    assert.equal(redeemed.retailer.outstandingBalance, 4800);
    assert.equal(redeemed.ledgerEntry.points, -200);
    assert.equal(redeemed.ledgerEntry.creditAppliedAmount, 200);
  });
});

describe('Phase D4 HTTP RBAC & Strict Retailer IDOR Isolation', () => {
  const originals = {};
  let origReadyState;

  const retailerAId = new mongoose.Types.ObjectId();
  const retailerBId = new mongoose.Types.ObjectId();
  const orderBId = new mongoose.Types.ObjectId();
  const orderAId = new mongoose.Types.ObjectId();

  beforeEach(() => {
    origReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
    Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });

    originals.UserFindById = User.findById;
    originals.UserFindOne = User.findOne;
    originals.RetailerFindById = Retailer.findById;
    originals.OrderFind = Order.find;
    originals.OrderFindById = Order.findById;
    originals.CollectionFind = Collection.find;
    originals.LoyaltyLedgerFind = LoyaltyLedger.find;
    originals.SchemeClaimFind = SchemeClaim.find;

    User.findById = (id) => {
      if (id === 'retailer-a-user') {
        return makeChainable({
          _id: id,
          username: 'shopA',
          role: 'Retailer',
          isActive: true,
          retailerId: retailerAId,
        });
      }
      if (id === 'salesman-user') {
        return makeChainable({ _id: id, username: 'rep', role: 'Salesman', isActive: true });
      }
      return makeChainable({ _id: id, username: 'admin', role: 'Admin', isActive: true });
    };

    Retailer.findById = (id) =>
      makeChainable({
        _id: id,
        shopName: 'Al-Noor A',
        gstNumber: '27AABCN1234F1Z5',
        pricingTier: 'Retailer',
        outstandingBalance: 2000,
        creditLimit: 50000,
        loyaltyPoints: 120,
        isActive: true,
      });

    Order.find = () => makeChainable([]);
    Collection.find = () => makeChainable([]);
    LoyaltyLedger.find = () => makeChainable([]);
    SchemeClaim.find = () => makeChainable([]);
  });

  afterEach(() => {
    if (origReadyState) Object.defineProperty(mongoose.connection, 'readyState', origReadyState);
    else delete mongoose.connection.readyState;
    User.findById = originals.UserFindById;
    User.findOne = originals.UserFindOne;
    Retailer.findById = originals.RetailerFindById;
    Order.find = originals.OrderFind;
    Order.findById = originals.OrderFindById;
    Collection.find = originals.CollectionFind;
    LoyaltyLedger.find = originals.LoyaltyLedgerFind;
    SchemeClaim.find = originals.SchemeClaimFind;
  });

  it('blocks Retailer JWT from ALL internal ERP endpoints with HTTP 403', async () => {
    const authA = makeAuthHeader('Retailer', 'retailer-a-user');

    const internalChecks = await Promise.all([
      requestApp('GET', '/api/users', { headers: { Authorization: authA.Authorization } }),
      requestApp('GET', '/api/orders', { headers: { Authorization: authA.Authorization } }),
      requestApp('GET', '/api/retailers', { headers: { Authorization: authA.Authorization } }),
      requestApp('GET', '/api/gst/gstr1?month=2026-06', { headers: { Authorization: authA.Authorization } }),
      requestApp('GET', '/api/claims', { headers: { Authorization: authA.Authorization } }),
      requestApp('GET', '/api/loyalty/ledger', { headers: { Authorization: authA.Authorization } }),
      requestApp('POST', '/api/orders/quick-pos', { headers: { Authorization: authA.Authorization }, body: { items: [] } }),
    ]);

    for (const res of internalChecks) {
      assert.equal(res.status, 403);
    }
  });

  it('enforces self-only Retailer IDOR isolation on /api/portal/* and denies cross-retailer invoices with 403', async () => {
    const authA = makeAuthHeader('Retailer', 'retailer-a-user');

    const dash = await requestApp('GET', '/api/portal/dashboard', {
      headers: { Authorization: authA.Authorization },
    });
    assert.equal(dash.status, 200);
    assert.equal(dash.json.success, true);
    assert.equal(dash.json.summary.loyaltyPoints, 120);

    const myLoyalty = await requestApp('GET', '/api/loyalty/me', {
      headers: { Authorization: authA.Authorization },
    });
    assert.equal(myLoyalty.status, 200);
    assert.equal(myLoyalty.json.balance, 120);

    // Cross-retailer invoice IDOR check
    Order.findById = (id) => {
      if (String(id) === String(orderBId)) {
        return makeChainable({
          _id: orderBId,
          retailer: { _id: retailerBId, shopName: 'Competitor B' },
          items: [],
          totalOrderValue: 1000,
          netPayable: 1000,
        });
      }
      return makeChainable({
        _id: orderAId,
        retailer: { _id: retailerAId, shopName: 'Al-Noor A', gstNumber: '27AABCN1234F1Z5' },
        items: [{ product: { name: 'Cable', sku: 'C1' }, quantity: 1, wholesalePriceAtTime: 118, subTotal: 118 }],
        totalOrderValue: 118,
        netPayable: 118,
      });
    };

    const crossRes = await requestApp('GET', `/api/portal/orders/${orderBId}/invoice`, {
      headers: { Authorization: authA.Authorization },
    });
    assert.equal(crossRes.status, 403);

    const ownRes = await requestApp('GET', `/api/portal/orders/${orderAId}/invoice`, {
      headers: { Authorization: authA.Authorization },
    });
    assert.equal(ownRes.status, 200);
    assert.equal(ownRes.json.success, true);
    assert.equal(ownRes.json.invoice.totals.grandTotal, 118);
  });

  it('blocks Salesman from /api/portal/*, /api/claims, and /api/loyalty/adjust, and requires retailerId when Admin creates a Retailer user', async () => {
    const salesAuth = makeAuthHeader('Salesman', 'salesman-user');
    const adminAuth = makeAuthHeader('Admin', 'admin-user');

    const [pRes, cRes, lRes, uRes] = await Promise.all([
      requestApp('GET', '/api/portal/dashboard', { headers: { Authorization: salesAuth.Authorization } }),
      requestApp('GET', '/api/claims', { headers: { Authorization: salesAuth.Authorization } }),
      requestApp('POST', '/api/loyalty/adjust', { headers: { Authorization: salesAuth.Authorization }, body: {} }),
      requestApp('POST', '/api/users', {
        headers: { Authorization: adminAuth.Authorization },
        body: { username: 'portal_new', password: 'password123', role: 'Retailer' },
      }),
    ]);

    assert.equal(pRes.status, 403);
    assert.equal(cRes.status, 403);
    assert.equal(lRes.status, 403);
    assert.equal(uRes.status, 400);
  });
});
