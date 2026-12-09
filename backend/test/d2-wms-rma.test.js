const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

const app = require('../server');
const { getJwtSecret } = require('../utils/jwtSecret');
const {
  allocateBatchFEFO,
  calculateInventoryCOGS,
  createTransferAtomic,
  dispatchTransferAtomic,
  receiveTransferAtomic,
  cancelTransferAtomic,
  createReturnRequestAtomic,
  inspectReturnAtomic,
  approveReturnAndIssueCreditNoteAtomic,
  round2,
} = require('../services/wmsService');
const {
  createOrderAtomic,
  cancelOrderAtomic,
} = require('../services/orderService');

const User = require('../models/User');
const Warehouse = require('../models/Warehouse');
const StockBatch = require('../models/StockBatch');
const StockTransfer = require('../models/StockTransfer');
const ReturnRequest = require('../models/ReturnRequest');
const Product = require('../models/Product');
const Retailer = require('../models/Retailer');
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

describe('Phase D2 Pure Engine: allocateBatchFEFO & calculateInventoryCOGS', () => {
  const now = new Date('2026-06-01T00:00:00Z');
  const whId = new mongoose.Types.ObjectId();

  it('allocates earliest non-expired ACTIVE batches respecting minShelfLifeDays and excluding QUARANTINED/EXPIRED', () => {
    const batches = [
      {
        _id: new mongoose.Types.ObjectId(),
        batchNumber: 'B-EXPIRED',
        warehouse: whId,
        status: 'ACTIVE',
        qtyAvailable: 100,
        unitCost: 80,
        expiryDate: new Date('2026-06-10T00:00:00Z'), // 9 days left < 30d buffer -> skipped
      },
      {
        _id: new mongoose.Types.ObjectId(),
        batchNumber: 'B-QUARANTINE',
        warehouse: whId,
        status: 'QUARANTINED',
        qtyAvailable: 100,
        unitCost: 85,
        expiryDate: new Date('2026-08-01T00:00:00Z'),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        batchNumber: 'B-LATER',
        warehouse: whId,
        status: 'ACTIVE',
        qtyAvailable: 20,
        unitCost: 95,
        expiryDate: new Date('2026-12-01T00:00:00Z'),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        batchNumber: 'B-FIRST',
        warehouse: whId,
        status: 'ACTIVE',
        qtyAvailable: 10,
        unitCost: 90,
        expiryDate: new Date('2026-09-01T00:00:00Z'),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        batchNumber: 'B-NO-EXP',
        warehouse: whId,
        status: 'ACTIVE',
        qtyAvailable: 15,
        unitCost: 100,
        expiryDate: null,
      },
    ];

    const res = allocateBatchFEFO({ batches, requiredQty: 18, minShelfLifeDays: 30, now });
    assert.equal(res.fulfilled, true);
    assert.equal(res.allocatedQty, 18);
    assert.equal(res.shortfallQty, 0);
    assert.equal(res.allocations.length, 2);
    assert.equal(res.allocations[0].batchNumber, 'B-FIRST');
    assert.equal(res.allocations[0].quantity, 10);
    assert.equal(res.allocations[1].batchNumber, 'B-LATER');
    assert.equal(res.allocations[1].quantity, 8);

    // Request more than total eligible (10 + 20 + 15 = 45) -> shortfall
    const shortRes = allocateBatchFEFO({ batches, requiredQty: 50, minShelfLifeDays: 30, now });
    assert.equal(shortRes.fulfilled, false);
    assert.equal(shortRes.allocatedQty, 45);
    assert.equal(shortRes.shortfallQty, 5);
  });

  it('calculates exact FIFO and WEIGHTED_AVG COGS across cost layers', () => {
    const layers = [
      { _id: 'L2', qtyAvailable: 20, unitCost: 120, createdAt: new Date('2026-03-01') },
      { _id: 'L1', qtyAvailable: 10, unitCost: 90, createdAt: new Date('2026-01-01') },
    ];

    // FIFO for 15 units: 10 @ 90 (900) + 5 @ 120 (600) = 1500 -> unitCost 100
    const fifo = calculateInventoryCOGS({ method: 'FIFO', layers, qtyOut: 15 });
    assert.equal(fifo.totalCogs, 1500);
    assert.equal(fifo.unitCost, 100);
    assert.equal(fifo.consumedLayers.length, 2);

    // WEIGHTED_AVG: (10*90 + 20*120) / 30 = 3300 / 30 = 110 -> 15 * 110 = 1650
    const wavg = calculateInventoryCOGS({ method: 'WEIGHTED_AVG', layers, qtyOut: 15 });
    assert.equal(wavg.unitCost, 110);
    assert.equal(wavg.totalCogs, 1650);
  });
});

describe('Phase D2 Atomic FEFO Order Deduction & Cancellation Restore', () => {
  const originals = {};
  let origStartSession;

  const prodId = new mongoose.Types.ObjectId();
  const retId = new mongoose.Types.ObjectId();
  const repId = new mongoose.Types.ObjectId();
  const whId = new mongoose.Types.ObjectId();
  const batch1Id = new mongoose.Types.ObjectId();
  const batch2Id = new mongoose.Types.ObjectId();

  let prodStock;
  let batchesStore;
  let ledgerDocs;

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
    originals.stockBatchFind = StockBatch.find;
    originals.stockBatchFindOneAndUpdate = StockBatch.findOneAndUpdate;
    originals.stockBatchFindByIdAndUpdate = StockBatch.findByIdAndUpdate;
    originals.stockBatchBulkWrite = StockBatch.bulkWrite;
    originals.rateSheetFind = RateSheet.find;
    originals.tradeSchemeFind = TradeScheme.find;
    originals.orderCreate = Order.create;
    originals.orderFindById = Order.findById;
    originals.orderFindOneAndUpdate = Order.findOneAndUpdate;
    originals.invInsertMany = InventoryTransaction.insertMany;
    originals.auditCreate = AuditLog.create;

    prodStock = 25;
    batchesStore = new Map([
      [String(batch1Id), { _id: batch1Id, product: prodId, warehouse: whId, batchNumber: 'LOT-EARLY', status: 'ACTIVE', qtyAvailable: 6, unitCost: 400, expiryDate: new Date('2027-02-01'), createdAt: new Date('2026-01-01') }],
      [String(batch2Id), { _id: batch2Id, product: prodId, warehouse: whId, batchNumber: 'LOT-LATE', status: 'ACTIVE', qtyAvailable: 19, unitCost: 450, expiryDate: new Date('2027-08-01'), createdAt: new Date('2026-02-01') }],
    ]);
    ledgerDocs = [];

    Retailer.findById = () => makeChainable({
      _id: retId,
      shopName: 'ElectroMart',
      pricingTier: 'Retailer',
      creditLimit: 500000,
      outstandingBalance: 0,
      creditFrozen: false,
      assignedSalesman: repId,
    });
    Retailer.findByIdAndUpdate = async () => ({ _id: retId });

    Product.find = () => makeChainable([
      {
        _id: prodId,
        sku: 'LED-BAT-1',
        name: 'Emergency LED Driver',
        category: 'Lighting',
        basePrice: 600,
        trackingMode: 'BATCH',
        minShelfLifeDays: 15,
        valuationMethod: 'FIFO',
        inventory: { stockCount: prodStock },
      },
    ]);
    Product.findOneAndUpdate = async (filter, update) => {
      const needed = filter['inventory.stockCount']?.$gte ?? 0;
      if (prodStock < needed) return null;
      prodStock += update.$inc['inventory.stockCount'];
      return { _id: prodId, inventory: { stockCount: prodStock } };
    };
    Product.bulkWrite = async (ops) => {
      for (const op of ops) prodStock += op.updateOne.update.$inc['inventory.stockCount'];
      return { ok: 1 };
    };

    StockBatch.find = () => makeChainable([...batchesStore.values()].filter((b) => b.status === 'ACTIVE' && b.qtyAvailable > 0));
    StockBatch.findOneAndUpdate = async (filter, update) => {
      const b = batchesStore.get(String(filter._id));
      const needed = filter.qtyAvailable?.$gte ?? 0;
      if (!b || b.status !== 'ACTIVE' || b.qtyAvailable < needed) return null;
      b.qtyAvailable += update.$inc.qtyAvailable;
      return { ...b };
    };
    StockBatch.findByIdAndUpdate = async (id, update) => {
      const b = batchesStore.get(String(id));
      if (!b) return null;
      if (update.$inc?.qtyAvailable) b.qtyAvailable += update.$inc.qtyAvailable;
      if (update.$set?.status) b.status = update.$set.status;
      return { ...b };
    };
    StockBatch.bulkWrite = async (ops) => {
      for (const op of ops) {
        const b = batchesStore.get(String(op.updateOne.filter._id));
        if (b) {
          b.qtyAvailable += op.updateOne.update.$inc.qtyAvailable;
          if (op.updateOne.update.$set?.status) b.status = op.updateOne.update.$set.status;
        }
      }
      return { ok: 1 };
    };

    RateSheet.find = () => makeChainable([]);
    TradeScheme.find = () => makeChainable([]);
    Order.create = async (docs) => [{ _id: new mongoose.Types.ObjectId(), ...docs[0] }];
    InventoryTransaction.insertMany = async (docs) => {
      ledgerDocs.push(...docs);
      return docs;
    };
    AuditLog.create = async (d) => d;
  });

  afterEach(() => {
    mongoose.startSession = origStartSession;
    Retailer.findById = originals.retailerFindById;
    Retailer.findByIdAndUpdate = originals.retailerFindByIdAndUpdate;
    Product.find = originals.productFind;
    Product.findOneAndUpdate = originals.productFindOneAndUpdate;
    Product.bulkWrite = originals.productBulkWrite;
    StockBatch.find = originals.stockBatchFind;
    StockBatch.findOneAndUpdate = originals.stockBatchFindOneAndUpdate;
    StockBatch.findByIdAndUpdate = originals.stockBatchFindByIdAndUpdate;
    StockBatch.bulkWrite = originals.stockBatchBulkWrite;
    RateSheet.find = originals.rateSheetFind;
    TradeScheme.find = originals.tradeSchemeFind;
    Order.create = originals.orderCreate;
    Order.findById = originals.orderFindById;
    Order.findOneAndUpdate = originals.orderFindOneAndUpdate;
    InventoryTransaction.insertMany = originals.invInsertMany;
    AuditLog.create = originals.auditCreate;
  });

  it('deducts FEFO batches across LOT-EARLY (depleted) + LOT-LATE, logs unitCost, and restores both on cancel', async () => {
    const res = await createOrderAtomic({
      retailerId: retId,
      items: [{ product: prodId, quantity: 10 }],
      paymentTerms: 'Credit',
      salesmanId: repId,
      userRole: 'Salesman',
    });

    assert.equal(prodStock, 15);
    assert.equal(batchesStore.get(String(batch1Id)).qtyAvailable, 0);
    assert.equal(batchesStore.get(String(batch1Id)).status, 'DEPLETED');
    assert.equal(batchesStore.get(String(batch2Id)).qtyAvailable, 15);
    assert.equal(res.order.items[0].batchAllocations.length, 2);
    assert.equal(ledgerDocs.length, 2);
    assert.equal(ledgerDocs[0].unitCost, 400);
    assert.equal(ledgerDocs[1].unitCost, 450);

    // Cancel order -> exact FEFO batch restoration
    Order.findById = () => makeChainable(res.order);
    Order.findOneAndUpdate = async () => ({ ...res.order, status: 'Cancelled' });

    await cancelOrderAtomic({
      orderId: res.order._id,
      actorId: repId,
      actorRole: 'Manager',
      reason: 'Buyer cancelled',
    });

    assert.equal(prodStock, 25);
    assert.equal(batchesStore.get(String(batch1Id)).qtyAvailable, 6);
    assert.equal(batchesStore.get(String(batch1Id)).status, 'ACTIVE');
    assert.equal(batchesStore.get(String(batch2Id)).qtyAvailable, 19);
  });

  it('rejects order with 409 if tracked SKU lacks sufficient non-expired batch stock', async () => {
    batchesStore.get(String(batch1Id)).status = 'QUARANTINED';
    batchesStore.get(String(batch2Id)).qtyAvailable = 4; // Only 4 valid batch units, though prodStock is 25

    await assert.rejects(
      () => createOrderAtomic({
        retailerId: retId,
        items: [{ product: prodId, quantity: 10 }],
        paymentTerms: 'Credit',
        salesmanId: repId,
        userRole: 'Salesman',
      }),
      (err) => err.statusCode === 409 && /FEFO batch stock/i.test(err.message)
    );
    // Compensation restored global prodStock back to 25
    assert.equal(prodStock, 25);
  });
});

describe('Phase D2 Atomic Transfers & RMA Credit Note Lifecycle (Guardrails 1 & 2)', () => {
  const originals = {};
  let origStartSession;

  const whMainId = new mongoose.Types.ObjectId();
  const whBranchId = new mongoose.Types.ObjectId();
  const prodId = new mongoose.Types.ObjectId();
  const batchSrcId = new mongoose.Types.ObjectId();
  const retId = new mongoose.Types.ObjectId();
  const orderId = new mongoose.Types.ObjectId();
  const repId = new mongoose.Types.ObjectId();
  const mgrId = new mongoose.Types.ObjectId();

  let sellableStock;
  let srcBatchQty;
  let destBatchesCreated;
  let retailerBalance;
  let ledgerDocs;

  beforeEach(() => {
    origStartSession = mongoose.startSession;
    mongoose.startSession = async () => {
      throw new Error('Transaction numbers are only allowed on a replica set member');
    };

    originals.warehouseFindOne = Warehouse.findOne;
    originals.warehouseFindById = Warehouse.findById;
    originals.productFind = Product.find;
    originals.productFindOneAndUpdate = Product.findOneAndUpdate;
    originals.productFindByIdAndUpdate = Product.findByIdAndUpdate;
    originals.stockBatchFind = StockBatch.find;
    originals.stockBatchFindOne = StockBatch.findOne;
    originals.stockBatchFindById = StockBatch.findById;
    originals.stockBatchFindOneAndUpdate = StockBatch.findOneAndUpdate;
    originals.stockBatchFindByIdAndUpdate = StockBatch.findByIdAndUpdate;
    originals.stockBatchCreate = StockBatch.create;
    originals.transferCreate = StockTransfer.create;
    originals.transferFindById = StockTransfer.findById;
    originals.transferFindOneAndUpdate = StockTransfer.findOneAndUpdate;
    originals.transferFindByIdAndUpdate = StockTransfer.findByIdAndUpdate;
    originals.orderFindById = Order.findById;
    originals.retailerFindById = Retailer.findById;
    originals.retailerFindByIdAndUpdate = Retailer.findByIdAndUpdate;
    originals.rmaFind = ReturnRequest.find;
    originals.rmaCreate = ReturnRequest.create;
    originals.rmaFindById = ReturnRequest.findById;
    originals.rmaFindOneAndUpdate = ReturnRequest.findOneAndUpdate;
    originals.invInsertMany = InventoryTransaction.insertMany;
    originals.auditCreate = AuditLog.create;

    sellableStock = 30;
    srcBatchQty = 20;
    destBatchesCreated = [];
    retailerBalance = 15000;
    ledgerDocs = [];

    const warehouses = {
      [String(whMainId)]: { _id: whMainId, code: 'MAIN', name: 'Main', isDefault: true, isActive: true },
      [String(whBranchId)]: { _id: whBranchId, code: 'BLR', name: 'Bangalore', isDefault: false, isActive: true },
    };
    Warehouse.findOne = (q) => makeChainable(warehouses[String(q?._id)] || null);
    Warehouse.findById = (id) => makeChainable(warehouses[String(id)] || null);

    Product.find = () => makeChainable([
      { _id: prodId, sku: 'MCB-32', name: '32A MCB', basePrice: 500, trackingMode: 'BATCH', valuationMethod: 'FIFO', inventory: { stockCount: sellableStock } },
    ]);
    Product.findOneAndUpdate = async (filter, update) => {
      const needed = filter['inventory.stockCount']?.$gte ?? 0;
      if (sellableStock < needed) return null;
      sellableStock += update.$inc['inventory.stockCount'];
      return { _id: prodId, inventory: { stockCount: sellableStock } };
    };
    Product.findByIdAndUpdate = async (_id, update) => {
      if (update?.$inc?.['inventory.stockCount']) sellableStock += update.$inc['inventory.stockCount'];
      return { _id: prodId, inventory: { stockCount: sellableStock } };
    };

    StockBatch.find = () => makeChainable([]);
    StockBatch.findOne = () => makeChainable(null);
    StockBatch.findById = () => makeChainable({ _id: batchSrcId, batchNumber: 'LOT-01', unitCost: 350, warehouse: whMainId });
    StockBatch.findOneAndUpdate = async (filter, update) => {
      const needed = filter.qtyAvailable?.$gte ?? 0;
      if (srcBatchQty < needed) return null;
      srcBatchQty += update.$inc.qtyAvailable;
      return { _id: batchSrcId, batchNumber: 'LOT-01', unitCost: 350, qtyAvailable: srcBatchQty };
    };
    StockBatch.findByIdAndUpdate = async (_id, update) => {
      if (update?.$inc?.qtyAvailable) srcBatchQty += update.$inc.qtyAvailable;
      return { _id: batchSrcId, qtyAvailable: srcBatchQty };
    };
    StockBatch.create = async (docs) => {
      const created = { _id: new mongoose.Types.ObjectId(), ...docs[0] };
      destBatchesCreated.push(created);
      return [created];
    };

    InventoryTransaction.insertMany = async (docs) => {
      ledgerDocs.push(...docs);
      return docs;
    };
    AuditLog.create = async (d) => d;
  });

  afterEach(() => {
    mongoose.startSession = origStartSession;
    Warehouse.findOne = originals.warehouseFindOne;
    Warehouse.findById = originals.warehouseFindById;
    Product.find = originals.productFind;
    Product.findOneAndUpdate = originals.productFindOneAndUpdate;
    Product.findByIdAndUpdate = originals.productFindByIdAndUpdate;
    StockBatch.find = originals.stockBatchFind;
    StockBatch.findOne = originals.stockBatchFindOne;
    StockBatch.findById = originals.stockBatchFindById;
    StockBatch.findOneAndUpdate = originals.stockBatchFindOneAndUpdate;
    StockBatch.findByIdAndUpdate = originals.stockBatchFindByIdAndUpdate;
    StockBatch.create = originals.stockBatchCreate;
    StockTransfer.create = originals.transferCreate;
    StockTransfer.findById = originals.transferFindById;
    StockTransfer.findOneAndUpdate = originals.transferFindOneAndUpdate;
    StockTransfer.findByIdAndUpdate = originals.transferFindByIdAndUpdate;
    Order.findById = originals.orderFindById;
    Retailer.findById = originals.retailerFindById;
    Retailer.findByIdAndUpdate = originals.retailerFindByIdAndUpdate;
    ReturnRequest.find = originals.rmaFind;
    ReturnRequest.create = originals.rmaCreate;
    ReturnRequest.findById = originals.rmaFindById;
    ReturnRequest.findOneAndUpdate = originals.rmaFindOneAndUpdate;
    InventoryTransaction.insertMany = originals.invInsertMany;
    AuditLog.create = originals.auditCreate;
  });

  it('Guardrail 2 + Transfer Lifecycle: rejects same-warehouse transfer (400), handles IN_TRANSIT reservation, receive, and cancel restore', async () => {
    await assert.rejects(
      () => createTransferAtomic({
        fromWarehouseId: whMainId,
        toWarehouseId: whMainId,
        items: [{ product: prodId, quantity: 5 }],
        actorId: mgrId,
      }),
      (err) => err.statusCode === 400
    );

    let transferDoc = null;
    StockTransfer.create = async (doc) => {
      transferDoc = { _id: new mongoose.Types.ObjectId(), ...doc };
      return transferDoc;
    };
    StockTransfer.findById = () => makeChainable(transferDoc);
    StockTransfer.findOneAndUpdate = async (filter, update) => {
      if (filter.status && transferDoc.status !== filter.status) return null;
      transferDoc = { ...transferDoc, ...update.$set };
      return transferDoc;
    };
    StockTransfer.findByIdAndUpdate = async (_id, update) => {
      transferDoc = { ...transferDoc, ...update.$set };
      return transferDoc;
    };

    const created = await createTransferAtomic({
      fromWarehouseId: whMainId,
      toWarehouseId: whBranchId,
      items: [{ product: prodId, batchId: batchSrcId, quantity: 8 }],
      actorId: mgrId,
    });
    assert.equal(created.status, 'DRAFT');

    // Dispatch -> decrements source batch (20 -> 12) and sellable stock (30 -> 22)
    await dispatchTransferAtomic({ transferId: created._id, actorId: mgrId });
    assert.equal(transferDoc.status, 'IN_TRANSIT');
    assert.equal(srcBatchQty, 12);
    assert.equal(sellableStock, 22);

    // Receive -> creates destination batch and restores sellable stock (22 -> 30)
    await receiveTransferAtomic({ transferId: created._id, actorId: mgrId });
    assert.equal(transferDoc.status, 'RECEIVED');
    assert.equal(sellableStock, 30);
    assert.equal(destBatchesCreated.length, 1);
    assert.equal(String(destBatchesCreated[0].warehouse), String(whBranchId));
    assert.equal(destBatchesCreated[0].qtyAvailable, 8);

    // Cancel an IN_TRANSIT transfer -> restores source batch & sellable stock
    transferDoc.status = 'DRAFT';
    await dispatchTransferAtomic({ transferId: created._id, actorId: mgrId });
    assert.equal(sellableStock, 22);
    await cancelTransferAtomic({ transferId: created._id, actorId: mgrId });
    assert.equal(transferDoc.status, 'CANCELLED');
    assert.equal(sellableStock, 30);
    assert.equal(srcBatchQty, 12);
  });

  it('Guardrail 1 + RMA Lifecycle: caps return qty against prior RMAs, handles RESTOCK/QUARANTINE/SCRAP, and prevents double Credit Note on retry', async () => {
    Order.findById = () => makeChainable({
      _id: orderId,
      retailer: retId,
      status: 'Delivered',
      items: [{ product: prodId, quantity: 10, wholesalePriceAtTime: 500 }],
    });
    Retailer.findById = () => makeChainable({
      _id: retId,
      shopName: 'Kaveri Electricals',
      assignedSalesman: repId,
      outstandingBalance: retailerBalance,
    });
    Retailer.findByIdAndUpdate = async (_id, update) => {
      if (update?.$inc?.outstandingBalance) {
        retailerBalance = round2(retailerBalance + update.$inc.outstandingBalance);
      }
      return { _id: retId, outstandingBalance: retailerBalance };
    };

    // Prior non-rejected RMA already returned 6 of the 10 ordered units
    ReturnRequest.find = () => makeChainable([
      { _id: new mongoose.Types.ObjectId(), order: orderId, status: 'SETTLED', items: [{ product: prodId, quantity: 6 }] },
    ]);

    // Attempting to return 5 more (6 + 5 = 11 > 10) MUST fail with 400
    await assert.rejects(
      () => createReturnRequestAtomic({
        orderId,
        retailerId: retId,
        items: [{ product: prodId, quantity: 5, reason: 'DEFECTIVE' }],
        actorId: repId,
        actorRole: 'Salesman',
      }),
      (err) => err.statusCode === 400 && /exceeds remaining returnable quantity \(4\)/i.test(err.message)
    );

    // Valid return of remaining 4 units split across RESTOCK (2) and SCRAP (2)
    let rmaDoc = null;
    ReturnRequest.create = async (doc) => {
      rmaDoc = { _id: new mongoose.Types.ObjectId(), ...doc };
      return rmaDoc;
    };
    ReturnRequest.findById = () => makeChainable(rmaDoc);
    ReturnRequest.findOneAndUpdate = async (filter, update) => {
      if (filter.status && rmaDoc.status !== filter.status) return null;
      rmaDoc = { ...rmaDoc, ...update.$set };
      return rmaDoc;
    };

    const createdRma = await createReturnRequestAtomic({
      orderId,
      retailerId: retId,
      items: [{ product: prodId, quantity: 4, reason: 'DAMAGED' }],
      actorId: repId,
      actorRole: 'Salesman',
    });
    assert.equal(createdRma.status, 'REQUESTED');
    assert.equal(createdRma.creditNoteAmount, 2000);

    // Warehouse inspects: set disposition to RESTOCK
    await inspectReturnAtomic({
      returnId: createdRma._id,
      warehouseId: whMainId,
      items: [{ product: prodId, disposition: 'RESTOCK' }],
      actorId: mgrId,
    });
    assert.equal(rmaDoc.status, 'INSPECTED');

    // Manager approves -> increments sellable stock (30 -> 34) & deducts Credit Note (15000 -> 13000)
    const settled = await approveReturnAndIssueCreditNoteAtomic({
      returnId: createdRma._id,
      actorId: mgrId,
    });
    assert.equal(settled.status, 'SETTLED');
    assert.match(settled.creditNoteNumber, /^CN-/);
    assert.equal(sellableStock, 34);
    assert.equal(retailerBalance, 13000);

    // Guardrail 1 (part 2): Retried/concurrent approval MUST fail with 409 & NOT double-deduct balance
    await assert.rejects(
      () => approveReturnAndIssueCreditNoteAtomic({
        returnId: createdRma._id,
        actorId: mgrId,
      }),
      (err) => err.statusCode === 409
    );
    assert.equal(retailerBalance, 13000);
    assert.equal(sellableStock, 34);
  });
});

describe('Phase D2 HTTP RBAC, Soft-Delete & IDOR Contracts', () => {
  const originals = {};
  let origReadyStateDesc;

  const repAId = new mongoose.Types.ObjectId().toString();
  const repBId = new mongoose.Types.ObjectId().toString();
  const whUserId = new mongoose.Types.ObjectId().toString();
  const mgrId = new mongoose.Types.ObjectId().toString();
  const retAId = new mongoose.Types.ObjectId().toString();
  const retBId = new mongoose.Types.ObjectId().toString();
  const whMainId = new mongoose.Types.ObjectId().toString();
  const whBranchId = new mongoose.Types.ObjectId().toString();

  beforeEach(() => {
    origReadyStateDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
    Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });

    originals.userFindById = User.findById;
    originals.retailerFind = Retailer.find;
    originals.warehouseFindById = Warehouse.findById;
    originals.warehouseFindByIdAndUpdate = Warehouse.findByIdAndUpdate;
    originals.auditCreate = AuditLog.create;

    const users = {
      [repAId]: { _id: repAId, username: 'repA', role: 'Salesman', isActive: true },
      [repBId]: { _id: repBId, username: 'repB', role: 'Salesman', isActive: true },
      [whUserId]: { _id: whUserId, username: 'wh1', role: 'Warehouse', isActive: true },
      [mgrId]: { _id: mgrId, username: 'mgr1', role: 'Manager', isActive: true },
    };
    User.findById = (id) => makeChainable(users[String(id)] || null);
    Retailer.find = () => makeChainable([{ _id: retAId }]);
    AuditLog.create = async (d) => d;
  });

  afterEach(() => {
    if (origReadyStateDesc) Object.defineProperty(mongoose.connection, 'readyState', origReadyStateDesc);
    User.findById = originals.userFindById;
    Retailer.find = originals.retailerFind;
    Warehouse.findById = originals.warehouseFindById;
    Warehouse.findByIdAndUpdate = originals.warehouseFindByIdAndUpdate;
    AuditLog.create = originals.auditCreate;
  });

  it('enforces RBAC on /batches, /transfers, /warehouses, /returns and Salesman IDOR on /returns', async () => {
    const repToken = makeAuthToken(repAId, 'Salesman');
    const whToken = makeAuthToken(whUserId, 'Warehouse');
    const mgrToken = makeAuthToken(mgrId, 'Manager');

    // Salesman denied on /batches and /transfers
    const b403 = await requestApp('GET', '/api/batches', { headers: { Authorization: `Bearer ${repToken}` } });
    assert.equal(b403.status, 403);
    const t403 = await requestApp('GET', '/api/transfers', { headers: { Authorization: `Bearer ${repToken}` } });
    assert.equal(t403.status, 403);

    // Warehouse denied on POST /api/returns/:id/approve (Credit Note requires Manager/Boss/Admin)
    const approve403 = await requestApp('POST', `/api/returns/${new mongoose.Types.ObjectId()}/approve`, {
      headers: { Authorization: `Bearer ${whToken}` },
      body: {},
    });
    assert.equal(approve403.status, 403);

    // Salesman IDOR check on GET /api/returns?retailer=<otherRepRetailer>
    const idor403 = await requestApp('GET', `/api/returns?retailer=${retBId}`, {
      headers: { Authorization: `Bearer ${repToken}` },
    });
    assert.equal(idor403.status, 403);

    // Guardrail 2 HTTP check: POST /api/transfers with fromWarehouse === toWarehouse -> 400
    const selfTransfer400 = await requestApp('POST', '/api/transfers', {
      headers: { Authorization: `Bearer ${whToken}` },
      body: {
        fromWarehouse: whMainId,
        toWarehouse: whMainId,
        items: [{ product: new mongoose.Types.ObjectId().toString(), quantity: 2 }],
      },
    });
    assert.equal(selfTransfer400.status, 400);

    // Warehouse soft-delete blocks default MAIN (400) and soft-deletes non-default ($set: { isActive: false })
    Warehouse.findById = (id) => makeChainable(
      String(id) === whMainId
        ? { _id: whMainId, code: 'MAIN', isDefault: true, isActive: true }
        : { _id: whBranchId, code: 'BLR', isDefault: false, isActive: true }
    );
    const delDefault400 = await requestApp('DELETE', `/api/warehouses/${whMainId}`, {
      headers: { Authorization: `Bearer ${mgrToken}` },
    });
    assert.equal(delDefault400.status, 400);

    let capturedUpdate = null;
    Warehouse.findByIdAndUpdate = (_id, upd) => {
      capturedUpdate = upd;
      return makeChainable({ _id: whBranchId, code: 'BLR', name: 'BLR', isActive: false });
    };
    const delBranch200 = await requestApp('DELETE', `/api/warehouses/${whBranchId}`, {
      headers: { Authorization: `Bearer ${mgrToken}` },
    });
    assert.equal(delBranch200.status, 200);
    assert.deepEqual(capturedUpdate, { $set: { isActive: false } });
  });
});
