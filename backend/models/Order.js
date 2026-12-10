const mongoose = require('mongoose');

const OrderSchema = new mongoose.Schema({
  // --- 1. PEOPLE INVOLVED ---
  salesman: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  retailer: { type: mongoose.Schema.Types.ObjectId, ref: 'Retailer', required: true },

  // --- 2. THE CART (With Warehouse Logic) ---
  items: [{
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    quantity: { type: Number, required: true },
    
    // Financials
    wholesalePriceAtTime: { type: Number, required: true }, // Locks price to prevent future changes affecting history
    subTotal: { type: Number, required: true },
    isFreeItem: { type: Boolean, default: false },
    rateSheetApplied: { type: mongoose.Schema.Types.ObjectId, ref: 'RateSheet', default: null },
    batchAllocations: [{
      batchId: { type: mongoose.Schema.Types.ObjectId, ref: 'StockBatch' },
      batchNumber: { type: String },
      warehouseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Warehouse' },
      quantity: { type: Number, min: 1 },
      unitCost: { type: Number, default: 0 },
    }],
    
    // --- NEW: WAREHOUSE SNAPSHOT ---
    // This string (e.g., "Zone 1 > Rack A") is saved when order is placed.
    // It helps the warehouse staff create a "Pick List" instantly.
    locationSnap: { type: String, default: 'Unassigned' } 
  }],

  // --- 3. MONEY MATTERS ---
  paymentTerms: {
    type: String,
    enum: ['Credit', 'Ready Cash'],
    default: 'Credit',
  },
  totalOrderValue: { type: Number, required: true }, // Gross Total
  discountApplied: { type: Number, default: 0 },     // Total discount (scheme + ready cash)
  schemeDiscountApplied: { type: Number, default: 0 },
  readyCashDiscountApplied: { type: Number, default: 0 },
  promoCodeUsed: { type: String, trim: true, uppercase: true },
  appliedSchemes: [{
    schemeId: { type: mongoose.Schema.Types.ObjectId, ref: 'TradeScheme' },
    name: { type: String },
    type: { type: String },
    code: { type: String },
    discountAmount: { type: Number, default: 0 },
    freeItems: [{
      product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
      quantity: { type: Number, default: 0 },
      valuation: { type: Number, default: 0 },
    }],
    schemeLiability: { type: Number, default: 0 },
    budgetExceeded: { type: Boolean, default: false },
  }],
  roundOffAmount: { type: Number, default: 0 },      // Exact paisa round-off (e.g. Vyapar Round_Off)
  netPayable: { type: Number, required: true },      // The actual bill amount

  // --- 4. HIDDEN INCENTIVE TRACKING (Internal Only) ---
  staffIncentiveAmount: { type: Number, default: 0 }, // e.g., 2% of Total

  // --- 5. LOGISTICS STATUS ---
  status: { 
    type: String, 
    enum: ['Pending', 'Processing', 'Packed', 'Out for Delivery', 'Delivery Failed', 'Delivered', 'Cancelled'],
    default: 'Pending',
    index: true // Indexed for fast dashboard filtering
  },

  // --- 6. APPROVAL & FAILURE TRACKING ---
  approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  cancellationReason: { type: String },
  deliveryFailureReason: { type: String },
  failedDeliveryAt: { type: Date },
  geofenceVerified: { type: Boolean, default: false },

  // --- 7. RECEIPT ---
  whatsappSent: { type: Boolean, default: false },

  // --- LOGISTICS & SITE DELIVERY ---
  deliveryInfo: {
    isSiteDelivery: { type: Boolean, default: false }, // Checkbox
    
    siteName: { type: String }, // e.g., "Green Valley Villa #45"
    siteContactName: { type: String }, // Who will receive it? (Watchman/Supervisor)
    siteContactPhone: { type: String },
    
    // The Exact GPS Location for the Driver
    locationCoordinates: {
      lat: Number,
      lng: Number,
      googleMapLink: String // "https://maps.google.com/?q=..."
    },
    
    // Specific instructions
    instructions: { type: String } // "Gate is locked, call before entering"
  },
  // --- OFFLINE SYNC & EXTERNAL CONNECTOR IDEMPOTENCY ---
  clientSyncId: { type: String, trim: true },
  source: { type: String, enum: ['ERP', 'VYAPAR'], default: 'ERP', index: true },
  externalVoucherRef: { type: String, trim: true },

  // --- POS, B2C WALK-IN & GST / E-WAY BILL METADATA ---
  invoiceType: { type: String, enum: ['B2B', 'B2C'], default: 'B2B', index: true },
  walkInCustomer: {
    name: { type: String, trim: true, default: '' },
    phone: { type: String, trim: true, default: '' },
  },
  placeOfSupplyStateCode: { type: String, trim: true, default: '' },
  posPaymentMode: {
    type: String,
    enum: ['Cash', 'UPI', 'Card', 'Credit'],
    default: 'Credit',
  },
  ewayBillMeta: {
    transporterName: { type: String, trim: true, default: '' },
    transporterId: { type: String, trim: true, uppercase: true, default: '' },
    vehicleNumber: { type: String, trim: true, uppercase: true, default: '' },
    distanceKm: { type: Number, default: 0, min: 0 },
  },

}, { timestamps: true });

OrderSchema.index({ clientSyncId: 1 }, { unique: true, sparse: true });
OrderSchema.index({ retailer: 1, status: 1, createdAt: -1 });
OrderSchema.index({ salesman: 1, createdAt: -1 });
OrderSchema.index({ status: 1, createdAt: -1 });
OrderSchema.index({ invoiceType: 1, createdAt: -1 });

module.exports = mongoose.model('Order', OrderSchema);