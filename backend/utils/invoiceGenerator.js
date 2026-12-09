/**
 * Pure GST Invoice & 80mm Thermal Receipt Generator for Noor Marketing ERP.
 * Decoupled from Express/Mongoose so it can be unit-tested deterministically.
 */

const COMPANY_PROFILE = {
  name: 'NOOR MARKETING',
  tagline: 'Wholesale Electricals & Distribution',
  gstin: process.env.COMPANY_GSTIN || '27AABCN1234F1Z5',
  phone: process.env.COMPANY_PHONE || '+91 98200 00000',
  address: process.env.COMPANY_ADDRESS || 'Main Market Yard, Wholesale Complex',
};

const DEFAULT_GST_RATE = 18; // 18% GST (9% CGST + 9% SGST)

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/**
 * Builds a structured GST Invoice payload from an Order document.
 * Tax is computed inclusively from netPayable so grandTotal matches order.netPayable exactly.
 */
function buildInvoiceData(order, options = {}) {
  if (!order) {
    throw new Error('Order is required to generate an invoice');
  }
  if (process.env.NODE_ENV === 'production' && !process.env.COMPANY_GSTIN) {
    throw new Error('COMPANY_GSTIN environment variable is required in production to generate tax invoices');
  }

  const gstRate = Number.isFinite(Number(options.gstRate)) ? Number(options.gstRate) : DEFAULT_GST_RATE;
  const orderId = String(order._id || order.id || 'DRAFT');
  const shortCode = orderId.slice(-6).toUpperCase();
  const createdAt = order.createdAt ? new Date(order.createdAt) : new Date();
  const invoiceNumber = `NM-${createdAt.getFullYear()}-${shortCode}`;

  const rawItems = Array.isArray(order.items) ? order.items : [];
  const lineItems = rawItems.map((item, idx) => {
    const qty = Number(item.quantity) || 0;
    const unitPrice = round2(item.wholesalePriceAtTime ?? item.price ?? 0);
    const lineTotal = round2(item.subTotal ?? unitPrice * qty);
    const productObj = item.product && typeof item.product === 'object' ? item.product : null;
    return {
      srNo: idx + 1,
      name: productObj?.name || item.name || 'Item',
      sku: productObj?.sku || item.sku || '',
      hsn: productObj?.hsnCode || '8544',
      quantity: qty,
      unitPrice,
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
  const cgst = round2(totalTax / 2);
  const sgst = round2(totalTax - cgst);

  const retailerObj = order.retailer && typeof order.retailer === 'object' ? order.retailer : {};
  const salesmanObj = order.salesman && typeof order.salesman === 'object' ? order.salesman : {};

  return {
    invoiceNumber,
    orderId,
    issuedAt: createdAt.toISOString(),
    status: order.status || 'Pending',
    company: COMPANY_PROFILE,
    customer: {
      shopName: retailerObj.shopName || 'Valued Customer',
      ownerName: retailerObj.ownerName || '',
      phoneNumber: retailerObj.phoneNumber || '',
      gstNumber: retailerObj.gstNumber || '',
      address: [retailerObj.address?.line1, retailerObj.address?.city].filter(Boolean).join(', '),
    },
    salesman: salesmanObj.username || 'Field Rep',
    items: lineItems,
    totals: {
      grossTotal,
      discountApplied,
      taxableValue,
      gstRate,
      cgst,
      sgst,
      totalTax,
      grandTotal,
    },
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

  const lines = [
    doubleLine,
    invoice.company.name.padStart(Math.floor((width + invoice.company.name.length) / 2)),
    `GSTIN: ${invoice.company.gstin}`,
    divider,
    padRow(`INV: ${invoice.invoiceNumber}`, dateStr, width),
    `SHOP: ${invoice.customer.shopName}`.slice(0, width),
    invoice.customer.phoneNumber ? `PH: ${invoice.customer.phoneNumber}`.slice(0, width) : null,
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
    padRow(`CGST (${invoice.totals.gstRate / 2}%):`, `Rs.${invoice.totals.cgst.toFixed(2)}`, width),
    padRow(`SGST (${invoice.totals.gstRate / 2}%):`, `Rs.${invoice.totals.sgst.toFixed(2)}`, width),
    doubleLine,
    padRow('NET PAYABLE:', `Rs.${invoice.totals.grandTotal.toFixed(2)}`, width),
    doubleLine,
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

  return [
    `*${invoice.company.name} — Tax Invoice*`,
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
    `GST (${invoice.totals.gstRate}% incl.): ₹${invoice.totals.totalTax.toLocaleString('en-IN')}`,
    `*Net Payable: ₹${invoice.totals.grandTotal.toLocaleString('en-IN')}*`,
    '',
    'Thank you for partnering with Noor Marketing!',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

module.exports = {
  COMPANY_PROFILE,
  DEFAULT_GST_RATE,
  buildInvoiceData,
  formatThermalReceipt,
  formatWhatsAppInvoiceText,
};
