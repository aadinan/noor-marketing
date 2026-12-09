export const TRACKING_MODES = [
  { value: 'NONE', label: 'Standard (Untracked)' },
  { value: 'BATCH', label: 'Batch & Expiry (FEFO)' },
  { value: 'SERIAL', label: 'Serial Number Tracked' },
];

export const VALUATION_METHODS = [
  { value: 'FIFO', label: 'FIFO (First-In, First-Out)' },
  { value: 'WEIGHTED_AVG', label: 'Weighted Average Cost' },
];

export const RETURN_REASONS = ['EXPIRED', 'DAMAGED', 'UNSOLD', 'DEFECTIVE'];
export const RETURN_DISPOSITIONS = ['RESTOCK', 'QUARANTINE', 'SCRAP'];

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function getExpiryUrgency(expiryDate, now = new Date()) {
  if (!expiryDate) {
    return { bucket: 'NO_EXPIRY', daysLeft: null, label: 'No Expiry', badgeClass: 'bg-slate-100 text-slate-600' };
  }
  const expMs = new Date(expiryDate).getTime();
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  if (!Number.isFinite(expMs)) {
    return { bucket: 'NO_EXPIRY', daysLeft: null, label: 'No Expiry', badgeClass: 'bg-slate-100 text-slate-600' };
  }

  const daysLeft = Math.ceil((expMs - nowMs) / MS_PER_DAY);
  if (daysLeft <= 0) {
    return { bucket: 'EXPIRED', daysLeft, label: 'Expired', badgeClass: 'bg-red-100 text-red-700 border border-red-200' };
  }
  if (daysLeft <= 30) {
    return { bucket: 'CRITICAL_30', daysLeft, label: `${daysLeft}d left`, badgeClass: 'bg-rose-100 text-rose-700 border border-rose-200' };
  }
  if (daysLeft <= 60) {
    return { bucket: 'WARN_60', daysLeft, label: `${daysLeft}d left`, badgeClass: 'bg-amber-100 text-amber-800 border border-amber-200' };
  }
  if (daysLeft <= 90) {
    return { bucket: 'WATCH_90', daysLeft, label: `${daysLeft}d left`, badgeClass: 'bg-yellow-50 text-yellow-700 border border-yellow-200' };
  }
  return { bucket: 'HEALTHY', daysLeft, label: `${daysLeft}d left`, badgeClass: 'bg-emerald-50 text-emerald-700 border border-emerald-200' };
}

export function getTransferStatusBadge(status) {
  switch (status) {
    case 'DRAFT':
      return { label: 'Draft', badgeClass: 'bg-slate-100 text-slate-700' };
    case 'IN_TRANSIT':
      return { label: 'In Transit', badgeClass: 'bg-blue-100 text-blue-700' };
    case 'RECEIVED':
      return { label: 'Received', badgeClass: 'bg-emerald-100 text-emerald-700' };
    case 'CANCELLED':
      return { label: 'Cancelled', badgeClass: 'bg-red-100 text-red-700' };
    default:
      return { label: status || 'Unknown', badgeClass: 'bg-gray-100 text-gray-600' };
  }
}

export function getReturnStatusBadge(status) {
  switch (status) {
    case 'REQUESTED':
      return { label: 'Requested', badgeClass: 'bg-amber-100 text-amber-800' };
    case 'INSPECTED':
      return { label: 'Inspected', badgeClass: 'bg-indigo-100 text-indigo-700' };
    case 'APPROVED':
      return { label: 'Approved', badgeClass: 'bg-blue-100 text-blue-700' };
    case 'SETTLED':
      return { label: 'Settled (CN)', badgeClass: 'bg-emerald-100 text-emerald-700' };
    case 'REJECTED':
      return { label: 'Rejected', badgeClass: 'bg-red-100 text-red-700' };
    default:
      return { label: status || 'Unknown', badgeClass: 'bg-gray-100 text-gray-600' };
  }
}
