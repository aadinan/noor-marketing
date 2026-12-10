/**
 * Pure helper utilities for the Vyapar Sync & Mapping Console.
 */

export function detectVyaparFileFormat(fileName) {
  const lower = String(fileName || '').trim().toLowerCase();
  if (lower.endsWith('.xml')) return 'xml';
  if (lower.endsWith('.csv')) return 'csv';
  if (lower.endsWith('.xlsx')) return 'xlsx';
  if (lower.endsWith('.json')) return 'json';
  return null;
}

export function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function getSyncStatusBadge(status) {
  switch (status) {
    case 'COMMITTED':
      return { label: 'Committed', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' };
    case 'DUPLICATE_SKIPPED':
      return { label: 'Duplicate Skipped', className: 'bg-slate-100 text-slate-600 border-slate-200' };
    case 'QUARANTINED_MAPPING':
      return { label: 'Unmapped SKU/Party', className: 'bg-amber-50 text-amber-800 border-amber-200' };
    case 'QUARANTINED_STOCK':
      return { label: 'Stock Shortfall', className: 'bg-orange-50 text-orange-800 border-orange-200' };
    case 'CONFLICT_MODIFIED':
      return { label: 'Edited Conflict', className: 'bg-rose-50 text-rose-700 border-rose-200' };
    case 'FAILED':
      return { label: 'Failed', className: 'bg-red-50 text-red-700 border-red-200' };
    default:
      return { label: status || 'Unknown', className: 'bg-slate-100 text-slate-700 border-slate-200' };
  }
}

export function formatInrCurrency(amount) {
  const num = Number(amount || 0);
  if (!Number.isFinite(num)) return '₹0.00';
  return `₹${num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
