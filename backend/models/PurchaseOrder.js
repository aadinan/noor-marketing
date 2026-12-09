const mongoose = require('mongoose');

const PurchaseOrderSchema = new mongoose.Schema({
  poNumber: { type: String, required: true, unique: true }, // PO-2026-001
  supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', required: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // Your Warehouse Manager

  items: [{
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    orderedQty: { type: Number, required: true },
    receivedQty: { type: Number, default: 0 }, // Tracks partial delivery
    
    unitCost: { type: Number, required: true }, // Your buying price
    totalCost: { type: Number, required: true }
  }],

  totalAmount: { type: Number, required: true },
  roundOffAmount: { type: Number, default: 0 },
  source: { type: String, enum: ['ERP', 'VYAPAR'], default: 'ERP', index: true },
  externalVoucherRef: { type: String, trim: true },
  clientSyncId: { type: String, trim: true },
  
  status: { 
    type: String, 
    enum: ['DRAFT', 'ORDERED', 'PARTIALLY_RECEIVED', 'COMPLETED', 'CANCELLED'], 
    default: 'DRAFT' 
  },
  
  expectedDelivery: Date,
  receivedDate: Date

}, { timestamps: true });

PurchaseOrderSchema.index({ supplier: 1, status: 1, createdAt: -1 });
PurchaseOrderSchema.index({ status: 1, createdAt: -1 });
PurchaseOrderSchema.index({ clientSyncId: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('PurchaseOrder', PurchaseOrderSchema);