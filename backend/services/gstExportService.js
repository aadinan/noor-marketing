/**
 * Statutory GST & E-Way Bill Export Service (GSTR-1, GSTR-3B, NIC E-Way Bill JSON/CSV).
 * Pure, deterministic generators with zero external npm dependencies and CSV formula-injection safety.
 */

const Order = require('../models/Order');
const ReturnRequest = require('../models/ReturnRequest');
const PurchaseOrder = require('../models/PurchaseOrder');
const {
  DEFAULT_GST_RATE,
  getCompanyProfile,
  isValidGstin,
  extractStateCodeFromGstin,
  resolveGstSupplyType,
  buildInvoiceData,
} = require('../utils/invoiceGenerator');

const DEFAULT_EWAY_THRESHOLD = 50000;

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/**
 * Escapes CSV cells safely against RFC 4180 delimiters and spreadsheet formula injection (=, +, -, @, \t, \r).
 */
function sanitizeCsvCell(value) {
  let str = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function toCsv(headers, rows) {
  const lines = [headers.map(sanitizeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(sanitizeCsvCell).join(','));
  }
  return lines.join('\n');
}

function formatGstnDate(dateInput) {
  const d = new Date(dateInput || Date.now());
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

function formatNicDate(dateInput) {
  const d = new Date(dateInput || Date.now());
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

/**
 * Resolves a date window from either `month` (YYYY-MM) or explicit `from` / `to` ISO dates.
 */
function resolveDateRange({ month, from, to } = {}) {
  const now = new Date();

  if (month && /^\d{4}-\d{2}$/.test(String(month).trim())) {
    const [yrStr, moStr] = String(month).trim().split('-');
    const yr = Number(yrStr);
    const mo = Number(moStr);
    if (mo >= 1 && mo <= 12) {
      const startDate = new Date(Date.UTC(yr, mo - 1, 1, 0, 0, 0, 0));
      const endDate = new Date(Date.UTC(yr, mo, 0, 23, 59, 59, 999));
      const filingPeriod = `${String(mo).padStart(2, '0')}${yr}`;
      return { startDate, endDate, filingPeriod, label: `${yrStr}-${moStr}` };
    }
  }

  let startDate = from ? new Date(from) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
  let endDate = to ? new Date(to) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999));

  if (Number.isNaN(startDate.getTime())) {
    startDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
  }
  if (Number.isNaN(endDate.getTime())) {
    endDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999));
  }
  if (to && /^\d{4}-\d{2}-\d{2}$/.test(String(to).trim())) {
    endDate.setUTCHours(23, 59, 59, 999);
  }
  if (startDate > endDate) {
    const tmp = startDate;
    startDate = endDate;
    endDate = tmp;
  }

  const mm = String(startDate.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = startDate.getUTCFullYear();
  return {
    startDate,
    endDate,
    filingPeriod: `${mm}${yyyy}`,
    label: `${startDate.toISOString().slice(0, 10)}_to_${endDate.toISOString().slice(0, 10)}`,
  };
}

/**
 * Pure deterministic GSTR-1 builder covering B2B, B2CS, CDNR (Credit Notes), and HSN summaries.
 */
function buildGstr1Payload({ orders = [], creditNotes = [], companyGstin, filingPeriod = '' }) {
  const company = getCompanyProfile();
  const sellerGstin = String(companyGstin || company.gstin || '').trim().toUpperCase();
  const companyStateCode = extractStateCodeFromGstin(sellerGstin) || '27';

  const b2bByCtin = new Map();
  const b2csByKey = new Map();
  const cdnrByCtin = new Map();
  const hsnByKey = new Map();

  let totalB2bInvoices = 0;
  let totalB2cInvoices = 0;
  let totalTaxableValue = 0;
  let totalIgst = 0;
  let totalCgst = 0;
  let totalSgst = 0;
  let totalInvoiceValue = 0;

  for (const order of orders) {
    if (!order || order.status === 'Cancelled') continue;

    const inv = buildInvoiceData(order);
    const buyerGstin = isValidGstin(inv.customer.gstNumber) ? inv.customer.gstNumber : '';
    const pos = inv.supply.buyerStateCode || companyStateCode;
    const isInterState = inv.supply.isInterState;
    const gstRate = inv.totals.gstRate;

    totalTaxableValue = round2(totalTaxableValue + inv.totals.taxableValue);
    totalIgst = round2(totalIgst + inv.totals.igst);
    totalCgst = round2(totalCgst + inv.totals.cgst);
    totalSgst = round2(totalSgst + inv.totals.sgst);
    totalInvoiceValue = round2(totalInvoiceValue + inv.totals.grandTotal);

    if (inv.invoiceType === 'B2B' && buyerGstin) {
      totalB2bInvoices += 1;
      if (!b2bByCtin.has(buyerGstin)) {
        b2bByCtin.set(buyerGstin, {
          ctin: buyerGstin,
          shopName: inv.customer.shopName,
          inv: [],
        });
      }
      b2bByCtin.get(buyerGstin).inv.push({
        inum: inv.invoiceNumber,
        idt: formatGstnDate(inv.issuedAt),
        val: inv.totals.grandTotal,
        pos,
        rchrg: 'N',
        inv_typ: 'R',
        itms: [
          {
            num: 1,
            itm_det: {
              rt: gstRate,
              txval: inv.totals.taxableValue,
              iamt: inv.totals.igst,
              camt: inv.totals.cgst,
              samt: inv.totals.sgst,
              csamt: 0,
            },
          },
        ],
      });
    } else {
      totalB2cInvoices += 1;
      const b2csKey = `${pos}|${gstRate}|${isInterState ? 'INTER' : 'INTRA'}`;
      if (!b2csByKey.has(b2csKey)) {
        b2csByKey.set(b2csKey, {
          sply_ty: isInterState ? 'INTER' : 'INTRA',
          pos,
          typ: 'OE',
          rt: gstRate,
          txval: 0,
          iamt: 0,
          camt: 0,
          samt: 0,
          csamt: 0,
          invoiceCount: 0,
        });
      }
      const bucket = b2csByKey.get(b2csKey);
      bucket.txval = round2(bucket.txval + inv.totals.taxableValue);
      bucket.iamt = round2(bucket.iamt + inv.totals.igst);
      bucket.camt = round2(bucket.camt + inv.totals.cgst);
      bucket.samt = round2(bucket.samt + inv.totals.sgst);
      bucket.invoiceCount += 1;
    }

    // HSN Summary across all billed items
    for (const item of inv.items) {
      const hsnCode = String(item.hsn || '8544').trim().toUpperCase();
      const hsnKey = `${hsnCode}|${item.gstRate}`;
      if (!hsnByKey.has(hsnKey)) {
        hsnByKey.set(hsnKey, {
          hsn_sc: hsnCode,
          desc: item.name || 'Electrical Goods',
          uqc: 'NOS',
          rt: item.gstRate,
          qty: 0,
          val: 0,
          txval: 0,
          iamt: 0,
          camt: 0,
          samt: 0,
          csamt: 0,
        });
      }
      const h = hsnByKey.get(hsnKey);
      h.qty += Number(item.quantity) || 0;
      h.val = round2(h.val + item.lineTotal);
      h.txval = round2(h.txval + item.taxableValue);
      h.iamt = round2(h.iamt + item.igst);
      h.camt = round2(h.camt + item.cgst);
      h.samt = round2(h.samt + item.sgst);
    }
  }

  // CDNR: Approved/Settled ReturnRequest Credit Notes
  let totalCreditNotes = 0;
  let totalCreditNoteValue = 0;
  for (const rma of creditNotes) {
    if (!rma || !['APPROVED', 'SETTLED'].includes(rma.status)) continue;
    const cnVal = round2(rma.creditNoteAmount || 0);
    if (cnVal <= 0) continue;

    const retailerObj = rma.retailer && typeof rma.retailer === 'object' ? rma.retailer : {};
    const buyerGstin = isValidGstin(retailerObj.gstNumber)
      ? String(retailerObj.gstNumber).trim().toUpperCase()
      : '';

    const supply = resolveGstSupplyType({
      companyGstin: sellerGstin,
      buyerGstin,
      invoiceType: buyerGstin ? 'B2B' : 'B2C',
    });

    const taxable = round2(cnVal / (1 + DEFAULT_GST_RATE / 100));
    const totalTax = round2(cnVal - taxable);
    const igst = supply.isInterState ? totalTax : 0;
    const cgst = supply.isInterState ? 0 : round2(totalTax / 2);
    const samt = supply.isInterState ? 0 : round2(totalTax - cgst);

    totalCreditNotes += 1;
    totalCreditNoteValue = round2(totalCreditNoteValue + cnVal);

    if (buyerGstin) {
      if (!cdnrByCtin.has(buyerGstin)) {
        cdnrByCtin.set(buyerGstin, {
          ctin: buyerGstin,
          shopName: retailerObj.shopName || '',
          nt: [],
        });
      }
      cdnrByCtin.get(buyerGstin).nt.push({
        ntty: 'C',
        nt_num: rma.creditNoteNumber || rma.rmaNumber,
        nt_dt: formatGstnDate(rma.approvedAt || rma.updatedAt || rma.createdAt),
        pos: supply.buyerStateCode,
        rchrg: 'N',
        inv_typ: 'R',
        val: cnVal,
        itms: [
          {
            num: 1,
            itm_det: {
              rt: DEFAULT_GST_RATE,
              txval: taxable,
              iamt: igst,
              camt: cgst,
              samt,
              csamt: 0,
            },
          },
        ],
      });
    }
  }

  const hsnData = Array.from(hsnByKey.values()).map((entry, idx) => ({
    num: idx + 1,
    ...entry,
  }));

  return {
    gstin: sellerGstin,
    fp: filingPeriod,
    b2b: Array.from(b2bByCtin.values()),
    b2cs: Array.from(b2csByKey.values()),
    cdnr: Array.from(cdnrByCtin.values()),
    hsn: { data: hsnData },
    summary: {
      totalB2bInvoices,
      totalB2cInvoices,
      totalCreditNotes,
      totalCreditNoteValue,
      totalTaxableValue,
      totalIgst,
      totalCgst,
      totalSgst,
      totalTax: round2(totalIgst + totalCgst + totalSgst),
      totalInvoiceValue,
    },
  };
}

function formatGstr1Csv(payload) {
  const headers = [
    'Section',
    'GSTIN/UIN',
    'Party Name',
    'Doc No',
    'Doc Date',
    'Place Of Supply',
    'Supply Type',
    'HSN',
    'Qty',
    'Rate %',
    'Taxable Value',
    'IGST',
    'CGST',
    'SGST',
    'Total Value',
  ];
  const rows = [];

  for (const party of payload.b2b || []) {
    for (const inv of party.inv || []) {
      const det = inv.itms?.[0]?.itm_det || {};
      rows.push([
        'B2B',
        party.ctin,
        party.shopName || '',
        inv.inum,
        inv.idt,
        inv.pos,
        det.iamt > 0 ? 'INTER' : 'INTRA',
        '',
        '',
        det.rt ?? DEFAULT_GST_RATE,
        det.txval ?? 0,
        det.iamt ?? 0,
        det.camt ?? 0,
        det.samt ?? 0,
        inv.val ?? 0,
      ]);
    }
  }

  for (const b2c of payload.b2cs || []) {
    rows.push([
      'B2CS',
      'URP',
      `Unregistered (${b2c.invoiceCount || 0} inv)`,
      '',
      '',
      b2c.pos,
      b2c.sply_ty,
      '',
      '',
      b2c.rt,
      b2c.txval,
      b2c.iamt,
      b2c.camt,
      b2c.samt,
      round2(b2c.txval + b2c.iamt + b2c.camt + b2c.samt),
    ]);
  }

  for (const party of payload.cdnr || []) {
    for (const nt of party.nt || []) {
      const det = nt.itms?.[0]?.itm_det || {};
      rows.push([
        'CDNR',
        party.ctin,
        party.shopName || '',
        nt.nt_num,
        nt.nt_dt,
        nt.pos,
        det.iamt > 0 ? 'INTER' : 'INTRA',
        '',
        '',
        det.rt ?? DEFAULT_GST_RATE,
        det.txval ?? 0,
        det.iamt ?? 0,
        det.camt ?? 0,
        det.samt ?? 0,
        nt.val ?? 0,
      ]);
    }
  }

  for (const h of payload.hsn?.data || []) {
    rows.push([
      'HSN',
      '',
      h.desc,
      '',
      '',
      '',
      '',
      h.hsn_sc,
      h.qty,
      h.rt,
      h.txval,
      h.iamt,
      h.camt,
      h.samt,
      h.val,
    ]);
  }

  return toCsv(headers, rows);
}

/**
 * Pure deterministic GSTR-3B monthly summary builder (3.1 outward, 3.2 inter-state URP, 4 eligible ITC, net payable).
 */
function buildGstr3bPayload({
  orders = [],
  creditNotes = [],
  purchaseOrders = [],
  companyGstin,
  filingPeriod = '',
}) {
  const company = getCompanyProfile();
  const sellerGstin = String(companyGstin || company.gstin || '').trim().toUpperCase();
  const companyStateCode = extractStateCodeFromGstin(sellerGstin) || '27';

  let outTxval = 0;
  let outIgst = 0;
  let outCgst = 0;
  let outSgst = 0;

  const interUnregByPos = new Map();

  for (const order of orders) {
    if (!order || order.status === 'Cancelled') continue;
    const inv = buildInvoiceData(order);
    outTxval = round2(outTxval + inv.totals.taxableValue);
    outIgst = round2(outIgst + inv.totals.igst);
    outCgst = round2(outCgst + inv.totals.cgst);
    outSgst = round2(outSgst + inv.totals.sgst);

    const isUnregistered = !isValidGstin(inv.customer.gstNumber);
    if (isUnregistered && inv.supply.isInterState) {
      const pos = inv.supply.buyerStateCode;
      if (!interUnregByPos.has(pos)) {
        interUnregByPos.set(pos, { pos, txval: 0, iamt: 0 });
      }
      const bucket = interUnregByPos.get(pos);
      bucket.txval = round2(bucket.txval + inv.totals.taxableValue);
      bucket.iamt = round2(bucket.iamt + inv.totals.igst);
    }
  }

  // Deduct approved/settled Credit Notes from outward liability
  let cnTxval = 0;
  let cnIgst = 0;
  let cnCgst = 0;
  let cnSgst = 0;
  for (const rma of creditNotes) {
    if (!rma || !['APPROVED', 'SETTLED'].includes(rma.status)) continue;
    const cnVal = round2(rma.creditNoteAmount || 0);
    if (cnVal <= 0) continue;
    const retailerObj = rma.retailer && typeof rma.retailer === 'object' ? rma.retailer : {};
    const supply = resolveGstSupplyType({
      companyGstin: sellerGstin,
      buyerGstin: retailerObj.gstNumber,
      invoiceType: isValidGstin(retailerObj.gstNumber) ? 'B2B' : 'B2C',
    });
    const tx = round2(cnVal / (1 + DEFAULT_GST_RATE / 100));
    const tax = round2(cnVal - tx);
    cnTxval = round2(cnTxval + tx);
    if (supply.isInterState) {
      cnIgst = round2(cnIgst + tax);
    } else {
      const c = round2(tax / 2);
      cnCgst = round2(cnCgst + c);
      cnSgst = round2(cnSgst + round2(tax - c));
    }
  }

  const netOutTxval = round2(Math.max(0, outTxval - cnTxval));
  const netOutIgst = round2(Math.max(0, outIgst - cnIgst));
  const netOutCgst = round2(Math.max(0, outCgst - cnCgst));
  const netOutSgst = round2(Math.max(0, outSgst - cnSgst));

  // Table 4: Eligible ITC from inward Purchase Orders (PARTIALLY_RECEIVED / COMPLETED)
  let itcPurchaseValue = 0;
  let itcIgst = 0;
  let itcCgst = 0;
  let itcSgst = 0;
  let purchaseCount = 0;

  for (const po of purchaseOrders) {
    if (!po || !['PARTIALLY_RECEIVED', 'COMPLETED'].includes(po.status)) continue;
    const amount = round2(po.totalAmount || 0);
    if (amount <= 0) continue;

    purchaseCount += 1;
    const supplierObj = po.supplier && typeof po.supplier === 'object' ? po.supplier : {};
    const supplierGstin = supplierObj.gstNumber || supplierObj.gstin || '';
    const supplierState = isValidGstin(supplierGstin) ? extractStateCodeFromGstin(supplierGstin) : companyStateCode;
    const isInterPurchase = Boolean(supplierState && supplierState !== companyStateCode);

    const tx = round2(amount / (1 + DEFAULT_GST_RATE / 100));
    const tax = round2(amount - tx);
    itcPurchaseValue = round2(itcPurchaseValue + tx);
    if (isInterPurchase) {
      itcIgst = round2(itcIgst + tax);
    } else {
      const c = round2(tax / 2);
      itcCgst = round2(itcCgst + c);
      itcSgst = round2(itcSgst + round2(tax - c));
    }
  }

  const payableIgst = round2(Math.max(0, netOutIgst - itcIgst));
  const payableCgst = round2(Math.max(0, netOutCgst - itcCgst));
  const payableSgst = round2(Math.max(0, netOutSgst - itcSgst));
  const carryForwardIgst = round2(Math.max(0, itcIgst - netOutIgst));
  const carryForwardCgst = round2(Math.max(0, itcCgst - netOutCgst));
  const carryForwardSgst = round2(Math.max(0, itcSgst - netOutSgst));

  return {
    gstin: sellerGstin,
    ret_period: filingPeriod,
    sup_details: {
      osup_det: {
        txval: netOutTxval,
        iamt: netOutIgst,
        camt: netOutCgst,
        samt: netOutSgst,
        csamt: 0,
      },
      creditNotesAdjusted: {
        txval: cnTxval,
        iamt: cnIgst,
        camt: cnCgst,
        samt: cnSgst,
      },
    },
    inter_sup: {
      unreg_details: Array.from(interUnregByPos.values()),
    },
    itc_elg: {
      purchaseCount,
      taxablePurchaseValue: itcPurchaseValue,
      itc_avl: [
        {
          ty: 'OTH',
          iamt: itcIgst,
          camt: itcCgst,
          samt: itcSgst,
          csamt: 0,
        },
      ],
    },
    netTaxPayable: {
      igst: payableIgst,
      cgst: payableCgst,
      sgst: payableSgst,
      total: round2(payableIgst + payableCgst + payableSgst),
    },
    itcCarryForward: {
      igst: carryForwardIgst,
      cgst: carryForwardCgst,
      sgst: carryForwardSgst,
      total: round2(carryForwardIgst + carryForwardCgst + carryForwardSgst),
    },
  };
}

function formatGstr3bCsv(payload) {
  const out = payload.sup_details?.osup_det || {};
  const itc = payload.itc_elg?.itc_avl?.[0] || {};
  const net = payload.netTaxPayable || {};
  const cf = payload.itcCarryForward || {};

  const headers = ['Table', 'Description', 'Taxable Value', 'IGST', 'CGST', 'SGST', 'Cess', 'Total Tax'];
  const rows = [
    [
      '3.1(a)',
      'Outward taxable supplies (net of Credit Notes)',
      out.txval ?? 0,
      out.iamt ?? 0,
      out.camt ?? 0,
      out.samt ?? 0,
      0,
      round2((out.iamt || 0) + (out.camt || 0) + (out.samt || 0)),
    ],
    [
      '4(A)(5)',
      'Eligible ITC (All other ITC from Inward Purchases)',
      payload.itc_elg?.taxablePurchaseValue ?? 0,
      itc.iamt ?? 0,
      itc.camt ?? 0,
      itc.samt ?? 0,
      0,
      round2((itc.iamt || 0) + (itc.camt || 0) + (itc.samt || 0)),
    ],
    [
      '6.1',
      'Net Tax Payable (Cash Ledger)',
      '',
      net.igst ?? 0,
      net.cgst ?? 0,
      net.sgst ?? 0,
      0,
      net.total ?? 0,
    ],
    [
      'ITC-CF',
      'Excess ITC Carry Forward',
      '',
      cf.igst ?? 0,
      cf.cgst ?? 0,
      cf.sgst ?? 0,
      0,
      cf.total ?? 0,
    ],
  ];

  return toCsv(headers, rows);
}

/**
 * Pure deterministic NIC-compatible E-Way Bill JSON builder.
 * Defaults to invoices >= ₹50,000, with optional includeBelowThreshold override and transport metadata.
 */
function buildEwayBillPayload({
  orders = [],
  threshold = DEFAULT_EWAY_THRESHOLD,
  includeBelowThreshold = false,
  transportOverrides = {},
}) {
  const company = getCompanyProfile();
  const fromStateCode = Number(extractStateCodeFromGstin(company.gstin) || 27);
  const billLists = [];

  for (const order of orders) {
    if (!order || order.status === 'Cancelled') continue;
    const inv = buildInvoiceData(order);
    const meetsThreshold = inv.totals.grandTotal >= threshold;
    if (!includeBelowThreshold && !meetsThreshold) continue;

    const toGstin = isValidGstin(inv.customer.gstNumber) ? inv.customer.gstNumber : 'URP';
    const toStateCode = Number(inv.supply.buyerStateCode || fromStateCode);
    const meta = order.ewayBillMeta || {};
    const transporterName = String(transportOverrides.transporterName || meta.transporterName || '').trim();
    const transporterId = String(transportOverrides.transporterId || meta.transporterId || '').trim().toUpperCase();
    const vehicleNo = String(transportOverrides.vehicleNumber || meta.vehicleNumber || '').trim().toUpperCase();
    const transDistance = Number(
      transportOverrides.distanceKm !== undefined && transportOverrides.distanceKm !== ''
        ? transportOverrides.distanceKm
        : (meta.distanceKm || 0)
    );

    billLists.push({
      userGstin: company.gstin,
      supplyType: 'O',
      subSupplyType: 1,
      docType: 'INV',
      docNo: inv.invoiceNumber,
      docDate: formatNicDate(inv.issuedAt),
      orderId: inv.orderId,
      fromGstin: company.gstin,
      fromTrdName: company.name,
      fromAddr1: company.address,
      fromStateCode,
      actFromStateCode: fromStateCode,
      toGstin,
      toTrdName: inv.customer.shopName,
      toAddr1: inv.customer.address || 'Local Delivery',
      toStateCode,
      actToStateCode: toStateCode,
      transactionType: 1,
      totalValue: inv.totals.taxableValue,
      cgstValue: inv.totals.cgst,
      sgstValue: inv.totals.sgst,
      igstValue: inv.totals.igst,
      cessValue: 0,
      totInvValue: inv.totals.grandTotal,
      meetsThreshold,
      transMode: 1,
      transDistance: Number.isFinite(transDistance) && transDistance >= 0 ? Math.round(transDistance) : 0,
      transporterName,
      transporterId,
      vehicleNo,
      vehicleType: 'R',
      itemList: inv.items.map((item, idx) => ({
        itemNo: idx + 1,
        productName: item.name,
        productDesc: item.sku || item.name,
        hsnCode: Number(String(item.hsn || '8544').replace(/\D/g, '')) || 8544,
        quantity: item.quantity,
        qtyUnit: 'NOS',
        taxableAmount: item.taxableValue,
        sgstRate: inv.supply.isInterState ? 0 : round2(item.gstRate / 2),
        cgstRate: inv.supply.isInterState ? 0 : round2(item.gstRate / 2),
        igstRate: inv.supply.isInterState ? item.gstRate : 0,
        cessRate: 0,
      })),
    });
  }

  return {
    version: '1.0.042024',
    threshold,
    includeBelowThreshold: Boolean(includeBelowThreshold),
    totalEligibleCount: billLists.length,
    billLists,
  };
}

/**
 * Queries MongoDB for GSTR-1 data in the requested period.
 */
async function generateGstr1Report({ month, from, to }) {
  const range = resolveDateRange({ month, from, to });
  const [orders, creditNotes] = await Promise.all([
    Order.find({
      status: { $ne: 'Cancelled' },
      createdAt: { $gte: range.startDate, $lte: range.endDate },
    })
      .populate('retailer', 'shopName ownerName phoneNumber gstNumber address tagName')
      .populate('salesman', 'username')
      .populate('items.product', 'name sku hsnCode')
      .sort({ createdAt: 1 })
      .lean(),
    ReturnRequest.find({
      status: { $in: ['APPROVED', 'SETTLED'] },
      $or: [
        { approvedAt: { $gte: range.startDate, $lte: range.endDate } },
        { approvedAt: null, createdAt: { $gte: range.startDate, $lte: range.endDate } },
      ],
    })
      .populate('retailer', 'shopName gstNumber address')
      .sort({ createdAt: 1 })
      .lean(),
  ]);

  const payload = buildGstr1Payload({
    orders,
    creditNotes,
    filingPeriod: range.filingPeriod,
  });

  return { range, payload };
}

/**
 * Queries MongoDB for GSTR-3B data in the requested period.
 */
async function generateGstr3bReport({ month, from, to }) {
  const range = resolveDateRange({ month, from, to });
  const [orders, creditNotes, purchaseOrders] = await Promise.all([
    Order.find({
      status: { $ne: 'Cancelled' },
      createdAt: { $gte: range.startDate, $lte: range.endDate },
    })
      .populate('retailer', 'shopName ownerName phoneNumber gstNumber address tagName')
      .populate('salesman', 'username')
      .populate('items.product', 'name sku hsnCode')
      .sort({ createdAt: 1 })
      .lean(),
    ReturnRequest.find({
      status: { $in: ['APPROVED', 'SETTLED'] },
      $or: [
        { approvedAt: { $gte: range.startDate, $lte: range.endDate } },
        { approvedAt: null, createdAt: { $gte: range.startDate, $lte: range.endDate } },
      ],
    })
      .populate('retailer', 'shopName gstNumber address')
      .sort({ createdAt: 1 })
      .lean(),
    PurchaseOrder.find({
      status: { $in: ['PARTIALLY_RECEIVED', 'COMPLETED'] },
      createdAt: { $gte: range.startDate, $lte: range.endDate },
    })
      .populate('supplier', 'name gstNumber gstin')
      .sort({ createdAt: 1 })
      .lean(),
  ]);

  const payload = buildGstr3bPayload({
    orders,
    creditNotes,
    purchaseOrders,
    filingPeriod: range.filingPeriod,
  });

  return { range, payload };
}

/**
 * Queries MongoDB for NIC E-Way Bill export (single orderId or period filter).
 */
async function generateEwayBillExport({
  orderId,
  month,
  from,
  to,
  includeBelowThreshold = false,
  transportOverrides = {},
}) {
  let orders = [];
  let range = null;

  if (orderId) {
    const single = await Order.findById(orderId)
      .populate('retailer', 'shopName ownerName phoneNumber gstNumber address tagName')
      .populate('salesman', 'username')
      .populate('items.product', 'name sku hsnCode')
      .lean();
    if (!single) {
      const err = new Error('Order not found for E-Way Bill export.');
      err.statusCode = 404;
      throw err;
    }
    if (single.status === 'Cancelled') {
      const err = new Error('Cannot generate E-Way Bill for a cancelled order.');
      err.statusCode = 400;
      throw err;
    }
    orders = [single];
  } else {
    range = resolveDateRange({ month, from, to });
    orders = await Order.find({
      status: { $ne: 'Cancelled' },
      createdAt: { $gte: range.startDate, $lte: range.endDate },
    })
      .populate('retailer', 'shopName ownerName phoneNumber gstNumber address tagName')
      .populate('salesman', 'username')
      .populate('items.product', 'name sku hsnCode')
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();
  }

  const payload = buildEwayBillPayload({
    orders,
    threshold: DEFAULT_EWAY_THRESHOLD,
    includeBelowThreshold,
    transportOverrides,
  });

  return { range, payload };
}

module.exports = {
  DEFAULT_EWAY_THRESHOLD,
  sanitizeCsvCell,
  resolveDateRange,
  buildGstr1Payload,
  formatGstr1Csv,
  buildGstr3bPayload,
  formatGstr3bCsv,
  buildEwayBillPayload,
  generateGstr1Report,
  generateGstr3bReport,
  generateEwayBillExport,
};
