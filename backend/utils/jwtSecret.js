const crypto = require('crypto');

// Ephemeral in-memory fallback for local/preview environments without JWT_SECRET configured.
// Never hardcoded; regenerated per process boot.
const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');

function getJwtSecret() {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length > 0) {
    return process.env.JWT_SECRET.trim();
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET environment variable must be set in production');
  }
  return EPHEMERAL_FALLBACK_SECRET;
}

module.exports = { getJwtSecret };
