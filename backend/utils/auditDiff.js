/**
 * Pure structured diff builder for Admin AuditLog entries.
 * Redacts sensitive fields (password, token, secret, pin) automatically.
 */

const SENSITIVE_KEY_PATTERN = /(password|token|secret|jwt|pin|apikey|authorization)/i;

function sanitizeValue(key, value) {
  if (SENSITIVE_KEY_PATTERN.test(String(key))) {
    return '[REDACTED]';
  }
  if (value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const clean = {};
    for (const [k, v] of Object.entries(value)) {
      clean[k] = sanitizeValue(k, v);
    }
    return clean;
  }
  return value;
}

function valuesEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Computes field-level diffs from an AuditLog's `details` object.
 * Supports `{ before, after }`, `{ oldValue, newValue }`, `{ previous, next }`,
 * or falls back to listing key-value snapshot entries as `info` items.
 */
function computeAuditDiff(details) {
  if (!details || typeof details !== 'object') {
    return [];
  }

  const before = details.before || details.oldValue || details.previous || null;
  const after = details.after || details.newValue || details.next || null;

  if (before && typeof before === 'object' && after && typeof after === 'object') {
    const keys = Array.from(new Set([...Object.keys(before), ...Object.keys(after)])).sort();
    const diffs = [];

    for (const key of keys) {
      const hasBefore = Object.prototype.hasOwnProperty.call(before, key);
      const hasAfter = Object.prototype.hasOwnProperty.call(after, key);
      const beforeVal = hasBefore ? sanitizeValue(key, before[key]) : null;
      const afterVal = hasAfter ? sanitizeValue(key, after[key]) : null;

      if (!hasBefore && hasAfter) {
        diffs.push({ field: key, before: null, after: afterVal, changeType: 'added' });
      } else if (hasBefore && !hasAfter) {
        diffs.push({ field: key, before: beforeVal, after: null, changeType: 'removed' });
      } else if (!valuesEqual(beforeVal, afterVal)) {
        diffs.push({ field: key, before: beforeVal, after: afterVal, changeType: 'changed' });
      }
    }

    return diffs;
  }

  // Fallback for flat details objects (legacy audit logs)
  return Object.entries(details).map(([key, val]) => ({
    field: key,
    before: null,
    after: sanitizeValue(key, val),
    changeType: 'info',
  }));
}

module.exports = {
  computeAuditDiff,
  sanitizeValue,
};
