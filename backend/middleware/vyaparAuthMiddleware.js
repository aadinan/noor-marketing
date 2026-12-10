const crypto = require('crypto');
const mongoose = require('mongoose');
const VyaparConnectorKey = require('../models/VyaparConnectorKey');
const { protect, authorize } = require('./authMiddleware');

function hashConnectorKey(rawKey) {
  return crypto.createHash('sha256').update(String(rawKey || '')).digest('hex');
}

function timingSafeHexEquals(hexA, hexB) {
  if (!hexA || !hexB || hexA.length !== hexB.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(hexA, 'hex'), Buffer.from(hexB, 'hex'));
  } catch {
    return false;
  }
}

/**
 * Dual authentication middleware for Vyapar connector endpoints:
 * - Path A: `X-Connector-Key` header (unattended Windows Connector Agent)
 *   verified against SHA-256 hashed active `VyaparConnectorKey` scoped to `distributorId`.
 * - Path B: Standard `Authorization: Bearer <jwt>` enforced via `protect` + `authorize('Admin', 'Boss', 'Manager')`.
 */
const authenticateVyaparConnector = async (req, res, next) => {
  const connectorKey = req.headers['x-connector-key'];

  if (connectorKey) {
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({
        success: false,
        message: 'Service temporarily unavailable (database offline)',
      });
    }

    try {
      const candidateHash = hashConnectorKey(connectorKey);
      const record = await VyaparConnectorKey.findOne({
        keyHash: candidateHash,
        isActive: true,
      }).select('+keyHash');

      if (!record || !timingSafeHexEquals(record.keyHash, candidateHash)) {
        return res.status(401).json({
          success: false,
          message: 'Invalid or revoked Vyapar connector key',
        });
      }

      req.connector = {
        _id: record._id,
        distributorId: record.distributorId,
        label: record.label,
        createdBy: record.createdBy,
      };
      req.authMode = 'connector_key';

      // Non-blocking lastUsedAt touch
      VyaparConnectorKey.updateOne(
        { _id: record._id },
        { $set: { lastUsedAt: new Date() } }
      ).catch(() => {});

      return next();
    } catch {
      return res.status(401).json({
        success: false,
        message: 'Connector key authentication failed',
      });
    }
  }

  // Fallback to standard JWT + RBAC (Admin, Boss, Manager)
  return protect(req, res, (err) => {
    if (err) return next(err);
    req.authMode = 'jwt';
    return authorize('Admin', 'Boss', 'Manager')(req, res, next);
  });
};

module.exports = {
  authenticateVyaparConnector,
  hashConnectorKey,
};
