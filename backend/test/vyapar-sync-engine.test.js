const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

const app = require('../server');
const { getJwtSecret } = require('../utils/jwtSecret');
const { hashConnectorKey } = require('../middleware/vyaparAuthMiddleware');
const {
  computeSyncKey,
  computePayloadHash,
  ingestVyaparBatch,
  resolveConflictLog,
} = require('../services/vyapar/vyaparIngestionService');

const User = require('../models/User');
const Product = require('../models/Product');
const Retailer = require('../models/Retailer');
const Supplier = require('../models/Supplier');
const Order = require('../models/Order');
const PurchaseOrder = require('../models/PurchaseOrder');
const Collection = require('../models/Collection');
const InventoryTransaction = require('../models/InventoryTransaction');
const AuditLog = require('../models/AuditLog');
const VyaparMapping = require('../models/VyaparMapping');
const VyaparSyncLog = require('../models/VyaparSyncLog');
const VyaparConnectorKey = require('../models/VyaparConnectorKey');

const { VyaparConnectorAgent } = require('../../connectors/vyapar-agent/agent');
const { FileStabilityTracker } = require('../../connectors/vyapar-agent/lib/fileStability');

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

describe('Vyapar Dual Auth & RBAC Security Contracts', () => {
  const originals = {};
  let origReadyStateDesc;

  beforeEach(() => {
    origReadyStateDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
    Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
    originals.userFindById = User.findById;
    originals.keyFindOne = VyaparConnectorKey.findOne;
    originals.keyUpdateOne = VyaparConnectorKey.updateOne;
    originals.keyFind = VyaparConnectorKey.find;
  });

  afterEach(() => {
    if (origReadyStateDesc) Object.defineProperty(mongoose.connection, 'readyState', origReadyStateDesc);
    else delete mongoose.connection.readyState;
    User.findById = originals.userFindById;
    VyaparConnectorKey.findOne = originals.keyFindOne;
    VyaparConnectorKey.updateOne = originals.keyUpdateOne;
    VyaparConnectorKey.find = originals.keyFind;
  });

  it('rejects unauthenticated requests to /api/connectors/vyapar/sync with 401', async () => {
    const res = await requestApp('POST', '/api/connectors/vyapar/sync', { body: { vouchers: [] } });
    assert.equal(res.status, 401);
  });

  it('forbids Salesman JWT on /api/connectors/vyapar/sync and Manager JWT on /keys with 403', async () => {
    const salesmanId = new mongoose.Types.ObjectId().toString();
    const managerId = new mongoose.Types.ObjectId().toString();
    const salesmanToken = jwt.sign({ id: salesmanId, role: 'Salesman', tokenVersion: 0 }, getJwtSecret());
    const managerToken = jwt.sign({ id: managerId, role: 'Manager', tokenVersion: 0 }, getJwtSecret());

    User.findById = (id) =>
      makeChainable({
        _id: id,
        role: String(id) === salesmanId ? 'Salesman' : 'Manager',
        isActive: true,
        tokenVersion: 0,
      });

    const resSalesman = await requestApp('POST', '/api/connectors/vyapar/sync', {
      headers: { Authorization: `Bearer ${salesmanToken}` },
      body: { vouchers: [] },
    });
    assert.equal(resSalesman.status, 403);

    const resManagerKeys = await requestApp('GET', '/api/connectors/vyapar/keys', {
      headers: { Authorization: `Bearer ${managerToken}` },
    });
    assert.equal(resManagerKeys.status, 403);
  });

  it('authenticates valid X-Connector-Key on /heartbeat and rejects revoked/invalid keys with 401', async () => {
    const rawKey = 'vyk_live_test_secret_1234567890';
    const keyHash = hashConnectorKey(rawKey);
    const keyDoc = {
      _id: new mongoose.Types.ObjectId(),
      distributorId: 'DIST-CHENNAI',
      label: 'Counter PC 1',
      keyHash,
      isActive: true,
      createdBy: new mongoose.Types.ObjectId(),
    };

    VyaparConnectorKey.findOne = (filter) =>
      makeChainable(filter.keyHash === keyHash ? keyDoc : null);
    VyaparConnectorKey.updateOne = async () => ({ acknowledged: true });

    const okRes = await requestApp('POST', '/api/connectors/vyapar/heartbeat', {
      headers: { 'X-Connector-Key': rawKey },
      body: { hostname: 'BILLING-PC', version: '1.0.0', outboxCount: 2, queueSize: 0 },
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.body.distributorId, 'DIST-CHENNAI');

    const badRes = await requestApp('POST', '/api/connectors/vyapar/heartbeat', {
      headers: { 'X-Connector-Key': 'vyk_live_revoked_or_wrong' },
      body: {},
    });
    assert.equal(badRes.status, 401);
  });
});

describe('Vyapar Ingestion Engine (Atomicity, Quarantine, Idempotency, INWARD/OUTWARD, Conflict Delta)', () => {
  const originals = {};
  let productsStore;
  let retailersStore;
  let suppliersStore;
  let ordersStore;
  let poStore;
  let collectionsStore;
  let invTxStore;
  let auditStore;
  let mappingsStore;
  let logsStore;

  const actorId = new mongoose.Types.ObjectId();

  function attachLogSave(doc) {
    doc.save = async function save() {
      const idx = logsStore.findIndex((l) => String(l._id) === String(this._id));
      if (idx >= 0) logsStore[idx] = this;
      else logsStore.push(this);
      return this;
    };
    return doc;
  }

  beforeEach(() => {
    productsStore = [
      {
        _id: new mongoose.Types.ObjectId(),
        sku: 'WIP-LED-9W',
        productCode: 'WIP-LED-9W',
        name: 'Wipro 9W LED',
        hsnCode: '85395000',
        barcode: '8901234567890',
        inventory: { stockCount: 5, physicalPath: 'Zone 1 > Rack A' },
      },
    ];
    retailersStore = [
      {
        _id: new mongoose.Types.ObjectId(),
        shopName: 'Sri Lakshmi Electricals',
        gstNumber: '33AABCU9603R1ZM',
        assignedSalesman: actorId,
        outstandingBalance: 1000,
      },
    ];
    suppliersStore = [
      {
        _id: new mongoose.Types.ObjectId(),
        name: 'Wipro Lighting',
        gstNumber: '29AAACW0387R1Z9',
        totalPurchasedValue: 0,
      },
    ];
    ordersStore = [];
    poStore = [];
    collectionsStore = [];
    invTxStore = [];
    auditStore = [];
    mappingsStore = [];
    logsStore = [];

    // Backup originals
    originals.startSession = mongoose.startSession;
    originals.VyaparMappingFind = VyaparMapping.find;
    originals.VyaparMappingBulkWrite = VyaparMapping.bulkWrite;
    originals.VyaparSyncLogFind = VyaparSyncLog.find;
    originals.VyaparSyncLogFindById = VyaparSyncLog.findById;
    originals.VyaparSyncLogCreate = VyaparSyncLog.create;
    originals.ProductFind = Product.find;
    originals.ProductFindById = Product.findById;
    originals.ProductFindOneAndUpdate = Product.findOneAndUpdate;
    originals.ProductFindByIdAndUpdate = Product.findByIdAndUpdate;
    originals.ProductBulkWrite = Product.bulkWrite;
    originals.RetailerFind = Retailer.find;
    originals.RetailerFindByIdAndUpdate = Retailer.findByIdAndUpdate;
    originals.SupplierFind = Supplier.find;
    originals.SupplierFindByIdAndUpdate = Supplier.findByIdAndUpdate;
    originals.OrderCreate = Order.create;
    originals.OrderFindByIdAndUpdate = Order.findByIdAndUpdate;
    originals.PurchaseOrderCreate = PurchaseOrder.create;
    originals.CollectionCreate = Collection.create;
    originals.CollectionFindByIdAndUpdate = Collection.findByIdAndUpdate;
    originals.InventoryTransactionInsertMany = InventoryTransaction.insertMany;
    originals.AuditLogCreate = AuditLog.create;

    // Simulate standalone compensating transaction mode cleanly
    mongoose.startSession = async () => ({
      withTransaction: async (fn) => fn(),
      endSession: async () => {},
    });

    VyaparMapping.find = () => makeChainable(mappingsStore);
    VyaparMapping.bulkWrite = async (ops) => {
      for (const op of ops) {
        const doc = op.updateOne?.update?.$setOnInsert;
        if (doc && !mappingsStore.some((m) => m.entityType === doc.entityType && m.vyaparKey === doc.vyaparKey)) {
          mappingsStore.push({ _id: new mongoose.Types.ObjectId(), ...doc });
        }
      }
      return { ok: 1 };
    };

    VyaparSyncLog.find = (filter) => {
      const keys = filter?.syncKey?.$in || [];
      return Promise.resolve(logsStore.filter((l) => keys.includes(l.syncKey)));
    };
    VyaparSyncLog.findById = async (id) => logsStore.find((l) => String(l._id) === String(id)) || null;
    VyaparSyncLog.create = async (fields) => {
      const doc = attachLogSave({ _id: new mongoose.Types.ObjectId(), ...fields });
      logsStore.push(doc);
      return doc;
    };

    Product.find = () => makeChainable(productsStore);
    Product.findById = (id) => makeChainable(productsStore.find((p) => String(p._id) === String(id)) || null);
    Product.findOneAndUpdate = async (filter, update) => {
      const prod = productsStore.find((p) => String(p._id) === String(filter._id));
      if (!prod) return null;
      const gte = filter['inventory.stockCount']?.$gte;
      if (gte !== undefined && prod.inventory.stockCount < gte) return null;
      if (update.$inc?.['inventory.stockCount']) {
        prod.inventory.stockCount += update.$inc['inventory.stockCount'];
      }
      return prod;
    };
    Product.findByIdAndUpdate = async (id, update) => {
      const prod = productsStore.find((p) => String(p._id) === String(id));
      if (prod && update.$inc?.['inventory.stockCount']) {
        prod.inventory.stockCount += update.$inc['inventory.stockCount'];
      }
      return prod;
    };
    Product.bulkWrite = async (ops) => {
      for (const op of ops) {
        const id = op.updateOne?.filter?._id;
        const delta = op.updateOne?.update?.$inc?.['inventory.stockCount'] || 0;
        const prod = productsStore.find((p) => String(p._id) === String(id));
        if (prod) prod.inventory.stockCount += delta;
      }
      return { ok: 1 };
    };

    Retailer.find = () => makeChainable(retailersStore);
    Retailer.findByIdAndUpdate = async (id, update) => {
      const r = retailersStore.find((x) => String(x._id) === String(id));
      if (r && update.$inc?.outstandingBalance) {
        r.outstandingBalance = Math.round((r.outstandingBalance + update.$inc.outstandingBalance) * 100) / 100;
      }
      return r;
    };

    Supplier.find = () => makeChainable(suppliersStore);
    Supplier.findByIdAndUpdate = async (id, update) => {
      const s = suppliersStore.find((x) => String(x._id) === String(id));
      if (s && update.$inc?.totalPurchasedValue) {
        s.totalPurchasedValue += update.$inc.totalPurchasedValue;
      }
      return s;
    };

    Order.create = async (docs) => {
      const created = docs.map((d) => ({ _id: new mongoose.Types.ObjectId(), ...d }));
      ordersStore.push(...created);
      return created;
    };
    Order.findByIdAndUpdate = async (id, update) => {
      const ord = ordersStore.find((o) => String(o._id) === String(id));
      if (ord && update.$set) Object.assign(ord, update.$set);
      return ord;
    };

    PurchaseOrder.create = async (docs) => {
      const created = docs.map((d) => ({ _id: new mongoose.Types.ObjectId(), ...d }));
      poStore.push(...created);
      return created;
    };

    Collection.create = async (docs) => {
      const created = docs.map((d) => ({ _id: new mongoose.Types.ObjectId(), ...d }));
      collectionsStore.push(...created);
      return created;
    };
    Collection.findByIdAndUpdate = async (id, update) => {
      const col = collectionsStore.find((c) => String(c._id) === String(id));
      if (col && update.$set) Object.assign(col, update.$set);
      return col;
    };

    InventoryTransaction.insertMany = async (docs) => {
      invTxStore.push(...docs);
      return docs;
    };
    AuditLog.create = async (docs) => {
      const arr = Array.isArray(docs) ? docs : [docs];
      auditStore.push(...arr);
      return arr;
    };
  });

  afterEach(() => {
    mongoose.startSession = originals.startSession;
    VyaparMapping.find = originals.VyaparMappingFind;
    VyaparMapping.bulkWrite = originals.VyaparMappingBulkWrite;
    VyaparSyncLog.find = originals.VyaparSyncLogFind;
    VyaparSyncLog.findById = originals.VyaparSyncLogFindById;
    VyaparSyncLog.create = originals.VyaparSyncLogCreate;
    Product.find = originals.ProductFind;
    Product.findById = originals.ProductFindById;
    Product.findOneAndUpdate = originals.ProductFindOneAndUpdate;
    Product.findByIdAndUpdate = originals.ProductFindByIdAndUpdate;
    Product.bulkWrite = originals.ProductBulkWrite;
    Retailer.find = originals.RetailerFind;
    Retailer.findByIdAndUpdate = originals.RetailerFindByIdAndUpdate;
    Supplier.find = originals.SupplierFind;
    Supplier.findByIdAndUpdate = originals.SupplierFindByIdAndUpdate;
    Order.create = originals.OrderCreate;
    Order.findByIdAndUpdate = originals.OrderFindByIdAndUpdate;
    PurchaseOrder.create = originals.PurchaseOrderCreate;
    Collection.create = originals.CollectionCreate;
    Collection.findByIdAndUpdate = originals.CollectionFindByIdAndUpdate;
    InventoryTransaction.insertMany = originals.InventoryTransactionInsertMany;
    AuditLog.create = originals.AuditLogCreate;
  });

  it('sorts Purchase before Sales, uses INWARD/OUTWARD enum values, posts Round_Off + paidAmount, and quarantines unmapped vouchers', async () => {
    // Sales voucher asks for 10 units (initial stock is 5), Purchase voucher inwarding 20 units is listed AFTER Sales!
    const batchVouchers = [
      {
        voucherType: 'SALES',
        invoiceNo: 'INV-1001',
        financialYear: 'FY2026-27',
        party: { vyaparKey: '33AABCU9603R1ZM', vyaparName: 'Sri Lakshmi Electricals', gstin: '33AABCU9603R1ZM' },
        items: [{ vyaparKey: 'WIP-LED-9W', sku: 'WIP-LED-9W', itemName: 'Wipro 9W LED', quantity: 10, rate: 99.65, amount: 996.5 }],
        grossAmount: 996.5,
        roundOffAmount: 0.5,
        netPayable: 997,
        paidAmount: 400,
        paymentMode: 'UPI',
      },
      {
        voucherType: 'PURCHASE',
        invoiceNo: 'PUR-9001',
        financialYear: 'FY2026-27',
        party: { vyaparKey: '29AAACW0387R1Z9', vyaparName: 'Wipro Lighting', gstin: '29AAACW0387R1Z9' },
        items: [{ vyaparKey: 'WIP-LED-9W', sku: 'WIP-LED-9W', itemName: 'Wipro 9W LED', quantity: 20, rate: 75, amount: 1500 }],
        grossAmount: 1500,
        roundOffAmount: 0,
        netPayable: 1500,
        paidAmount: 0,
      },
      {
        voucherType: 'SALES',
        invoiceNo: 'INV-1002-UNMAPPED',
        financialYear: 'FY2026-27',
        party: { vyaparKey: 'UNKNOWN-SHOP', vyaparName: 'Unknown Counter Shop', gstin: '' },
        items: [{ vyaparKey: 'UNKNOWN-SKU', itemName: 'Mystery Lamp', quantity: 2, rate: 100, amount: 200 }],
        grossAmount: 200,
        roundOffAmount: 0,
        netPayable: 200,
        paidAmount: 0,
      },
    ];

    const res = await ingestVyaparBatch({
      distributorId: 'DEFAULT',
      format: 'json',
      vouchers: batchVouchers,
      actorUserId: actorId,
    });

    // Purchase (20 INWARD) + Sales (10 OUTWARD) committed; Unmapped Sales quarantined
    assert.equal(res.committed, 2);
    assert.equal(res.quarantinedMapping, 1);
    assert.equal(productsStore[0].inventory.stockCount, 15); // 5 + 20 - 10
    assert.equal(poStore.length, 1);
    assert.equal(ordersStore.length, 1);
    assert.equal(ordersStore[0].status, 'Delivered');
    assert.equal(ordersStore[0].roundOffAmount, 0.5);
    assert.equal(ordersStore[0].source, 'VYAPAR');
    assert.equal(collectionsStore.length, 1);
    assert.equal(collectionsStore[0].amountCollected, 400);
    // Retailer started at 1000, invoice 997, paid 400 -> unpaid delta +597 -> 1597
    assert.equal(retailersStore[0].outstandingBalance, 1597);

    // Strictly verify InventoryTransaction.type uses INWARD and OUTWARD
    const txTypes = invTxStore.map((t) => t.type);
    assert.deepEqual(txTypes, ['INWARD', 'OUTWARD']);
    assert.equal(invTxStore[0].quantity, 20);
    assert.equal(invTxStore[1].quantity, -10);

    // Re-uploading the exact same Sales invoice skips as DUPLICATE_SKIPPED
    const dupRes = await ingestVyaparBatch({
      distributorId: 'DEFAULT',
      format: 'json',
      vouchers: [batchVouchers[0]],
      actorUserId: actorId,
    });
    assert.equal(dupRes.duplicateSkipped, 1);
    assert.equal(productsStore[0].inventory.stockCount, 15); // unchanged!

    // Editing INV-1001 in Vyapar (qty 10 -> 12, netPayable 997 -> 1196) flags CONFLICT_MODIFIED
    const editedVoucher = {
      ...batchVouchers[0],
      items: [{ vyaparKey: 'WIP-LED-9W', sku: 'WIP-LED-9W', itemName: 'Wipro 9W LED', quantity: 12, rate: 99.65, amount: 1195.8 }],
      grossAmount: 1195.8,
      roundOffAmount: 0.2,
      netPayable: 1196,
    };
    const conflictRes = await ingestVyaparBatch({
      distributorId: 'DEFAULT',
      format: 'json',
      vouchers: [editedVoucher],
      actorUserId: actorId,
    });
    assert.equal(conflictRes.conflicts, 1);
    assert.equal(productsStore[0].inventory.stockCount, 15); // NOT silently mutated!

    // Explicit Admin/Manager delta re-apply adjusts stock by -2 and retailer balance by +199
    const salesLogId = conflictRes.results[0].logId;
    const resolved = await resolveConflictLog(salesLogId, 'APPLY_DELTA', actorId, '127.0.0.1');
    assert.equal(resolved.status, 'APPLIED');
    assert.equal(productsStore[0].inventory.stockCount, 13);
    assert.equal(retailersStore[0].outstandingBalance, 1796); // 1597 + (1196 - 997)
    assert.equal(ordersStore[0].netPayable, 1196);
    assert.ok(auditStore.some((a) => a.action === 'VYAPAR_CONFLICT_DELTA_APPLIED'));
  });

  it('quarantines counter Sales as QUARANTINED_STOCK when ERP stock is insufficient (zero negative stock)', async () => {
    const oversellVoucher = {
      voucherType: 'SALES',
      invoiceNo: 'INV-OVERSELL-1',
      financialYear: 'FY2026-27',
      party: { vyaparKey: '33AABCU9603R1ZM', vyaparName: 'Sri Lakshmi Electricals', gstin: '33AABCU9603R1ZM' },
      items: [{ vyaparKey: 'WIP-LED-9W', sku: 'WIP-LED-9W', itemName: 'Wipro 9W LED', quantity: 50, rate: 100, amount: 5000 }],
      grossAmount: 5000,
      roundOffAmount: 0,
      netPayable: 5000,
      paidAmount: 0,
    };

    const res = await ingestVyaparBatch({
      distributorId: 'DEFAULT',
      format: 'json',
      vouchers: [oversellVoucher],
      actorUserId: actorId,
    });

    assert.equal(res.quarantinedStock, 1);
    assert.equal(res.committed, 0);
    assert.equal(productsStore[0].inventory.stockCount, 5); // untouched
    assert.equal(ordersStore.length, 0);
  });

  it('produces deterministic SHA-256 syncKeys and payloadHashes', () => {
    const k1 = computeSyncKey('default', 'sales', 'INV-1', 'FY2026-27');
    const k2 = computeSyncKey('DEFAULT', 'SALES', 'inv-1', 'fy2026-27');
    assert.equal(k1, k2);
    assert.equal(k1.length, 64);

    const h1 = computePayloadHash({ voucherType: 'SALES', invoiceNo: 'INV-1', financialYear: 'FY2026-27', netPayable: 100, items: [] });
    const h2 = computePayloadHash({ voucherType: 'SALES', invoiceNo: 'INV-1', financialYear: 'FY2026-27', netPayable: 101, items: [] });
    assert.notEqual(h1, h2);
  });
});

describe('Windows Vyapar Connector Agent (Outbox Watcher, Retry Queue, Inbox Export)', () => {
  it('waits for stability, queues offline failures in queue.json, retries cleanly, and downloads Inbox templates', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vyapar-agent-test-'));
    try {
      const outboxDir = path.join(tmpRoot, 'Vyapar_Outbox');
      const inboxDir = path.join(tmpRoot, 'Vyapar_Inbox');
      const processedDir = path.join(outboxDir, 'Processed');
      const stateDir = path.join(tmpRoot, 'State');
      fs.mkdirSync(outboxDir, { recursive: true });

      const sampleXmlPath = path.join(outboxDir, 'voucher.xml');
      fs.writeFileSync(sampleXmlPath, '<ENVELOPE><VOUCHER VCHTYPE="Sales"></VOUCHER></ENVELOPE>', 'utf8');

      // 1. Stability tracker holds until stabilityMs elapses
      const tracker = new FileStabilityTracker(1000);
      assert.equal(tracker.isStable(sampleXmlPath, 1000), false);
      assert.equal(tracker.isStable(sampleXmlPath, 1500), false);
      assert.equal(tracker.isStable(sampleXmlPath, 2100), true);

      // 2. Simulate offline 503 on first attempt -> queued, then 200 OK on retry -> archived to Processed/
      let attempt = 0;
      const capturedHeaders = [];
      const mockFetch = async (url, opts) => {
        if (url.includes('/inbox-template')) {
          return {
            ok: true,
            status: 200,
            arrayBuffer: async () => Uint8Array.from([0x50, 0x4b, 0x03, 0x04]).buffer,
          };
        }
        attempt += 1;
        capturedHeaders.push(opts.headers);
        if (attempt === 1) {
          return { ok: false, status: 503, json: async () => ({ success: false, message: 'Offline' }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { batchId: 'VYB-TEST', committed: 1, duplicateSkipped: 0 } }),
        };
      };

      const silentLogger = { info: () => {}, error: () => {} };
      const agent = new VyaparConnectorAgent({
        apiBaseUrl: 'http://localhost:3000',
        connectorKey: 'vyk_live_agent_key',
        outboxDir,
        inboxDir,
        processedDir,
        stateDir,
        stabilityMs: 0,
        retryBaseDelayMs: 1000,
        fetchImpl: mockFetch,
        logger: silentLogger,
      });

      const firstRun = await agent.scanOutboxOnce(10_000);
      assert.equal(firstRun[0].status, 'queued');
      assert.equal(agent.retryQueue.size(), 1);
      assert.equal(fs.existsSync(sampleXmlPath), true);
      assert.equal(fs.existsSync(path.join(stateDir, 'queue.json')), true);

      // Retry after backoff window
      const secondRun = await agent.scanOutboxOnce(15_000);
      assert.ok(secondRun.some((r) => r.status === 'synced' || r.status === 'retried_ok'));
      assert.equal(agent.retryQueue.size(), 0);
      assert.equal(fs.existsSync(sampleXmlPath), false);
      assert.equal(fs.readdirSync(processedDir).length, 1);
      assert.equal(capturedHeaders[0]['X-Connector-Key'], 'vyk_live_agent_key');
      assert.equal(capturedHeaders[0]['Idempotency-Key'].length, 64);

      // Download Inbox templates
      const inboxFiles = await agent.syncInboxTemplates(['products'], 'xlsx');
      assert.equal(inboxFiles.length, 1);
      assert.equal(fs.existsSync(path.join(inboxDir, 'ERP_products.xlsx')), true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
