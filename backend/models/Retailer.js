const mongoose = require('mongoose');

const RetailerSchema = new mongoose.Schema({
  // --- REQUIRED FIELDS ---
  shopName: { type: String, required: true },
  ownerName: { type: String, required: true },
  phoneNumber: { type: String, required: true, unique: true },
  gstNumber: { type: String, required: true, unique: true }, 
  
  address: {
    line1: { type: String }, 
    city: { type: String, required: true } 
  },

  assignedSalesman: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  
  // --- OPTIONAL FIELDS ---
  incentiveStaffName: { type: String, default: "" },
  incentiveStaffPhone: { type: String, default: "" },
  incentiveTarget: { type: Number, default: 0 }, 
  incentivePercentage: { type: Number, default: 0 }, 

  // --- PRICING & RATE SHEET ---
  pricingTier: {
    type: String,
    enum: ['Super Stockist', 'Distributor', 'Wholesaler', 'Retailer'],
    default: 'Retailer',
    index: true,
  },
  rateSheetId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'RateSheet',
    default: null,
  },

  // --- FINANCIALS ---
  outstandingBalance: { type: Number, default: 0 },
  creditLimit: { type: Number, default: 10000 },
  creditTermsDays: { type: Number, default: 30 },
  loyaltyPoints: { type: Number, default: 0, min: 0 },

  // --- STATUS ---
  isActive: { type: Boolean, default: true },
  creditFrozen: { type: Boolean, default: false },
  freezeReason: { type: String, default: '' },
  tagName: { type: String, default: '' },

  // --- VISIT TRACKING ---
  lastVisitDate: { type: Date },
  lastOrderDate: { type: Date },
  visitCount: { type: Number, default: 0 },

  // --- GPS ---
  gpsLocation: {
    lat: { type: Number },
    lng: { type: Number },
    accuracy: { type: Number }
  },

  // --- METRICS ---
  metrics: {
    averagePaymentDays: { type: Number, default: 30 },
    averageMonthlySales: { type: Number, default: 0 },
    trustScore: { type: Number, default: 80 },
    lastPaymentDate: { type: Date },
    lastReviewDate: { type: Date },
    isManualLimit: { type: Boolean, default: false },
    manualLimitValue: { type: Number, default: null }
  }

}, { timestamps: true });

RetailerSchema.index({ assignedSalesman: 1, isActive: 1 });
RetailerSchema.index({ creditFrozen: 1, outstandingBalance: -1 });
RetailerSchema.index({ outstandingBalance: -1 });

// 🚨 CRITICAL: Ensure NO .pre('save') hooks are added below.

module.exports = mongoose.model('Retailer', RetailerSchema);