const mongoose = require('mongoose');

const StockTransferSchema = new mongoose.Schema(
  {
    transferNumber: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
      index: true,
    },
    fromWarehouse: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Warehouse',
      required: true,
      index: true,
    },
    toWarehouse: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Warehouse',
      required: true,
      index: true,
    },
    items: [
      {
        product: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'Product',
          required: true,
        },
        batchId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'StockBatch',
          default: null,
        },
        batchNumber: {
          type: String,
          trim: true,
          uppercase: true,
          default: '',
        },
        unitCost: {
          type: Number,
          default: 0,
          min: 0,
        },
        quantity: {
          type: Number,
          required: true,
          min: 1,
        },
      },
    ],
    status: {
      type: String,
      enum: ['DRAFT', 'IN_TRANSIT', 'RECEIVED', 'CANCELLED'],
      default: 'DRAFT',
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    dispatchedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    dispatchedAt: {
      type: Date,
      default: null,
    },
    receivedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    receivedAt: {
      type: Date,
      default: null,
    },
    cancelledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    notes: {
      type: String,
      trim: true,
      default: '',
    },
  },
  { timestamps: true }
);

StockTransferSchema.index({ status: 1, createdAt: -1 });
StockTransferSchema.index({ fromWarehouse: 1, status: 1, createdAt: -1 });
StockTransferSchema.index({ toWarehouse: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model('StockTransfer', StockTransferSchema);
