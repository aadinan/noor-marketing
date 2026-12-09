const mongoose = require('mongoose');

const VyaparMappingSchema = new mongoose.Schema({
  distributorId: {
    type: String,
    required: true,
    default: 'DEFAULT',
    uppercase: true,
    trim: true,
    index: true,
  },
  entityType: {
    type: String,
    enum: ['SKU', 'PARTY', 'SUPPLIER'],
    required: true,
    index: true,
  },
  vyaparKey: {
    type: String,
    required: true,
    uppercase: true,
    trim: true,
  },
  vyaparName: {
    type: String,
    required: true,
    trim: true,
  },
  vyaparHsn: { type: String, trim: true, uppercase: true, default: '' },
  vyaparBarcode: { type: String, trim: true, default: '' },
  vyaparGstin: { type: String, trim: true, uppercase: true, default: '' },
  targetModel: {
    type: String,
    enum: ['Product', 'Retailer', 'Supplier'],
    required: true,
  },
  targetId: {
    type: mongoose.Schema.Types.ObjectId,
    required: true,
    refPath: 'targetModel',
  },
  matchMethod: {
    type: String,
    enum: ['MANUAL', 'AUTO_SKU', 'AUTO_BARCODE', 'AUTO_GSTIN', 'AUTO_HSN'],
    default: 'MANUAL',
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
}, { timestamps: true });

VyaparMappingSchema.index(
  { distributorId: 1, entityType: 1, vyaparKey: 1 },
  { unique: true }
);
VyaparMappingSchema.index({ distributorId: 1, targetModel: 1, targetId: 1 });

module.exports = mongoose.model('VyaparMapping', VyaparMappingSchema);
