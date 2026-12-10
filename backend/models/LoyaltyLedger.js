const mongoose = require('mongoose');

const LoyaltyLedgerSchema = new mongoose.Schema(
  {
    retailer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Retailer',
      required: true,
      index: true,
    },
    order: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
      default: null,
    },
    type: {
      type: String,
      enum: ['EARN', 'REDEEM', 'ADJUST', 'EXPIRE'],
      required: true,
      index: true,
    },
    points: {
      type: Number,
      required: true,
    },
    balanceAfter: {
      type: Number,
      required: true,
      min: 0,
    },
    creditAppliedAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    reference: {
      type: String,
      trim: true,
      default: '',
    },
    description: {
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

LoyaltyLedgerSchema.index({ retailer: 1, createdAt: -1 });

module.exports = mongoose.model('LoyaltyLedger', LoyaltyLedgerSchema);
