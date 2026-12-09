/**
 * Structured JSON logger with automatic secret/PII redaction and requestId support.
 * Zero external dependencies so it works identically in production, Docker, and tests.
 */

const REDACTED_KEYS = new Set([
  'password',
  'token',
  'authorization',
  'jwt',
  'secret',
  'setup_secret_token',
  'x-setup-secret',
  'whatsapp_access_token',
  'whatsapp_app_secret',
]);

function sanitizeMeta(value, depth = 0) {
  if (depth > 4 || value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      ...(process.env.NODE_ENV !== 'production' ? { stack: value.stack } : {}),
    };
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeMeta(item, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (REDACTED_KEYS.has(k.toLowerCase())) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = sanitizeMeta(v, depth + 1);
    }
  }
  return out;
}

function formatEntry(level, message, meta = {}) {
  return JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    service: 'noor-marketing-erp',
    env: process.env.NODE_ENV || 'development',
    message,
    ...sanitizeMeta(meta),
  });
}

function writeLog(level, message, meta = {}) {
  const line = formatEntry(level, message, meta);
  if (level === 'error') {
    process.stderr.write(`${line}\n`);
  } else {
    process.stdout.write(`${line}\n`);
  }
  return line;
}

module.exports = {
  info: (message, meta) => writeLog('info', message, meta),
  warn: (message, meta) => writeLog('warn', message, meta),
  error: (message, meta) => writeLog('error', message, meta),
  formatEntry,
  sanitizeMeta,
};
