/**
 * Pure frontend helpers for Phase D4 (B2B Retailer Portal, Scheme Claims & Loyalty Program).
 */

export function getClaimStatusBadge(status) {
  switch (String(status || '').toUpperCase()) {
    case 'SETTLED':
      return {
        label: 'Settled',
        className: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
      };
    case 'REJECTED':
      return {
        label: 'Rejected',
        className: 'bg-rose-50 text-rose-700 border border-rose-200',
      };
    case 'SUBMITTED':
    default:
      return {
        label: 'Submitted',
        className: 'bg-amber-50 text-amber-700 border border-amber-200',
      };
  }
}

export function getLoyaltyTypeBadge(type) {
  switch (String(type || '').toUpperCase()) {
    case 'EARN':
      return {
        label: 'Earned',
        className: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
      };
    case 'REDEEM':
      return {
        label: 'Redeemed',
        className: 'bg-blue-50 text-blue-700 border border-blue-200',
      };
    case 'EXPIRE':
      return {
        label: 'Expired',
        className: 'bg-rose-50 text-rose-700 border border-rose-200',
      };
    case 'ADJUST':
    default:
      return {
        label: 'Adjusted',
        className: 'bg-purple-50 text-purple-700 border border-purple-200',
      };
  }
}

export function calculateLoyaltyPreviewPoints({ orderAmount = 0, ratePer100 = 1 }) {
  const net = Number(orderAmount);
  const rate = Number(ratePer100);
  if (!Number.isFinite(net) || net <= 0 || !Number.isFinite(rate) || rate <= 0) {
    return 0;
  }
  return Math.max(0, Math.floor(net / 100) * Math.floor(rate));
}
