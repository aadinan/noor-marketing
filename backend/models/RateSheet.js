const mongoose = require('mongoose');

const RateSheetItemSchema = new mongoose.Schema({
  product: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Product',
    required: true,
  },
  customPrice: {
    type: Number,
    required: true,
    min: 0,
  },
  minQty: {
    type: Number,
    default: 1,
    min: 1,
  },
}, { _id: false });

const RateSheetSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true,
  },
  code: {
    type: String,
    trim: true,
    uppercase: true,
  },
  tier: {
    type: String,
    enum: ['Super Stockist', 'Distributor', 'Wholesaler', 'Retailer', 'Custom'],
    default: 'Retailer',
    index: true,
  },
  retailerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Retailer',
    default: null,
    index: true,
  },
  validFrom: {
    type: Date,
    default: Date.now,
  },
  validTo: {
    type: Date,
    default: null,
  },
  items: {
    type: [RateSheetItemSchema],
    default: [],
  },
  isActive: {
    type: Boolean,
    default: true,
    index: true,
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
}, { timestamps: true });

RateSheetSchema.index({ code: 1 }, { unique: true, sparse: true });
RateSheetSchema.index({ isActive: 1, tier: 1, validFrom: 1, validTo: 1 });
RateSheetSchema.index({ isActive: 1, retailerId: 1, validFrom: 1, validTo: 1 });

module.exports = mongoose.model('RateSheet', RateSheetSchema);
