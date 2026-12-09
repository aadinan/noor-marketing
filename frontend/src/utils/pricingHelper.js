export const PRICING_TIERS = [
  'Super Stockist',
  'Distributor',
  'Wholesaler',
  'Retailer',
];

export const RATE_SHEET_TIERS = [...PRICING_TIERS, 'Custom'];

export const SCHEME_TYPES = [
  { value: 'SLAB_DISCOUNT', label: 'Slab Discount' },
  { value: 'VOLUME_DISCOUNT', label: 'Volume Discount' },
  { value: 'BUY_X_GET_Y', label: 'Buy X Get Y (Free SKU)' },
  { value: 'PROMO_CODE', label: 'Promo / Coupon Code' },
];

export function getBudgetUtilization(scheme) {
  const cap = scheme?.budgetCap;
  const used = Number(scheme?.budgetUsed || 0);
  if (cap === null || cap === undefined || cap === '' || !Number.isFinite(Number(cap)) || Number(cap) <= 0) {
    return { hasCap: false, used, cap: null, pct: 0, exceeded: false, remaining: null };
  }
  const numericCap = Number(cap);
  const pct = Math.round((used / numericCap) * 100);
  return {
    hasCap: true,
    used,
    cap: numericCap,
    pct,
    exceeded: used > numericCap,
    remaining: Math.max(0, Math.round((numericCap - used) * 100) / 100),
  };
}

export function getTierBadgeClass(tier) {
  switch (tier) {
    case 'Super Stockist':
      return 'bg-purple-50 text-purple-700 border-purple-200';
    case 'Distributor':
      return 'bg-indigo-50 text-indigo-700 border-indigo-200';
    case 'Wholesaler':
      return 'bg-blue-50 text-blue-700 border-blue-200';
    case 'Custom':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}
