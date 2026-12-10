const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

const app = require('../server');
const { getJwtSecret } = require('../utils/jwtSecret');
const {
  generateQrMatrix,
  generateQrSvg,
  buildUpiPaymentUri,
  generateUpiQrPayload,
} = require('../utils/qrCodeSvg');
const {
  buildInvoiceData,
  formatThermalReceipt,
  formatWhatsAppInvoiceText,
} = require('../utils/invoiceGenerator');
const {
  sanitizeCsvCell,
  buildGstr1Payload,
  formatGstr1Csv,
  buildGstr3bPayload,
  formatGstr3bCsv,
  buildEwayBillPayload,
} = require('../services/gstExportService');
const {
  createQuickPosOrderAtomic,
  WALK_IN_RETAILER_PHONE,
  WALK_IN_RETAILER_GSTIN,
} = require('../services/orderService');

const User = require('../models/User');
const Product = require('../models/Product');
const Retailer = require('../models/Retailer');
const Order = require('../models/Order');
const Collection = require('../models/Collection');
const StockBatch = require('../models/StockBatch');
const RateSheet = require('../models/RateSheet');
const TradeScheme = require('../models/TradeScheme');
const InventoryTransaction = require('../models/InventoryTransaction');
const AuditLog = require('../models/AuditLog');
const ReturnRequest = require('../models/ReturnRequest');
const PurchaseOrder = require('../models/PurchaseOrder');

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
              try { json = JSON.parse(raw); } catch { /* non-json (e.g. csv) */ }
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

describe('Phase D3: Pure-JS ISO/IEC 18004 QR SVG & Dynamic UPI QR', () => {
  it('generates a valid scannable QR matrix and SVG with finder patterns and dark module', () => {
    const uri = buildUpiPaymentUri({
      upiId: 'noormarketing@hdfcbank',
      payeeName: 'Noor Marketing',
      amount: 5900,
      note: 'Invoice NM-2026-ABCDEF',
      refId: 'NM-2026-ABCDEF',
    });
    assert.match(uri, /^upi:\/\/pay\?/);
    assert.match(uri, /pa=noormarketing%40hdfcbank/);
    assert.match(uri, /am=5900\.00/);
    assert.match(uri, /cu=INR/);

    const matrix = generateQrMatrix(uri);
    assert.ok(matrix.version >= 1 && matrix.version <= 10);
    assert.equal(matrix.size, matrix.version * 4 + 17);
    // Verify top-left finder center (3x3 dark) and dark module (4*v + 9, 8)
    assert.equal(matrix.modules[3][3], 1);
    assert.equal(matrix.modules[0][0], 1);
    assert.equal(matrix.modules[4 * matrix.version + 9][8], 1);

    const svg = generateQrSvg(uri, { sizePx: 160 });
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.match(svg, /<path d="M/);
    assert.match(svg, /<\/svg>$/);
  });

  it('hides UPI QR cleanly (returns null) when COMPANY_UPI_ID is unset or amount <= 0', () => {
    assert.equal(generateUpiQrPayload({ upiId: '', amount: 500 }), null);
    assert.equal(generateUpiQrPayload({ upiId: 'shop@upi', amount: 0 }), null);

    const valid = generateUpiQrPayload({ upiId: 'shop@upi', payeeName: 'Noor', amount: 1250.5 });
    assert.ok(valid);
    assert.equal(valid.upiId, 'shop@upi');
    assert.equal(valid.amount, 1250.5);
    assert.match(valid.svg, /^<svg /);
  });
});

describe('Phase D3: GST State-Code Split (CGST+SGST vs IGST) & B2B/B2C Invoices', () => {
  const prevGstin = process.env.COMPANY_GSTIN;
  const prevUpi = process.env.COMPANY_UPI_ID;
  const prevUpiName = process.env.COMPANY_UPI_NAME;

  beforeEach(() => {
    process.env.COMPANY_GSTIN = '27AABCN1234F1Z5'; // Maharashtra (27)
    process.env.COMPANY_UPI_ID = 'noormarketing@icici';
    process.env.COMPANY_UPI_NAME = 'NOOR MARKETING';
  });

  afterEach(() => {
    if (prevGstin === undefined) delete process.env.COMPANY_GSTIN;
    else process.env.COMPANY_GSTIN = prevGstin;
    if (prevUpi === undefined) delete process.env.COMPANY_UPI_ID;
    else process.env.COMPANY_UPI_ID = prevUpi;
    if (prevUpiName === undefined) delete process.env.COMPANY_UPI_NAME;
    else process.env.COMPANY_UPI_NAME = prevUpiName;
  });

  it('computes intra-state CGST+SGST for same-state GSTIN and embeds dynamic UPI QR', () => {
    const invoice = buildInvoiceData({
      _id: '65f0a1b2c3d4e5f6a7b8c9d0',
      createdAt: '2026-06-15T10:00:00.000Z',
      status: 'Delivered',
      invoiceType: 'B2B',
      retailer: {
        shopName: 'Pune Electricals',
        gstNumber: '27BBBBB1111B1Z2',
        phoneNumber: '9820012345',
      },
      items: [{ product: { name: 'LED Panel', sku: 'LED-1', hsnCode: '9405' }, quantity: 2, wholesalePriceAtTime: 590, subTotal: 1180 }],
      totalOrderValue: 1180,
      discountApplied: 0,
      netPayable: 1180,
    });

    assert.equal(invoice.invoiceType, 'B2B');
    assert.equal(invoice.totals.taxType, 'INTRA_STATE');
    assert.equal(invoice.totals.taxableValue, 1000);
    assert.equal(invoice.totals.cgst, 90);
    assert.equal(invoice.totals.sgst, 90);
    assert.equal(invoice.totals.igst, 0);
    assert.ok(invoice.upiQr);
    assert.match(invoice.upiQr.svg, /^<svg /);

    const thermal = formatThermalReceipt(invoice);
    assert.match(thermal, /CGST \(9%\):.*Rs\.90\.00/);
    assert.match(thermal, /SGST \(9%\):.*Rs\.90\.00/);
    assert.match(thermal, /UPI: noormarketing@icici/);
  });

  it('computes inter-state IGST when buyer GSTIN state differs from COMPANY_GSTIN', () => {
    const invoice = buildInvoiceData({
      _id: '65f0a1b2c3d4e5f6a7b8c9d1',
      createdAt: '2026-06-15T10:00:00.000Z',
      status: 'Delivered',
      invoiceType: 'B2B',
      retailer: {
        shopName: 'Ahmedabad Wires',
        gstNumber: '24CCCCC2222C1Z9', // Gujarat (24) vs Maharashtra (27)
        phoneNumber: '9820099999',
      },
      items: [{ product: { name: 'Copper Cable', sku: 'CAB-1', hsnCode: '8544' }, quantity: 10, wholesalePriceAtTime: 590, subTotal: 5900 }],
      totalOrderValue: 5900,
      discountApplied: 0,
      netPayable: 5900,
    });

    assert.equal(invoice.totals.taxType, 'INTER_STATE');
    assert.equal(invoice.totals.taxableValue, 5000);
    assert.equal(invoice.totals.cgst, 0);
    assert.equal(invoice.totals.sgst, 0);
    assert.equal(invoice.totals.igst, 900);

    const thermal = formatThermalReceipt(invoice);
    assert.match(thermal, /IGST \(18%\):.*Rs\.900\.00/);
    assert.doesNotMatch(thermal, /CGST/);

    const wa = formatWhatsAppInvoiceText(invoice);
    assert.match(wa, /IGST \(18%\): ₹900/);
  });

  it('defaults B2C walk-in to intra-state CGST+SGST, supports placeOfSupplyStateCode override, and hides QR when COMPANY_UPI_ID unset', () => {
    delete process.env.COMPANY_UPI_ID;

    const b2cIntra = buildInvoiceData({
      _id: '65f0a1b2c3d4e5f6a7b8c9d2',
      invoiceType: 'B2C',
      walkInCustomer: { name: 'Ramesh', phone: '9876543210' },
      retailer: { shopName: 'WALK-IN CASH CUSTOMER', gstNumber: WALK_IN_RETAILER_GSTIN, tagName: 'WALK-IN' },
      items: [{ product: { name: 'Switch', sku: 'SW-1' }, quantity: 1, wholesalePriceAtTime: 118, subTotal: 118 }],
      totalOrderValue: 118,
      netPayable: 118,
    });
    assert.equal(b2cIntra.invoiceType, 'B2C');
    assert.equal(b2cIntra.invoiceTitle, 'RETAIL INVOICE (B2C)');
    assert.equal(b2cIntra.customer.shopName, 'Ramesh');
    assert.equal(b2cIntra.totals.taxType, 'INTRA_STATE');
    assert.equal(b2cIntra.totals.cgst, 9);
    assert.equal(b2cIntra.totals.sgst, 9);
    assert.equal(b2cIntra.upiQr, null);

    const b2cInter = buildInvoiceData({
      _id: '65f0a1b2c3d4e5f6a7b8c9d3',
      invoiceType: 'B2C',
      placeOfSupplyStateCode: '29', // Karnataka
      retailer: { shopName: 'WALK-IN CASH CUSTOMER', gstNumber: WALK_IN_RETAILER_GSTIN, tagName: 'WALK-IN' },
      items: [{ product: { name: 'Switch', sku: 'SW-1' }, quantity: 1, wholesalePriceAtTime: 118, subTotal: 118 }],
      totalOrderValue: 118,
      netPayable: 118,
    });
    assert.equal(b2cInter.totals.taxType, 'INTER_STATE');
    assert.equal(b2cInter.totals.igst, 18);
  });
});

describe('Phase D3: Pure Statutory GST & E-Way Bill Generators (GSTR-1, GSTR-3B, NIC E-Way)', () => {
  const sampleOrders = [
    {
      _id: '65f0a1b2c3d4e5f6a7b80001',
      createdAt: '2026-06-10T10:00:00.000Z',
      status: 'Delivered',
      invoiceType: 'B2B',
      retailer: { shopName: '=HYPERLINK("bad") Shop', gstNumber: '27BBBBB1111B1Z2', address: { city: 'Pune' } },
      items: [{ product: { name: 'MCB 32A', sku: 'MCB-32', hsnCode: '8536' }, quantity: 100, wholesalePriceAtTime: 590, subTotal: 59000 }],
      totalOrderValue: 59000,
      netPayable: 59000, // >= 50,000 E-Way eligible
    },
    {
      _id: '65f0a1b2c3d4e5f6a7b80002',
      createdAt: '2026-06-12T10:00:00.000Z',
      status: 'Delivered',
      invoiceType: 'B2C',
      placeOfSupplyStateCode: '24', // Inter-state B2C
      retailer: { shopName: 'WALK-IN CASH CUSTOMER', gstNumber: WALK_IN_RETAILER_GSTIN, tagName: 'WALK-IN' },
      items: [{ product: { name: 'LED Bulb', sku: 'BULB-9W', hsnCode: '8539' }, quantity: 10, wholesalePriceAtTime: 118, subTotal: 1180 }],
      totalOrderValue: 1180,
      netPayable: 1180, // < 50,000
    },
    {
      _id: '65f0a1b2c3d4e5f6a7b80003',
      createdAt: '2026-06-13T10:00:00.000Z',
      status: 'Cancelled', // Excluded
      invoiceType: 'B2B',
      retailer: { shopName: 'Cancelled Shop', gstNumber: '27BBBBB1111B1Z2' },
      items: [{ product: { name: 'Wire', sku: 'W-1' }, quantity: 1, wholesalePriceAtTime: 1000, subTotal: 1000 }],
      totalOrderValue: 1000,
      netPayable: 1000,
    },
  ];

  const sampleCreditNotes = [
    {
      rmaNumber: 'RMA-2026-0001',
      creditNoteNumber: 'CN-2026-0001',
      status: 'SETTLED',
      creditNoteAmount: 1180,
      approvedAt: '2026-06-14T10:00:00.000Z',
      retailer: { shopName: 'Pune Shop', gstNumber: '27BBBBB1111B1Z2' },
    },
  ];

  const samplePurchaseOrders = [
    {
      poNumber: 'PO-2026-001',
      status: 'COMPLETED',
      totalAmount: 11800,
      supplier: { name: 'Wipro Lighting', gstNumber: '27DDDDD3333D1Z4' },
    },
  ];

  it('builds GSTR-1 (b2b, b2cs, cdnr, hsn) and escapes CSV formula injection cells', () => {
    const gstr1 = buildGstr1Payload({
      orders: sampleOrders,
      creditNotes: sampleCreditNotes,
      companyGstin: '27AABCN1234F1Z5',
      filingPeriod: '062026',
    });

    assert.equal(gstr1.b2b.length, 1);
    assert.equal(gstr1.b2b[0].inv[0].val, 59000);
    assert.equal(gstr1.b2cs.length, 1);
    assert.equal(gstr1.b2cs[0].sply_ty, 'INTER');
    assert.equal(gstr1.b2cs[0].iamt, 180);
    assert.equal(gstr1.cdnr.length, 1);
    assert.equal(gstr1.cdnr[0].nt[0].nt_num, 'CN-2026-0001');
    assert.equal(gstr1.hsn.data.length, 2);

    const csv = formatGstr1Csv(gstr1);
    assert.match(csv, /'=HYPERLINK/);
    assert.equal(sanitizeCsvCell('=1+1'), "'=1+1");
    assert.equal(sanitizeCsvCell('+SUM(A1)'), "'+SUM(A1)");
  });

  it('builds GSTR-3B reconciling outward tax net of Credit Notes against PurchaseOrder ITC', () => {
    const gstr3b = buildGstr3bPayload({
      orders: sampleOrders,
      creditNotes: sampleCreditNotes,
      purchaseOrders: samplePurchaseOrders,
      companyGstin: '27AABCN1234F1Z5',
      filingPeriod: '062026',
    });

    // Outward CGST=4500 - CN CGST=90 = 4410; ITC CGST = 900 -> Payable CGST = 3510
    assert.equal(gstr3b.sup_details.osup_det.camt, 4410);
    assert.equal(gstr3b.sup_details.osup_det.samt, 4410);
    assert.equal(gstr3b.sup_details.osup_det.iamt, 180);
    assert.equal(gstr3b.inter_sup.unreg_details.length, 1);
    assert.equal(gstr3b.itc_elg.itc_avl[0].camt, 900);
    assert.equal(gstr3b.netTaxPayable.cgst, 3510);
    assert.equal(gstr3b.netTaxPayable.sgst, 3510);
    assert.equal(gstr3b.netTaxPayable.igst, 180);

    const csv = formatGstr3bCsv(gstr3b);
    assert.match(csv, /3\.1\(a\)/);
    assert.match(csv, /4\(A\)\(5\)/);
    assert.match(csv, /3510/);
  });

  it('filters E-Way Bill NIC JSON to >= 50,000 by default and supports includeBelowThreshold + transport overrides', () => {
    const defaultExport = buildEwayBillPayload({
      orders: sampleOrders,
      transportOverrides: {
        transporterName: 'VRL Logistics',
        transporterId: '27AAACT1234A1Z5',
        vehicleNumber: 'MH12AB1234',
        distanceKm: 145,
      },
    });
    assert.equal(defaultExport.version, '1.0.042024');
    assert.equal(defaultExport.totalEligibleCount, 1);
    assert.equal(defaultExport.billLists[0].totInvValue, 59000);
    assert.equal(defaultExport.billLists[0].transporterName, 'VRL Logistics');
    assert.equal(defaultExport.billLists[0].vehicleNo, 'MH12AB1234');
    assert.equal(defaultExport.billLists[0].transDistance, 145);

    const allExport = buildEwayBillPayload({
      orders: sampleOrders,
      includeBelowThreshold: true,
    });
    assert.equal(allExport.totalEligibleCount, 2);
  });
});

describe('Phase D3: Atomic Quick POS Service (B2C Walk-In, B2B IDOR & FEFO Deduction)', () => {
  const originals = {};
  const actorId = new mongoose.Types.ObjectId();
  const otherSalesmanId = new mongoose.Types.ObjectId();
  const prodId = new mongoose.Types.ObjectId();
  const batchId = new mongoose.Types.ObjectId();
  const whId = new mongoose.Types.ObjectId();
  const walkInId = new mongoose.Types.ObjectId();
  const b2bRetailerId = new mongoose.Types.ObjectId();

  beforeEach(() => {
    originals.startSession = mongoose.startSession;
    originals.RetailerFindOne = Retailer.findOne;
    originals.RetailerFindById = Retailer.findById;
    originals.RetailerCreate = Retailer.create;
    originals.RetailerFindByIdAndUpdate = Retailer.findByIdAndUpdate;
    originals.ProductFind = Product.find;
    originals.ProductFindOneAndUpdate = Product.findOneAndUpdate;
    originals.StockBatchFind = StockBatch.find;
    originals.StockBatchFindOneAndUpdate = StockBatch.findOneAndUpdate;
    originals.StockBatchFindByIdAndUpdate = StockBatch.findByIdAndUpdate;
    originals.RateSheetFind = RateSheet.find;
    originals.TradeSchemeFind = TradeScheme.find;
    originals.OrderCreate = Order.create;
    originals.CollectionCreate = Collection.create;
    originals.InventoryTxInsertMany = InventoryTransaction.insertMany;
    originals.AuditLogCreate = AuditLog.create;

    mongoose.startSession = async () => {
      throw new Error('Transaction numbers are only allowed on a replica set member');
    };
    RateSheet.find = () => makeChainable([]);
    TradeScheme.find = () => makeChainable([]);
    InventoryTransaction.insertMany = async (docs) => docs;
    AuditLog.create = async (docs) => docs;
  });

  afterEach(() => {
    mongoose.startSession = originals.startSession;
    Retailer.findOne = originals.RetailerFindOne;
    Retailer.findById = originals.RetailerFindById;
    Retailer.create = originals.RetailerCreate;
    Retailer.findByIdAndUpdate = originals.RetailerFindByIdAndUpdate;
    Product.find = originals.ProductFind;
    Product.findOneAndUpdate = originals.ProductFindOneAndUpdate;
    StockBatch.find = originals.StockBatchFind;
    StockBatch.findOneAndUpdate = originals.StockBatchFindOneAndUpdate;
    StockBatch.findByIdAndUpdate = originals.StockBatchFindByIdAndUpdate;
    RateSheet.find = originals.RateSheetFind;
    TradeScheme.find = originals.TradeSchemeFind;
    Order.create = originals.OrderCreate;
    Collection.create = originals.CollectionCreate;
    InventoryTransaction.insertMany = originals.InventoryTxInsertMany;
    AuditLog.create = originals.AuditLogCreate;
  });

  it('rejects Credit payment mode on B2C Walk-In POS with HTTP 400', async () => {
    await assert.rejects(
      () =>
        createQuickPosOrderAtomic({
          invoiceType: 'B2C',
          paymentMode: 'Credit',
          items: [{ product: prodId.toString(), quantity: 1 }],
          actorId,
          actorRole: 'Manager',
        }),
      (err) => err.statusCode === 400 && /Cash, UPI, or Card/i.test(err.message)
    );
  });

  it('auto-seeds WALK-IN retailer, deducts stock + FEFO batch, posts immediate Collection (net-zero balance), and returns instant invoice', async () => {
    let createdWalkIn = null;
    let createdCollection = null;
    let retailerUpdatePayload = null;
    let batchDeducted = 0;

    Retailer.findOne = () => makeChainable(null);
    Retailer.create = async ([doc]) => {
      createdWalkIn = { _id: walkInId, ...doc, toObject() { return this; } };
      return [createdWalkIn];
    };
    Retailer.findByIdAndUpdate = async (_id, update) => {
      retailerUpdatePayload = update;
      return createdWalkIn;
    };

    const mockProduct = {
      _id: prodId,
      name: 'Wipro 18W LED',
      sku: 'WIP-18W',
      barcode: '8901234567890',
      hsnCode: '9405',
      basePrice: 590,
      mrp: 650,
      trackingMode: 'BATCH',
      valuationMethod: 'FIFO',
      inventory: { stockCount: 25, physicalPath: 'Zone A' },
    };
    Product.find = () => makeChainable([mockProduct]);
    Product.findOneAndUpdate = async () => ({ ...mockProduct, inventory: { stockCount: 23 } });

    StockBatch.find = () =>
      makeChainable([
        {
          _id: batchId,
          product: prodId,
          warehouse: whId,
          batchNumber: 'BATCH-JUN',
          expiryDate: new Date('2027-01-01T00:00:00Z'),
          unitCost: 420,
          qtyAvailable: 10,
          status: 'ACTIVE',
        },
      ]);
    StockBatch.findOneAndUpdate = async (_filter, update) => {
      batchDeducted += Math.abs(update.$inc.qtyAvailable);
      return { _id: batchId, qtyAvailable: 8, status: 'ACTIVE' };
    };
    StockBatch.findByIdAndUpdate = async () => ({});

    Order.create = async ([doc]) => {
      const saved = { _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...doc, toObject() { return this; } };
      return [saved];
    };
    Collection.create = async ([doc]) => {
      createdCollection = { _id: new mongoose.Types.ObjectId(), ...doc };
      return [createdCollection];
    };

    const result = await createQuickPosOrderAtomic({
      invoiceType: 'B2C',
      walkInCustomer: { name: 'Karan', phone: '9988776655' },
      paymentMode: 'Card',
      items: [{ barcode: '8901234567890', quantity: 2 }],
      actorId,
      actorRole: 'Manager',
    });

    assert.ok(createdWalkIn);
    assert.equal(createdWalkIn.phoneNumber, WALK_IN_RETAILER_PHONE);
    assert.equal(createdWalkIn.creditLimit, 0);
    assert.equal(batchDeducted, 2);
    assert.equal(result.order.status, 'Delivered');
    assert.equal(result.order.invoiceType, 'B2C');
    assert.equal(result.order.posPaymentMode, 'Card');
    assert.ok(createdCollection);
    assert.equal(createdCollection.paymentMode, 'Card');
    assert.equal(createdCollection.amountCollected, 1180);
    // Net-zero retailer outstandingBalance change on paid POS bill
    assert.equal(retailerUpdatePayload.$inc, undefined);
    assert.equal(result.invoice.invoiceType, 'B2C');
    assert.equal(result.invoice.customer.shopName, 'Karan');
    assert.equal(result.invoice.totals.grandTotal, 1180);
  });

  it('enforces Salesman IDOR ownership guard on B2B Counter POS', async () => {
    Retailer.findById = () =>
      makeChainable({
        _id: b2bRetailerId,
        shopName: 'Other Salesman Shop',
        assignedSalesman: otherSalesmanId,
      });

    await assert.rejects(
      () =>
        createQuickPosOrderAtomic({
          invoiceType: 'B2B',
          retailerId: b2bRetailerId.toString(),
          paymentMode: 'Cash',
          items: [{ product: prodId.toString(), quantity: 1 }],
          actorId,
          actorRole: 'Salesman',
        }),
      (err) => err.statusCode === 403 && /assigned accounts/i.test(err.message)
    );
  });
});

describe('Phase D3: HTTP RBAC & Export Formats (/api/gst/* & /api/orders/quick-pos)', () => {
  const originals = {};
  let origReadyState;

  beforeEach(() => {
    origReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
    Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
    originals.UserFindById = User.findById;
    originals.OrderFind = Order.find;
    originals.ReturnFind = ReturnRequest.find;
    originals.PoFind = PurchaseOrder.find;

    User.findById = (id) =>
      makeChainable({
        _id: id,
        username: 'tester',
        isActive: true,
        role: id === 'salesman-id' ? 'Salesman' : id === 'warehouse-id' ? 'Warehouse' : 'Admin',
      });

    Order.find = () => makeChainable([]);
    ReturnRequest.find = () => makeChainable([]);
    PurchaseOrder.find = () => makeChainable([]);
  });

  afterEach(() => {
    if (origReadyState) Object.defineProperty(mongoose.connection, 'readyState', origReadyState);
    else delete mongoose.connection.readyState;
    User.findById = originals.UserFindById;
    Order.find = originals.OrderFind;
    ReturnRequest.find = originals.ReturnFind;
    PurchaseOrder.find = originals.PoFind;
  });

  it('blocks Salesman and Warehouse from /api/gst/* with HTTP 403', async () => {
    const salesAuth = makeAuthHeader('Salesman', 'salesman-id');
    const whAuth = makeAuthHeader('Warehouse', 'warehouse-id');

    const r1 = await requestApp('GET', '/api/gst/gstr1?month=2026-06', { headers: { Authorization: salesAuth.Authorization } });
    const r2 = await requestApp('GET', '/api/gst/gstr3b?month=2026-06', { headers: { Authorization: whAuth.Authorization } });
    const r3 = await requestApp('GET', '/api/gst/eway-bill?month=2026-06', { headers: { Authorization: salesAuth.Authorization } });

    assert.equal(r1.status, 403);
    assert.equal(r2.status, 403);
    assert.equal(r3.status, 403);
  });

  it('serves JSON and CSV exports for Admin on /api/gst/gstr1, /api/gst/gstr3b, and /api/gst/eway-bill', async () => {
    const adminAuth = makeAuthHeader('Admin', 'admin-id');

    const g1Json = await requestApp('GET', '/api/gst/gstr1?month=2026-06', {
      headers: { Authorization: adminAuth.Authorization },
    });
    assert.equal(g1Json.status, 200);
    assert.equal(g1Json.json.success, true);
    assert.equal(g1Json.json.data.fp, '062026');

    const g1Csv = await requestApp('GET', '/api/gst/gstr1?month=2026-06&format=csv', {
      headers: { Authorization: adminAuth.Authorization },
    });
    assert.equal(g1Csv.status, 200);
    assert.match(g1Csv.headers['content-type'], /text\/csv/);
    assert.match(g1Csv.raw, /^Section,GSTIN\/UIN/);

    const g3bCsv = await requestApp('GET', '/api/gst/gstr3b?month=2026-06&format=csv', {
      headers: { Authorization: adminAuth.Authorization },
    });
    assert.equal(g3bCsv.status, 200);
    assert.match(g3bCsv.raw, /3\.1\(a\)/);

    const eway = await requestApp('GET', '/api/gst/eway-bill?month=2026-06&includeBelowThreshold=true', {
      headers: { Authorization: adminAuth.Authorization },
    });
    assert.equal(eway.status, 200);
    assert.equal(eway.json.data.version, '1.0.042024');
    assert.equal(eway.json.data.includeBelowThreshold, true);
  });

  it('requires authentication and denies Warehouse role on POST /api/orders/quick-pos', async () => {
    const unauth = await requestApp('POST', '/api/orders/quick-pos', { body: { items: [] } });
    assert.equal(unauth.status, 401);

    const whAuth = makeAuthHeader('Warehouse', 'warehouse-id');
    const whRes = await requestApp('POST', '/api/orders/quick-pos', {
      headers: { Authorization: whAuth.Authorization },
      body: { items: [{ product: new mongoose.Types.ObjectId().toString(), quantity: 1 }] },
    });
    assert.equal(whRes.status, 403);
  });
});
