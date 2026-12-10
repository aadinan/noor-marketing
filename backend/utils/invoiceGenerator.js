/**
 * Pure GST Invoice, UPI QR & 80mm Thermal Receipt Generator for Noor Marketing ERP.
 * Decoupled from Express/Mongoose so it can be unit-tested deterministically.
 */

const { generateUpiQrPayload } = require('./qrCodeSvg');

const DEFAULT_GST_RATE = 18; // 18% GST (9% CGST + 9% SGST or 18% IGST)

const INDIAN_STATE_CODES = {
  '01': 'Jammu & Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '26': 'Dadra & Nagar Haveli and Daman & Diu',
  '27': 'Maharashtra',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman & Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh',
};

const GSTIN_REGEX = /^[0-3][0-9][A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i;

function getCompanyProfile() {
  return {
    name: process.env.COMPANY_UPI_NAME || 'NOOR MARKETING',
    tagline: 'Wholesale Electricals & Distribution',
    gstin: process.env.COMPANY_GSTIN || '27AABCN1234F1Z5',
    phone: process.env.COMPANY_PHONE || '+91 98200 00000',
    address: process.env.COMPANY_ADDRESS || 'Main Market Yard, Wholesale Complex',
    upiId: String(process.env.COMPANY_UPI_ID || '').trim(),
    upiName: String(process.env.COMPANY_UPI_NAME || 'NOOR MARKETING').trim(),
  };
}

// Backwards-compatible snapshot export
const COMPANY_PROFILE = getCompanyProfile();

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function isValidGstin(gstin) {
  const cleaned = String(gstin || '').trim().toUpperCase();
  return GSTIN_REGEX.test(cleaned);
}

function extractStateCodeFromGstin(gstin) {
  const cleaned = String(gstin || '').trim().toUpperCase();
  if (!cleaned || cleaned.length < 2) return '';
  const code = cleaned.slice(0, 2);
  if (/^\d{2}$/.test(code) && INDIAN_STATE_CODES[code]) {
    return code;
  }
  return '';
}

function normalizeStateCode(code) {
  const cleaned = String(code || '').trim();
  if (/^\d{2}$/.test(cleaned) && INDIAN_STATE_CODES[cleaned]) {
    return cleaned;
  }
  return '';
}

/**
 * Resolves intra-state (CGST+SGST) vs inter-state (IGST) tax mode from 2-digit GST state codes.
 * Defaults to intra-state for B2C / unregistered buyers unless an explicit placeOfSupplyStateCode is provided.
 */
function resolveGstSupplyType({ companyGstin, buyerGstin, placeOfSupplyStateCode, invoiceType }) {
  const companyStateCode = extractStateCodeFromGstin(companyGstin) || '27';
  const explicitPos = normalizeStateCode(placeOfSupplyStateCode);
  const buyerGstinState = isValidGstin(buyerGstin) ? extractStateCodeFromGstin(buyerGstin) : '';

  let buyerStateCode = companyStateCode;
  if (explicitPos) {
    buyerStateCode = explicitPos;
  } else if (invoiceType !== 'B2C' && buyerGstinState) {
    buyerStateCode = buyerGstinState;
  }

  const isInterState = Boolean(companyStateCode && buyerStateCode && companyStateCode !== buyerStateCode);
  return {
    companyStateCode,
    buyerStateCode,
    placeOfSupplyName: INDIAN_STATE_CODES[buyerStateCode] || buyerStateCode,
    isInterState,
    taxType: isInterState ? 'INTER_STATE' : 'INTRA_STATE',
  };
}

/**
 * Builds a structured GST Invoice payload from an Order document.
 * Tax is computed inclusively from netPayable so grandTotal matches order.netPayable exactly.
 * Automatically splits CGST+SGST vs IGST based on state codes and attaches a dynamic pure-JS SVG UPI QR
 * whenever COMPANY_UPI_ID is configured.
 */
function buildInvoiceData(order, options = {}) {
  if (!order) {
    throw new Error('Order is required to generate an invoice');
  }
  if (process.env.NODE_ENV === 'production' && !process.env.COMPANY_GSTIN) {
    throw new Error('COMPANY_GSTIN environment variable is required in production to generate tax invoices');
  }

  const company = getCompanyProfile();
  const gstRate = Number.isFinite(Number(options.gstRate)) ? Number(options.gstRate) : DEFAULT_GST_RATE;
  const orderId = String(order._id || order.id || 'DRAFT');
  const shortCode = orderId.slice(-6).toUpperCase();
  const createdAt = order.createdAt ? new Date(order.createdAt) : new Date();
  const invoiceNumber = `NM-${createdAt.getFullYear()}-${shortCode}`;

  const retailerObj = order.retailer && typeof order.retailer === 'object' ? order.retailer : {};
  const salesmanObj = order.salesman && typeof order.salesman === 'object' ? order.salesman : {};
  const walkIn = order.walkInCustomer && typeof order.walkInCustomer === 'object' ? order.walkInCustomer : {};

  const isWalkInRetailer =
    String(retailerObj.tagName || '').toUpperCase() === 'WALK-IN' ||
    String(retailerObj.gstNumber || '').toUpperCase() === 'URP-WALK-IN';
  const invoiceType = order.invoiceType === 'B2C' || isWalkInRetailer ? 'B2C' : 'B2B';
  const buyerGstin = invoiceType === 'B2C' ? '' : (isValidGstin(retailerObj.gstNumber) ? String(retailerObj.gstNumber).trim().toUpperCase() : String(retailerObj.gstNumber || '').trim());

  const supplyInfo = resolveGstSupplyType({
    companyGstin: company.gstin,
    buyerGstin,
    placeOfSupplyStateCode: options.placeOfSupplyStateCode || order.placeOfSupplyStateCode,
    invoiceType,
  });

  const rawItems = Array.isArray(order.items) ? order.items : [];
  const lineItems = rawItems.map((item, idx) => {
    const qty = Number(item.quantity) || 0;
    const unitPrice = round2(item.wholesalePriceAtTime ?? item.price ?? 0);
    const lineTotal = round2(item.subTotal ?? unitPrice * qty);
    const productObj = item.product && typeof item.product === 'object' ? item.product : null;
    const itemTaxable = gstRate > 0 ? round2(lineTotal / (1 + gstRate / 100)) : lineTotal;
    const itemTax = round2(lineTotal - itemTaxable);
    const itemCgst = supplyInfo.isInterState ? 0 : round2(itemTax / 2);
    const itemSgst = supplyInfo.isInterState ? 0 : round2(itemTax - itemCgst);
    const itemIgst = supplyInfo.isInterState ? itemTax : 0;

    return {
      srNo: idx + 1,
      name: productObj?.name || item.name || 'Item',
      sku: productObj?.sku || item.sku || '',
      hsn: productObj?.hsnCode || item.hsn || '8544',
      quantity: qty,
      unitPrice,
      isFreeItem: Boolean(item.isFreeItem),
      gstRate,
      taxableValue: itemTaxable,
      cgst: itemCgst,
      sgst: itemSgst,
      igst: itemIgst,
      lineTotal,
    };
  });

  const grossTotal = round2(
    order.totalOrderValue ?? lineItems.reduce((sum, item) => sum + item.lineTotal, 0)
  );
  const discountApplied = round2(order.discountApplied ?? 0);
  const grandTotal = round2(order.netPayable ?? Math.max(0, grossTotal - discountApplied));

  // Reverse-extract GST from inclusive netPayable so billed total remains exact
  const taxableValue = gstRate > 0 ? round2(grandTotal / (1 + gstRate / 100)) : grandTotal;
  const totalTax = round2(grandTotal - taxableValue);
  const cgst = supplyInfo.isInterState ? 0 : round2(totalTax / 2);
  const sgst = supplyInfo.isInterState ? 0 : round2(totalTax - cgst);
  const igst = supplyInfo.isInterState ? totalTax : 0;

  const upiQr = generateUpiQrPayload({
    upiId: options.upiId !== undefined ? options.upiId : company.upiId,
    payeeName: options.upiName !== undefined ? options.upiName : company.upiName,
    amount: grandTotal,
    note: `Invoice ${invoiceNumber}`,
    refId: invoiceNumber,
  });

  const customerShopName =
    invoiceType === 'B2C'
      ? (walkIn.name || retailerObj.shopName || 'Walk-in Customer')
      : (retailerObj.shopName || 'Valued Customer');
  const customerPhone =
    invoiceType === 'B2C'
      ? (walkIn.phone || (retailerObj.phoneNumber === '0000000000' ? '' : retailerObj.phoneNumber) || '')
      : (retailerObj.phoneNumber || '');

  return {
    invoiceNumber,
    invoiceType,
    invoiceTitle: invoiceType === 'B2C' ? 'RETAIL INVOICE (B2C)' : 'TAX INVOICE (B2B)',
    orderId,
    issuedAt: createdAt.toISOString(),
    status: order.status || 'Pending',
    paymentMode: order.posPaymentMode || (order.paymentTerms === 'Ready Cash' ? 'Cash' : 'Credit'),
    company,
    supply: supplyInfo,
    customer: {
      shopName: customerShopName,
      ownerName: invoiceType === 'B2C' ? (walkIn.name || '') : (retailerObj.ownerName || ''),
      phoneNumber: customerPhone,
      gstNumber: buyerGstin,
      address: [retailerObj.address?.line1, retailerObj.address?.city].filter(Boolean).join(', '),
      stateCode: supplyInfo.buyerStateCode,
      placeOfSupply: supplyInfo.placeOfSupplyName,
    },
    salesman: salesmanObj.username || 'Field Rep',
    items: lineItems,
    totals: {
      grossTotal,
      discountApplied,
      taxableValue,
      gstRate,
      taxType: supplyInfo.taxType,
      cgst,
      sgst,
      igst,
      totalTax,
      grandTotal,
    },
    upiQr,
  };
}

function padRow(left, right, width = 32) {
  const l = String(left);
  const r = String(right);
  const gap = Math.max(1, width - l.length - r.length);
  return `${l}${' '.repeat(gap)}${r}`;
}

/**
 * Generates an 80mm / 32-column thermal printer receipt string.
 */
function formatThermalReceipt(invoice) {
  const width = 32;
  const divider = '-'.repeat(width);
  const doubleLine = '='.repeat(width);
  const dateStr = new Date(invoice.issuedAt).toLocaleDateString('en-IN');
  const isInterState = invoice.totals?.taxType === 'INTER_STATE';

  const taxLines = isInterState
    ? [padRow(`IGST (${invoice.totals.gstRate}%):`, `Rs.${(invoice.totals.igst || 0).toFixed(2)}`, width)]
    : [
        padRow(`CGST (${invoice.totals.gstRate / 2}%):`, `Rs.${(invoice.totals.cgst || 0).toFixed(2)}`, width),
        padRow(`SGST (${invoice.totals.gstRate / 2}%):`, `Rs.${(invoice.totals.sgst || 0).toFixed(2)}`, width),
      ];

  const lines = [
    doubleLine,
    invoice.company.name.padStart(Math.floor((width + invoice.company.name.length) / 2)),
    invoice.invoiceTitle ? invoice.invoiceTitle.padStart(Math.floor((width + invoice.invoiceTitle.length) / 2)) : null,
    `GSTIN: ${invoice.company.gstin}`,
    divider,
    padRow(`INV: ${invoice.invoiceNumber}`, dateStr, width),
    `SHOP: ${invoice.customer.shopName}`.slice(0, width),
    invoice.customer.phoneNumber ? `PH: ${invoice.customer.phoneNumber}`.slice(0, width) : null,
    invoice.customer.stateCode ? `POS: ${invoice.customer.stateCode} (${invoice.customer.placeOfSupply || ''})`.slice(0, width) : null,
    `REP: ${invoice.salesman}`.slice(0, width),
    divider,
    padRow('ITEM x QTY', 'AMT', width),
    divider,
    ...invoice.items.map((item) => {
      const label = `${item.name.slice(0, 17)} x${item.quantity}`;
      const amt = `Rs.${item.lineTotal.toFixed(2)}`;
      return padRow(label, amt, width);
    }),
    divider,
    padRow('Gross:', `Rs.${invoice.totals.grossTotal.toFixed(2)}`, width),
    invoice.totals.discountApplied > 0
      ? padRow('Discount:', `-Rs.${invoice.totals.discountApplied.toFixed(2)}`, width)
      : null,
    padRow('Taxable:', `Rs.${invoice.totals.taxableValue.toFixed(2)}`, width),
    ...taxLines,
    doubleLine,
    padRow('NET PAYABLE:', `Rs.${invoice.totals.grandTotal.toFixed(2)}`, width),
    doubleLine,
    invoice.upiQr ? `UPI: ${invoice.upiQr.upiId}`.slice(0, width) : null,
    'Thank you for your business!',
  ].filter(Boolean);

  return lines.join('\n');
}

/**
 * Generates a clean WhatsApp message summarizing the invoice.
 */
function formatWhatsAppInvoiceText(invoice) {
  const itemLines = invoice.items
    .map((item) => `• ${item.name} x ${item.quantity} = ₹${item.lineTotal.toLocaleString('en-IN')}`)
    .join('\n');

  const isInterState = invoice.totals?.taxType === 'INTER_STATE';
  const taxBreakdown = isInterState
    ? `IGST (${invoice.totals.gstRate}%): ₹${(invoice.totals.igst || 0).toLocaleString('en-IN')}`
    : `GST (${invoice.totals.gstRate}% incl. — CGST ₹${(invoice.totals.cgst || 0).toLocaleString('en-IN')} + SGST ₹${(invoice.totals.sgst || 0).toLocaleString('en-IN')}): ₹${invoice.totals.totalTax.toLocaleString('en-IN')}`;

  return [
    `*${invoice.company.name} — ${invoice.invoiceType === 'B2C' ? 'Retail Invoice' : 'Tax Invoice'}*`,
    `Invoice No: *${invoice.invoiceNumber}*`,
    `Shop: ${invoice.customer.shopName}`,
    `Status: ${invoice.status}`,
    '',
    itemLines,
    '',
    `Subtotal: ₹${invoice.totals.grossTotal.toLocaleString('en-IN')}`,
    invoice.totals.discountApplied > 0
      ? `Discount: -₹${invoice.totals.discountApplied.toLocaleString('en-IN')}`
      : null,
    taxBreakdown,
    `*Net Payable: ₹${invoice.totals.grandTotal.toLocaleString('en-IN')}*`,
    invoice.upiQr ? `Pay via UPI: ${invoice.upiQr.uri}` : null,
    '',
    'Thank you for partnering with Noor Marketing!',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

module.exports = {
  COMPANY_PROFILE,
  DEFAULT_GST_RATE,
  INDIAN_STATE_CODES,
  getCompanyProfile,
  isValidGstin,
  extractStateCodeFromGstin,
  normalizeStateCode,
  resolveGstSupplyType,
  buildInvoiceData,
  formatThermalReceipt,
  formatWhatsAppInvoiceText,
};
