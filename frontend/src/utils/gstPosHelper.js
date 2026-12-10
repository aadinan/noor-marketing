/**
 * Pure frontend helpers for Quick POS billing, GST state-code splits, and E-Way Bill thresholds.
 */

export const EWAY_BILL_THRESHOLD = 50000;

export const INDIAN_STATES = [
  { code: '27', name: 'Maharashtra' },
  { code: '24', name: 'Gujarat' },
  { code: '29', name: 'Karnataka' },
  { code: '07', name: 'Delhi' },
  { code: '09', name: 'Uttar Pradesh' },
  { code: '33', name: 'Tamil Nadu' },
  { code: '36', name: 'Telangana' },
  { code: '08', name: 'Rajasthan' },
  { code: '23', name: 'Madhya Pradesh' },
  { code: '19', name: 'West Bengal' },
  { code: '06', name: 'Haryana' },
  { code: '32', name: 'Kerala' },
  { code: '37', name: 'Andhra Pradesh' },
  { code: '30', name: 'Goa' },
  { code: '03', name: 'Punjab' },
  { code: '10', name: 'Bihar' },
  { code: '21', name: 'Odisha' },
];

export const POS_PAYMENT_MODES = ['Cash', 'UPI', 'Card', 'Credit'];

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/**
 * Estimates inclusive GST split (CGST+SGST vs IGST) for live POS cart preview.
 */
export function estimatePosTotals({
  items = [],
  companyStateCode = '27',
  placeOfSupplyStateCode = '',
  buyerGstin = '',
  invoiceType = 'B2C',
  gstRate = 18,
}) {
  const grossTotal = round2(
    items.reduce((sum, it) => sum + (Number(it.quantity) || 0) * (Number(it.unitPrice) || 0), 0)
  );
  const sellerState = String(companyStateCode || '27').slice(0, 2);
  const buyerGstinState =
    invoiceType !== 'B2C' && /^[0-3][0-9]/.test(String(buyerGstin || ''))
      ? String(buyerGstin).slice(0, 2)
      : '';
  const buyerState = placeOfSupplyStateCode || buyerGstinState || sellerState;
  const isInterState = Boolean(sellerState && buyerState && sellerState !== buyerState);

  const taxableValue = gstRate > 0 ? round2(grossTotal / (1 + gstRate / 100)) : grossTotal;
  const totalTax = round2(grossTotal - taxableValue);
  const cgst = isInterState ? 0 : round2(totalTax / 2);
  const sgst = isInterState ? 0 : round2(totalTax - cgst);
  const igst = isInterState ? totalTax : 0;

  return {
    grossTotal,
    taxableValue,
    totalTax,
    cgst,
    sgst,
    igst,
    taxType: isInterState ? 'INTER_STATE' : 'INTRA_STATE',
    placeOfSupplyStateCode: buyerState,
  };
}

export function isEwayBillEligible(invoiceTotal, threshold = EWAY_BILL_THRESHOLD) {
  return Number(invoiceTotal || 0) >= Number(threshold || EWAY_BILL_THRESHOLD);
}

export function getCurrentMonthInput() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
