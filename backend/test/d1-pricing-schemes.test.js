const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

const app = require('../server');
const { getJwtSecret } = require('../utils/jwtSecret');
const {
  resolveEffectiveUnitPrice,
  evaluateTradeSchemes,
  round2,
} = require('../services/pricingAndSchemeService');
const {
  createOrderAtomic,
  cancelOrderAtomic,
} = require('../services/orderService');

const User = require('../models/User');
const Retailer = require('../models/Retailer');
const Product = require('../models/Product');
const Order = require('../models/Order');
const RateSheet = require('../models/RateSheet');
const TradeScheme = require('../models/TradeScheme');
const InventoryTransaction = require('../models/InventoryTransaction');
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
              try { json = JSON.parse(raw); } catch { json = null; }
              resolve({ status: res.statusCode, body: json, raw });
            });
          });
        }
      );
      req.on('error', (err) => server.close(() => reject(err)));
      if (payload) req.write(payload);
      req.end();
    });
  });
}

function makeChainable(result) {
  const obj = {
    select: () => obj,
    sort: () => obj,
    skip: () => obj,
    limit: () => obj,
    populate: () => obj,
    session: () => obj,
    lean: async () => result,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return obj;
}

function makeAuthToken(userId, role) {
  return jwt.sign({ id: userId, role }, getJwtSecret(), { expiresIn: '1h' });
}

describe('Phase D1 Pure Engine: resolveEffectiveUnitPrice', () => {
  const prodId = new mongoose.Types.ObjectId();
  const retId = new mongoose.Types.ObjectId();
  const sheetCustomerId = new mongoose.Types.ObjectId();
  const sheetTierId = new mongoose.Types.ObjectId();
  const now = new Date('2026-06-15T10:00:00Z');

  const product = { _id: prodId, sku: 'WIRE-15', name: '1.5mm Wire', basePrice: 1000 };
  const retailer = { _id: retId, pricingTier: 'Wholesaler', rateSheetId: sheetCustomerId };

  it('prefers Customer RateSheet over Tier RateSheet and Product.basePrice', () => {
    const sheets = [
      {
        _id: sheetTierId,
        name: 'Wholesaler Q2',
        tier: 'Wholesaler',
        retailerId: null,
        isActive: true,
        validFrom: new Date('2026-01-01'),
        validTo: new Date('2026-12-31'),
        items: [{ product: prodId, customPrice: 920, minQty: 1 }],
      },
      {
        _id: sheetCustomerId,
        name: 'VIP Custom Sheet',
        tier: 'Custom',
        retailerId: retId,
        isActive: true,
        validFrom: new Date('2026-01-01'),
        validTo: new Date('2026-12-31'),
        items: [{ product: prodId, customPrice: 880, minQty: 1 }],
      },
    ];

    const res = resolveEffectiveUnitPrice(product, retailer, 5, sheets, now);
    assert.equal(res.unitPrice, 880);
    assert.equal(res.source, 'CUSTOMER_SHEET');
    assert.equal(String(res.rateSheetId), String(sheetCustomerId));
  });

  it('selects highest matching minQty slab and breaks ties by lowest customPrice', () => {
    const sheets = [
      {
        _id: sheetTierId,
        name: 'Wholesaler Volume',
        tier: 'Wholesaler',
        retailerId: null,
        isActive: true,
        items: [
          { product: prodId, customPrice: 950, minQty: 1 },
          { product: prodId, customPrice: 900, minQty: 10 },
          { product: prodId, customPrice: 890, minQty: 10 },
          { product: prodId, customPrice: 840, minQty: 50 },
        ],
      },
    ];

    const res12 = resolveEffectiveUnitPrice(product, { _id: retId, pricingTier: 'Wholesaler' }, 12, sheets, now);
    assert.equal(res12.unitPrice, 890);
    assert.equal(res12.source, 'TIER_SHEET');

    const res60 = resolveEffectiveUnitPrice(product, { _id: retId, pricingTier: 'Wholesaler' }, 60, sheets, now);
    assert.equal(res60.unitPrice, 840);
  });

  it('ignores expired or inactive sheets and falls back to basePrice', () => {
    const sheets = [
      {
        _id: sheetTierId,
        name: 'Expired Promo',
        tier: 'Wholesaler',
        retailerId: null,
        isActive: true,
        validFrom: new Date('2025-01-01'),
        validTo: new Date('2025-12-31'),
        items: [{ product: prodId, customPrice: 700, minQty: 1 }],
      },
      {
        _id: sheetCustomerId,
        name: 'Inactive Sheet',
        tier: 'Custom',
        retailerId: retId,
        isActive: false,
        items: [{ product: prodId, customPrice: 650, minQty: 1 }],
      },
    ];

    const res = resolveEffectiveUnitPrice(product, retailer, 5, sheets, now);
    assert.equal(res.unitPrice, 1000);
    assert.equal(res.source, 'BASE_PRICE');
    assert.equal(res.rateSheetId, null);
  });
});

describe('Phase D1 Pure Engine: evaluateTradeSchemes', () => {
  const prodAId = new mongoose.Types.ObjectId();
  const prodFreeId = new mongoose.Types.ObjectId();
  const retId = new mongoose.Types.ObjectId();
  const now = new Date('2026-06-15T10:00:00Z');

  const retailer = { _id: retId, pricingTier: 'Wholesaler' };
  const pricedItems = [
    {
      product: prodAId,
      name: 'LED Panel 18W',
      category: 'Lighting',
      quantity: 20,
      unitPrice: 500,
      subTotal: 10000,
    },
  ];
  const productCatalogMap = new Map([
    [String(prodAId), { _id: prodAId, name: 'LED Panel 18W', sku: 'LED-18', basePrice: 500 }],
    [String(prodFreeId), { _id: prodFreeId, name: 'LED Bulb 9W', sku: 'LED-9', basePrice: 100 }],
  ]);

  it('stacks mandatory + best auto discount + best BUY_X_GET_Y + promo code, and applies 2% Ready Cash sequentially on post-scheme subtotal', () => {
    const schemes = [
      {
        _id: new mongoose.Types.ObjectId(),
        name: 'Mandatory Monsoon Rebate',
        type: 'SLAB_DISCOUNT',
        discountType: 'FLAT',
        slabs: [{ minOrderValue: 5000, discountValue: 200 }],
        isMandatory: true,
        isActive: true,
      },
      {
        _id: new mongoose.Types.ObjectId(),
        name: 'Small Slab 3%',
        type: 'SLAB_DISCOUNT',
        discountType: 'PERCENT',
        slabs: [{ minOrderValue: 5000, discountValue: 3 }],
        isMandatory: false,
        isActive: true,
      },
      {
        _id: new mongoose.Types.ObjectId(),
        name: 'Big Volume 8%',
        type: 'VOLUME_DISCOUNT',
        discountType: 'PERCENT',
        slabs: [{ minQty: 20, discountValue: 8 }],
        isMandatory: false,
        isActive: true,
      },
      {
        _id: new mongoose.Types.ObjectId(),
        name: 'Buy 10 Get 1 Free Bulb',
        type: 'BUY_X_GET_Y',
        buyXGetY: {
          triggerProduct: prodAId,
          buyQty: 10,
          freeProduct: prodFreeId,
          freeQty: 1,
          maxFreeQty: 5,
        },
        isMandatory: false,
        isActive: true,
      },
      {
        _id: new mongoose.Types.ObjectId(),
        name: 'Festival Coupon',
        type: 'PROMO_CODE',
        code: 'FEST500',
        discountType: 'FLAT',
        slabs: [{ minOrderValue: 5000, discountValue: 500 }],
        isMandatory: false,
        isActive: true,
      },
    ];

    const res = evaluateTradeSchemes({
      retailer,
      items: pricedItems,
      paymentTerms: 'Ready Cash',
      promoCode: 'fest500',
      schemes,
      productMap: productCatalogMap,
      now,
    });

    // Gross = 10000
    // Schemes: Mandatory 200 + Best Auto (8% = 800, beats 3% = 300) + Promo 500 = 1500
    // Post-scheme subtotal = 8500
    // Ready Cash 2% on 8500 = 170 (NOT 200 on gross!)
    // Net Payable = 8330
    // Free items: 20 / 10 * 1 = 2 free LED Bulb 9W (liability 2 * 100 = 200)
    assert.equal(res.grossTotal, 10000);
    assert.equal(res.schemeDiscountTotal, 1500);
    assert.equal(res.postSchemeSubtotal, 8500);
    assert.equal(res.readyCashDiscount, 170);
    assert.equal(res.netPayable, 8330);
    assert.equal(res.appliedSchemes.length, 4);
    assert.equal(res.freeItems.length, 1);
    assert.equal(res.freeItems[0].quantity, 2);
    assert.equal(res.freeItems[0].valuation, 200);
    assert.equal(res.totalSchemeLiability, 1700);
    assert.equal(res.promoCodeError, null);
  });

  it('flags soft-cap budgetExceeded: true without blocking scheme, and reports invalid promo codes', () => {
    const schemes = [
      {
        _id: new mongoose.Types.ObjectId(),
        name: 'Capped Rebate',
        type: 'SLAB_DISCOUNT',
        discountType: 'FLAT',
        slabs: [{ minOrderValue: 1000, discountValue: 600 }],
        budgetCap: 1000,
        budgetUsed: 700,
        isActive: true,
      },
    ];

    const res = evaluateTradeSchemes({
      retailer,
      items: pricedItems,
      paymentTerms: 'Credit',
      promoCode: 'BOGUS99',
      schemes,
      productMap: productCatalogMap,
      now,
    });

    assert.equal(res.appliedSchemes.length, 1);
    assert.equal(res.appliedSchemes[0].budgetExceeded, true);
    assert.equal(res.schemeDiscountTotal, 600);
    assert.match(res.promoCodeError, /BOGUS99/);
    assert.ok(res.warnings.some((w) => w.includes('soft-cap exceeded')));
  });
});

describe('Phase D1 Atomic Order Service: Free-SKU Guard, Soft-Cap Audit & Cancellation Rollback', () => {
  const originals = {};
  let origStartSession;

  const prodPaidId = new mongoose.Types.ObjectId();
  const prodFreeId = new mongoose.Types.ObjectId();
  const retailerId = new mongoose.Types.ObjectId();
  const salesmanId = new mongoose.Types.ObjectId();
  const schemeId = new mongoose.Types.ObjectId();

  let stockById;
  let schemeBudgetUsed;
  let auditLogs;
  let inventoryLedger;
  let createdOrders;
  let retailerBalance;

  beforeEach(() => {
    origStartSession = mongoose.startSession;
    mongoose.startSession = async () => {
      throw new Error('Transaction numbers are only allowed on a replica set member');
    };

    originals.retailerFindById = Retailer.findById;
    originals.retailerFindByIdAndUpdate = Retailer.findByIdAndUpdate;
    originals.productFind = Product.find;
    originals.productFindOneAndUpdate = Product.findOneAndUpdate;
    originals.productBulkWrite = Product.bulkWrite;
    originals.rateSheetFind = RateSheet.find;
    originals.tradeSchemeFind = TradeScheme.find;
    originals.tradeSchemeBulkWrite = TradeScheme.bulkWrite;
    originals.orderCreate = Order.create;
    originals.orderFindById = Order.findById;
    originals.orderFindOneAndUpdate = Order.findOneAndUpdate;
    originals.invInsertMany = InventoryTransaction.insertMany;
    originals.auditCreate = AuditLog.create;

    stockById = new Map([
      [String(prodPaidId), 50],
      [String(prodFreeId), 5],
    ]);
    schemeBudgetUsed = 900;
    auditLogs = [];
    inventoryLedger = [];
    createdOrders = [];
    retailerBalance = 0;

    Retailer.findById = () => makeChainable({
      _id: retailerId,
      shopName: 'Metro Traders',
      pricingTier: 'Wholesaler',
      creditLimit: 500000,
      outstandingBalance: retailerBalance,
      creditFrozen: false,
      assignedSalesman: salesmanId,
    });
    Retailer.findByIdAndUpdate = async (_id, update) => {
      if (update?.$inc?.outstandingBalance) {
        retailerBalance = round2(retailerBalance + update.$inc.outstandingBalance);
      }
      return { _id: retailerId, outstandingBalance: retailerBalance };
    };

    Product.find = (query) => {
      const ids = (query?._id?.$in || []).map(String);
      const catalog = [
        {
          _id: prodPaidId,
          sku: 'PAID-1',
          name: 'Switchboard 8M',
          category: 'Switches',
          basePrice: 1000,
          inventory: { stockCount: stockById.get(String(prodPaidId)) },
        },
        {
          _id: prodFreeId,
          sku: 'FREE-1',
          name: 'Tester Pen',
          category: 'Tools',
          basePrice: 100,
          inventory: { stockCount: stockById.get(String(prodFreeId)) },
        },
      ];
      return makeChainable(catalog.filter((p) => ids.includes(String(p._id))));
    };

    Product.findOneAndUpdate = async (filter, update) => {
      const id = String(filter._id);
      const cur = stockById.get(id) ?? 0;
      const needed = filter['inventory.stockCount']?.$gte ?? 0;
      if (cur < needed) return null;
      const delta = update?.$inc?.['inventory.stockCount'] ?? 0;
      const next = cur + delta;
      stockById.set(id, next);
      return { _id: filter._id, inventory: { stockCount: next } };
    };

    Product.bulkWrite = async (ops) => {
      for (const op of ops) {
        const id = String(op.updateOne.filter._id);
        const delta = op.updateOne.update.$inc['inventory.stockCount'];
        stockById.set(id, (stockById.get(id) ?? 0) + delta);
      }
      return { ok: 1 };
    };

    RateSheet.find = () => makeChainable([]);
    TradeScheme.find = () => makeChainable([
      {
        _id: schemeId,
        name: 'Buy 10 Get 2 Free Tester',
        type: 'BUY_X_GET_Y',
        buyXGetY: {
          triggerProduct: prodPaidId,
          buyQty: 10,
          freeProduct: prodFreeId,
          freeQty: 2,
        },
        budgetCap: 1000,
        budgetUsed: schemeBudgetUsed,
        isActive: true,
      },
    ]);
    TradeScheme.bulkWrite = async (ops) => {
      for (const op of ops) {
        schemeBudgetUsed = round2(schemeBudgetUsed + (op.updateOne.update.$inc.budgetUsed || 0));
      }
      return { ok: 1 };
    };

    Order.create = async (docs) => {
      const doc = { _id: new mongoose.Types.ObjectId(), ...docs[0] };
      createdOrders.push(doc);
      return [doc];
    };
    InventoryTransaction.insertMany = async (docs) => {
      inventoryLedger.push(...docs);
      return docs;
    };
    AuditLog.create = async (docs) => {
      const arr = Array.isArray(docs) ? docs : [docs];
      auditLogs.push(...arr);
      return arr;
    };
  });

  afterEach(() => {
    mongoose.startSession = origStartSession;
    Retailer.findById = originals.retailerFindById;
    Retailer.findByIdAndUpdate = originals.retailerFindByIdAndUpdate;
    Product.find = originals.productFind;
    Product.findOneAndUpdate = originals.productFindOneAndUpdate;
    Product.bulkWrite = originals.productBulkWrite;
    RateSheet.find = originals.rateSheetFind;
    TradeScheme.find = originals.tradeSchemeFind;
    TradeScheme.bulkWrite = originals.tradeSchemeBulkWrite;
    Order.create = originals.orderCreate;
    Order.findById = originals.orderFindById;
    Order.findOneAndUpdate = originals.orderFindOneAndUpdate;
    InventoryTransaction.insertMany = originals.invInsertMany;
    AuditLog.create = originals.auditCreate;
  });

  it('deducts paid + free SKU stock atomically, logs SCHEME_BUDGET_EXCEEDED soft-cap, and rolls back both on cancel', async () => {
    const result = await createOrderAtomic({
      retailerId,
      items: [{ product: prodPaidId, quantity: 10 }],
      paymentTerms: 'Credit',
      salesmanId,
      userRole: 'Salesman',
    });

    // Paid stock: 50 - 10 = 40; Free stock: 5 - 2 = 3
    assert.equal(stockById.get(String(prodPaidId)), 40);
    assert.equal(stockById.get(String(prodFreeId)), 3);
    assert.equal(result.order.items.length, 2);
    assert.equal(result.order.items[1].isFreeItem, true);
    assert.equal(result.order.items[1].wholesalePriceAtTime, 0);
    // Budget used: 900 + (2 * 100) = 1100 > cap 1000
    assert.equal(schemeBudgetUsed, 1100);
    assert.ok(auditLogs.some((l) => l.action === 'SCHEME_BUDGET_EXCEEDED'));
    assert.equal(inventoryLedger.length, 2);
    assert.ok(inventoryLedger.every((e) => e.type === 'OUTWARD'));

    // Now cancel the order and verify stock + budget rollback
    Order.findById = () => makeChainable(result.order);
    Order.findOneAndUpdate = async () => ({ ...result.order, status: 'Cancelled' });

    await cancelOrderAtomic({
      orderId: result.order._id,
      actorId: salesmanId,
      actorRole: 'Manager',
      reason: 'Customer cancelled',
    });

    assert.equal(stockById.get(String(prodPaidId)), 50);
    assert.equal(stockById.get(String(prodFreeId)), 5);
    assert.equal(schemeBudgetUsed, 900);
    assert.equal(retailerBalance, 0);
  });

  it('gracefully skips free SKU with warning when free-SKU stock is short without failing the paid order', async () => {
    stockById.set(String(prodFreeId), 1); // Needs 2, only 1 available

    const result = await createOrderAtomic({
      retailerId,
      items: [{ product: prodPaidId, quantity: 10 }],
      paymentTerms: 'Credit',
      salesmanId,
      userRole: 'Salesman',
    });

    // Paid item deducted normally; free item untouched and skipped with warning
    assert.equal(stockById.get(String(prodPaidId)), 40);
    assert.equal(stockById.get(String(prodFreeId)), 1);
    assert.equal(result.order.items.length, 1);
    assert.equal(result.order.items[0].isFreeItem, false);
    assert.ok(result.warnings.some((w) => w.includes('Skipped free SKU')));
  });
});

describe('Phase D1 HTTP RBAC & Guardrails 1, 2, 3', () => {
  const originals = {};
  let origReadyStateDesc;

  const salesmanAId = new mongoose.Types.ObjectId().toString();
  const salesmanBId = new mongoose.Types.ObjectId().toString();
  const managerId = new mongoose.Types.ObjectId().toString();
  const retAId = new mongoose.Types.ObjectId().toString();
  const retBId = new mongoose.Types.ObjectId().toString();
  const prodId = new mongoose.Types.ObjectId().toString();
  const sheetId = new mongoose.Types.ObjectId().toString();
  const schemeId = new mongoose.Types.ObjectId().toString();

  beforeEach(() => {
    origReadyStateDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
    Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });

    originals.userFindById = User.findById;
    originals.retailerFindOne = Retailer.findOne;
    originals.retailerFindById = Retailer.findById;
    originals.retailerProtoSave = Retailer.prototype.save;
    originals.retailerFindByIdAndUpdate = Retailer.findByIdAndUpdate;
    originals.productFindById = Product.findById;
    originals.productFind = Product.find;
    originals.rateSheetFind = RateSheet.find;
    originals.rateSheetFindByIdAndUpdate = RateSheet.findByIdAndUpdate;
    originals.tradeSchemeFind = TradeScheme.find;
    originals.tradeSchemeFindByIdAndUpdate = TradeScheme.findByIdAndUpdate;
    originals.auditCreate = AuditLog.create;

    const users = {
      [salesmanAId]: { _id: salesmanAId, username: 'repA', role: 'Salesman', isActive: true },
      [salesmanBId]: { _id: salesmanBId, username: 'repB', role: 'Salesman', isActive: true },
      [managerId]: { _id: managerId, username: 'mgr', role: 'Manager', isActive: true },
    };
    User.findById = (id) => makeChainable(users[String(id)] || null);

    const retailers = {
      [retAId]: { _id: retAId, shopName: 'Alpha', pricingTier: 'Wholesaler', assignedSalesman: salesmanAId },
      [retBId]: { _id: retBId, shopName: 'Beta', pricingTier: 'Retailer', assignedSalesman: salesmanBId },
    };
    Retailer.findById = (id) => makeChainable(retailers[String(id)] || null);
    Retailer.findOne = () => makeChainable(null);
    Product.findById = () => makeChainable({ _id: prodId, sku: 'SKU-1', name: 'Wire', basePrice: 500 });
    Product.find = () => makeChainable([{ _id: prodId, sku: 'SKU-1', name: 'Wire', basePrice: 500, inventory: { stockCount: 20 } }]);
    RateSheet.find = () => makeChainable([]);
    TradeScheme.find = () => makeChainable([]);
    AuditLog.create = async (d) => d;
  });

  afterEach(() => {
    if (origReadyStateDesc) Object.defineProperty(mongoose.connection, 'readyState', origReadyStateDesc);
    User.findById = originals.userFindById;
    Retailer.findOne = originals.retailerFindOne;
    Retailer.findById = originals.retailerFindById;
    Retailer.prototype.save = originals.retailerProtoSave;
    Retailer.findByIdAndUpdate = originals.retailerFindByIdAndUpdate;
    Product.findById = originals.productFindById;
    Product.find = originals.productFind;
    RateSheet.find = originals.rateSheetFind;
    RateSheet.findByIdAndUpdate = originals.rateSheetFindByIdAndUpdate;
    TradeScheme.find = originals.tradeSchemeFind;
    TradeScheme.findByIdAndUpdate = originals.tradeSchemeFindByIdAndUpdate;
    AuditLog.create = originals.auditCreate;
  });

  it('Guardrail 1: Salesman can set pricingTier on POST /api/retailers (rateSheetId ignored) but cannot change pricingTier on PUT /api/retailers/:id', async () => {
    let savedDoc = null;
    Retailer.prototype.save = async function mockSave() {
      savedDoc = this;
      return this;
    };

    const salesmanToken = makeAuthToken(salesmanAId, 'Salesman');
    const postRes = await requestApp('POST', '/api/retailers', {
      headers: { Authorization: `Bearer ${salesmanToken}` },
      body: {
        shopName: 'New Tier Shop',
        ownerName: 'Ramesh',
        phoneNumber: '9876543210',
        gstNumber: '29ABCDE1234F1Z5',
        address: { city: 'Mangalore', line1: 'MG Road' },
        pricingTier: 'Distributor',
        rateSheetId: sheetId, // Must be ignored for Salesman
      },
    });
    assert.equal(postRes.status, 201);
    assert.equal(savedDoc.pricingTier, 'Distributor');
    assert.equal(savedDoc.rateSheetId, null);

    // PUT by Salesman attempting ONLY pricingTier change -> 400 (no permitted fields)
    const putSalesmanRes = await requestApp('PUT', `/api/retailers/${retAId}`, {
      headers: { Authorization: `Bearer ${salesmanToken}` },
      body: { pricingTier: 'Super Stockist', rateSheetId: sheetId },
    });
    assert.equal(putSalesmanRes.status, 400);

    // PUT by Manager changing pricingTier + rateSheetId -> 200
    let managerUpdate = null;
    Retailer.findByIdAndUpdate = (_id, upd) => {
      managerUpdate = upd;
      return makeChainable({ _id: retAId, ...upd });
    };
    const managerToken = makeAuthToken(managerId, 'Manager');
    const putManagerRes = await requestApp('PUT', `/api/retailers/${retAId}`, {
      headers: { Authorization: `Bearer ${managerToken}` },
      body: { pricingTier: 'Super Stockist', rateSheetId: sheetId },
    });
    assert.equal(putManagerRes.status, 200);
    assert.equal(managerUpdate.$set.pricingTier, 'Super Stockist');
    assert.equal(managerUpdate.$set.rateSheetId, sheetId);
  });

  it('Guardrail 2: enforces Salesman ownership IDOR check on /rate-sheets/resolve, /schemes/active, and /schemes/evaluate', async () => {
    const tokenA = makeAuthToken(salesmanAId, 'Salesman');

    // Other salesman's retailer (retBId) -> 403 on all 3 endpoints
    const resolve403 = await requestApp('GET', `/api/rate-sheets/resolve?retailerId=${retBId}&productId=${prodId}&qty=1`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(resolve403.status, 403);

    const active403 = await requestApp('GET', `/api/schemes/active?retailerId=${retBId}`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(active403.status, 403);

    const eval403 = await requestApp('POST', '/api/schemes/evaluate', {
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { retailerId: retBId, items: [{ product: prodId, quantity: 2 }] },
    });
    assert.equal(eval403.status, 403);

    // Own retailer (retAId) -> 200 on all 3 endpoints
    const resolve200 = await requestApp('GET', `/api/rate-sheets/resolve?retailerId=${retAId}&productId=${prodId}&qty=1`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(resolve200.status, 200);
    assert.equal(resolve200.body.data.unitPrice, 500);

    const active200 = await requestApp('GET', `/api/schemes/active?retailerId=${retAId}`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(active200.status, 200);

    const eval200 = await requestApp('POST', '/api/schemes/evaluate', {
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { retailerId: retAId, items: [{ product: prodId, quantity: 2 }] },
    });
    assert.equal(eval200.status, 200);
    assert.equal(eval200.body.data.netPayable, 1000);
  });

  it('Guardrail 3 & Role Gates: soft-deletes rate sheets and schemes (isActive: false) and blocks Salesman writes', async () => {
    const salesmanToken = makeAuthToken(salesmanAId, 'Salesman');
    const managerToken = makeAuthToken(managerId, 'Manager');

    const blockSheetCreate = await requestApp('POST', '/api/rate-sheets', {
      headers: { Authorization: `Bearer ${salesmanToken}` },
      body: { name: 'Unauthorized', tier: 'Retailer', items: [] },
    });
    assert.equal(blockSheetCreate.status, 403);

    const blockSchemeCreate = await requestApp('POST', '/api/schemes', {
      headers: { Authorization: `Bearer ${salesmanToken}` },
      body: { name: 'Unauthorized', type: 'SLAB_DISCOUNT', slabs: [{ minOrderValue: 100, discountValue: 5 }] },
    });
    assert.equal(blockSchemeCreate.status, 403);

    let sheetUpdate = null;
    RateSheet.findByIdAndUpdate = (_id, upd) => {
      sheetUpdate = upd;
      return makeChainable({ _id: sheetId, name: 'Tier Sheet', isActive: false });
    };
    const delSheetRes = await requestApp('DELETE', `/api/rate-sheets/${sheetId}`, {
      headers: { Authorization: `Bearer ${managerToken}` },
    });
    assert.equal(delSheetRes.status, 200);
    assert.deepEqual(sheetUpdate, { $set: { isActive: false } });

    let schemeUpdate = null;
    TradeScheme.findByIdAndUpdate = (_id, upd) => {
      schemeUpdate = upd;
      return makeChainable({ _id: schemeId, name: 'Promo', isActive: false });
    };
    const delSchemeRes = await requestApp('DELETE', `/api/schemes/${schemeId}`, {
      headers: { Authorization: `Bearer ${managerToken}` },
    });
    assert.equal(delSchemeRes.status, 200);
    assert.deepEqual(schemeUpdate, { $set: { isActive: false } });
  });
});
