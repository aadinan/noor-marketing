/**
 * Express 5 query parameter helpers.
 * Always read from req.sanitizedQuery (populated by sanitize middleware) and
 * coerce/escape user strings before building Mongoose regex or scalar filters.
 */

function getSanitizedQuery(req) {
  return (req && req.sanitizedQuery && typeof req.sanitizedQuery === 'object')
    ? req.sanitizedQuery
    : {};
}

function getSafeStringParam(req, key) {
  const query = getSanitizedQuery(req);
  const val = query[key];
  if (typeof val !== 'string') return '';
  return val.trim();
}

function getSafeNumberParam(req, key, fallback) {
  const query = getSanitizedQuery(req);
  const raw = query[key];
  if (raw === undefined || raw === null || raw === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getPaginationParams(req, defaultLimit = 50, maxLimit = 200) {
  const rawPage = getSafeNumberParam(req, 'page', 1);
  const rawLimit = getSafeNumberParam(req, 'limit', defaultLimit);
  const page = Math.max(1, Math.floor(rawPage || 1));
  const limit = Math.min(maxLimit, Math.max(1, Math.floor(rawLimit || defaultLimit)));
  const skip = (page - 1) * limit;
  return { page, limit, skip };
}

module.exports = {
  getSanitizedQuery,
  getSafeStringParam,
  getSafeNumberParam,
  escapeRegex,
  getPaginationParams,
};
