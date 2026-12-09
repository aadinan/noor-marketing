const mongoose = require('mongoose');

const VyaparConnectorKeySchema = new mongoose.Schema({
  distributorId: {
    type: String,
    required: true,
    default: 'DEFAULT',
    uppercase: true,
    trim: true,
    index: true,
  },
  label: {
    type: String,
    required: true,
    trim: true,
  },
  keyPrefix: {
    type: String,
    required: true,
    trim: true,
  },
  keyHash: {
    type: String,
    required: true,
    unique: true,
    select: false,
  },
  isActive: {
    type: Boolean,
    default: true,
    index: true,
  },
  lastUsedAt: { type: Date },
  lastHeartbeatAt: { type: Date },
  lastAgentMeta: {
    hostname: { type: String, default: '' },
    version: { type: String, default: '' },
    outboxCount: { type: Number, default: 0 },
    queueSize: { type: Number, default: 0 },
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
  revokedAt: { type: Date },
  revokedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
}, { timestamps: true });

VyaparConnectorKeySchema.index({ distributorId: 1, isActive: 1, createdAt: -1 });

module.exports = mongoose.model('VyaparConnectorKey', VyaparConnectorKeySchema);
