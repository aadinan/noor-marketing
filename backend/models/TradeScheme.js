const mongoose = require('mongoose');

const SchemeSlabSchema = new mongoose.Schema({
  minQty: { type: Number, default: 0, min: 0 },
  minOrderValue: { type: Number, default: 0, min: 0 },
  discountValue: { type: Number, required: true, min: 0 }, // % or ₹ flat based on discountType
}, { _id: false });

const BuyXGetYSchema = new mongoose.Schema({
  triggerProduct: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', default: null },
  triggerCategory: { type: String, trim: true, default: '' },
  buyQty: { type: Number, min: 1 },
  freeProduct: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', default: null },
  freeQty: { type: Number, min: 1 },
  maxFreeQty: { type: Number, default: null, min: 1 },
}, { _id: false });

const TradeSchemeSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true,
  },
  description: {
    type: String,
    trim: true,
    default: '',
  },
  code: {
    type: String,
    trim: true,
    uppercase: true,
  },
  type: {
    type: String,
    enum: ['SLAB_DISCOUNT', 'VOLUME_DISCOUNT', 'BUY_X_GET_Y', 'PROMO_CODE'],
    required: true,
    index: true,
  },
  discountType: {
    type: String,
    enum: ['PERCENT', 'FLAT'],
    default: 'PERCENT',
  },
  slabs: {
    type: [SchemeSlabSchema],
    default: [],
  },
  buyXGetY: {
    type: BuyXGetYSchema,
    default: null,
  },
  applicableProducts: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Product' }],
  applicableCategories: [{ type: String, trim: true }],
  eligibleTiers: [{
    type: String,
    enum: ['Super Stockist', 'Distributor', 'Wholesaler', 'Retailer'],
  }],
  eligibleRetailers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Retailer' }],
  excludedRetailers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Retailer' }],
  validFrom: {
    type: Date,
    required: true,
    default: Date.now,
  },
  validTo: {
    type: Date,
    default: null,
  },
  budgetCap: {
    type: Number,
    default: null,
    min: 0,
  },
  budgetUsed: {
    type: Number,
    default: 0,
    min: 0,
  },
  isMandatory: {
    type: Boolean,
    default: false,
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

TradeSchemeSchema.index({ code: 1 }, { unique: true, sparse: true });
TradeSchemeSchema.index({ isActive: 1, validFrom: 1, validTo: 1 });
TradeSchemeSchema.index({ type: 1, isActive: 1 });

module.exports = mongoose.model('TradeScheme', TradeSchemeSchema);
