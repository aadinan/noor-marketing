const mongoose = require('mongoose');

const StockBatchSchema = new mongoose.Schema(
  {
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Product',
      required: true,
      index: true,
    },
    warehouse: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Warehouse',
      required: true,
      index: true,
    },
    batchNumber: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
    },
    serialNumbers: {
      type: [String],
      default: [],
    },
    mfgDate: {
      type: Date,
      default: null,
    },
    expiryDate: {
      type: Date,
      default: null,
      index: true,
    },
    unitCost: {
      type: Number,
      required: true,
      min: 0,
    },
    qtyInitial: {
      type: Number,
      default: 0,
      min: 0,
    },
    qtyAvailable: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },
    qtyReserved: {
      type: Number,
      default: 0,
      min: 0,
    },
    status: {
      type: String,
      enum: ['ACTIVE', 'QUARANTINED', 'EXPIRED', 'DEPLETED'],
      default: 'ACTIVE',
      index: true,
    },
    sourceRef: {
      type: String,
      trim: true,
      default: '',
    },
    notes: {
      type: String,
      trim: true,
      default: '',
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  { timestamps: true }
);

// FEFO allocation lookup index
StockBatchSchema.index({ product: 1, warehouse: 1, status: 1, expiryDate: 1 });
// Near-expiry alerts scan index
StockBatchSchema.index({ expiryDate: 1, status: 1 });
// Prevent duplicate batch numbers for the same product inside one warehouse
StockBatchSchema.index({ product: 1, warehouse: 1, batchNumber: 1 }, { unique: true });

module.exports = mongoose.model('StockBatch', StockBatchSchema);
