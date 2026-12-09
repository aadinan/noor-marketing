const mongoose = require('mongoose');

const MissingMappingSchema = new mongoose.Schema({
  entityType: { type: String, enum: ['SKU', 'PARTY', 'SUPPLIER'], required: true },
  vyaparKey: { type: String, required: true },
  vyaparName: { type: String, default: '' },
  hsnCode: { type: String, default: '' },
  barcode: { type: String, default: '' },
  gstin: { type: String, default: '' },
}, { _id: false });

const StockShortfallSchema = new mongoose.Schema({
  productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
  sku: { type: String, default: '' },
  name: { type: String, default: '' },
  requiredQty: { type: Number, default: 0 },
  availableQty: { type: Number, default: 0 },
}, { _id: false });

const VyaparSyncLogSchema = new mongoose.Schema({
  distributorId: {
    type: String,
    required: true,
    default: 'DEFAULT',
    uppercase: true,
    trim: true,
    index: true,
  },
  batchId: { type: String, required: true, index: true },
  sourceFileName: { type: String, default: '' },
  sourceFormat: {
    type: String,
    enum: ['xml', 'csv', 'xlsx', 'json'],
    default: 'xml',
  },
  voucherType: {
    type: String,
    enum: ['SALES', 'PURCHASE', 'SALES_RETURN', 'RECEIPT', 'PAYMENT', 'STOCK_ADJUSTMENT', 'MASTER'],
    required: true,
    index: true,
  },
  invoiceNo: { type: String, required: true, trim: true },
  financialYear: { type: String, required: true, trim: true },
  voucherDate: { type: Date },

  // Deterministic SHA256(distributorId|voucherType|invoiceNo|fy)
  syncKey: { type: String, required: true, unique: true },
  // Deterministic SHA256(canonicalPayload)
  payloadHash: { type: String, required: true },

  status: {
    type: String,
    enum: [
      'COMMITTED',
      'DUPLICATE_SKIPPED',
      'QUARANTINED_MAPPING',
      'QUARANTINED_STOCK',
      'CONFLICT_MODIFIED',
      'FAILED',
    ],
    required: true,
    index: true,
  },

  roundOffAmount: { type: Number, default: 0 },
  totalAmount: { type: Number, default: 0 },

  normalizedVoucher: { type: mongoose.Schema.Types.Mixed },
  pendingPayload: { type: mongoose.Schema.Types.Mixed },
  pendingPayloadHash: { type: String, default: '' },
  conflictDiff: { type: mongoose.Schema.Types.Mixed },

  missingMappings: { type: [MissingMappingSchema], default: [] },
  stockShortfalls: { type: [StockShortfallSchema], default: [] },

  erpRefs: {
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order' },
    purchaseOrderId: { type: mongoose.Schema.Types.ObjectId, ref: 'PurchaseOrder' },
    collectionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Collection' },
  },

  errorMessage: { type: String, default: '' },
  syncedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  connectorKeyId: { type: mongoose.Schema.Types.ObjectId, ref: 'VyaparConnectorKey' },
  replayedAt: { type: Date },
  resolvedAt: { type: Date },
  resolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

VyaparSyncLogSchema.index({ distributorId: 1, status: 1, createdAt: -1 });
VyaparSyncLogSchema.index({ batchId: 1, createdAt: -1 });
VyaparSyncLogSchema.index({ voucherType: 1, createdAt: -1 });

module.exports = mongoose.model('VyaparSyncLog', VyaparSyncLogSchema);
