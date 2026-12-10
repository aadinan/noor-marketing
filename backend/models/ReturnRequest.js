const mongoose = require('mongoose');

const ReturnRequestSchema = new mongoose.Schema(
  {
    rmaNumber: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
      index: true,
    },
    order: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
      required: true,
      index: true,
    },
    retailer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Retailer',
      required: true,
      index: true,
    },
    salesman: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    warehouse: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Warehouse',
      default: null,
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
        quantity: {
          type: Number,
          required: true,
          min: 1,
        },
        unitPrice: {
          type: Number,
          required: true,
          min: 0,
        },
        unitCost: {
          type: Number,
          default: 0,
          min: 0,
        },
        reason: {
          type: String,
          enum: ['EXPIRED', 'DAMAGED', 'UNSOLD', 'DEFECTIVE'],
          required: true,
        },
        disposition: {
          type: String,
          enum: ['RESTOCK', 'QUARANTINE', 'SCRAP'],
          default: 'QUARANTINE',
        },
      },
    ],
    creditNoteNumber: {
      type: String,
      trim: true,
      uppercase: true,
    },
    creditNoteAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    status: {
      type: String,
      enum: ['REQUESTED', 'INSPECTED', 'APPROVED', 'REJECTED', 'SETTLED'],
      default: 'REQUESTED',
      index: true,
    },
    inspectedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    inspectedAt: {
      type: Date,
      default: null,
    },
    inspectionNotes: {
      type: String,
      trim: true,
      default: '',
    },
    approvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    approvedAt: {
      type: Date,
      default: null,
    },
    approvalNotes: {
      type: String,
      trim: true,
      default: '',
    },
    rejectionReason: {
      type: String,
      trim: true,
      default: '',
    },
    notes: {
      type: String,
      trim: true,
      default: '',
    },
  },
  { timestamps: true }
);

ReturnRequestSchema.index({ creditNoteNumber: 1 }, { unique: true, sparse: true });
ReturnRequestSchema.index({ order: 1, status: 1 });
ReturnRequestSchema.index({ retailer: 1, status: 1, createdAt: -1 });
ReturnRequestSchema.index({ salesman: 1, createdAt: -1 });

module.exports = mongoose.model('ReturnRequest', ReturnRequestSchema);
