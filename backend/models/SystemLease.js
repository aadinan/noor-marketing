const mongoose = require('mongoose');

/**
 * Shared MongoDB-backed TTL collection for multi-replica idempotency keys
 * and distributed cron job leases (replaces single-process in-memory Maps).
 */
const SystemLeaseSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, index: true },
    kind: { type: String, enum: ['idempotency', 'lock'], required: true },
    owner: { type: String, default: '' },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

// MongoDB TTL monitor automatically purges expired leases/keys
SystemLeaseSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('SystemLease', SystemLeaseSchema);
