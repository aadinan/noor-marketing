const StockBatch = require('../models/StockBatch');
const Product = require('../models/Product');
const {
  getSafeStringParam,
  getSafeNumberParam,
  getPaginationParams,
  escapeRegex,
} = require('../utils/sanitizeQuery');
const {
  allocateBatchFEFO,
  calculateInventoryCOGS,
  inwardBatchAtomic,
  updateBatchStatusAtomic,
} = require('../services/wmsService');

const ALLOWED_STATUSES = ['ACTIVE', 'QUARANTINED', 'EXPIRED', 'DEPLETED'];
const MS_PER_DAY = 24 * 60 * 60 * 1000;

// GET /api/batches (Warehouse, Manager, Boss, Admin)
exports.listBatches = async (req, res, next) => {
  try {
    const { page, limit, skip } = getPaginationParams(req, 50, 200);
    const product = getSafeStringParam(req, 'product');
    const warehouse = getSafeStringParam(req, 'warehouse');
    const status = getSafeStringParam(req, 'status');
    const search = getSafeStringParam(req, 'search');

    const filter = {};
    if (product) filter.product = product;
    if (warehouse) filter.warehouse = warehouse;
    if (status && ALLOWED_STATUSES.includes(status)) filter.status = status;
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i');
      filter.$or = [{ batchNumber: rx }, { sourceRef: rx }];
    }

    const [items, total] = await Promise.all([
      StockBatch.find(filter)
        .populate('product', 'sku name brand trackingMode minShelfLifeDays valuationMethod basePrice')
        .populate('warehouse', 'code name isDefault')
        .sort({ expiryDate: 1, createdAt: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      StockBatch.countDocuments(filter),
    ]);

    return res.json({
      success: true,
      data: items,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
    });
  } catch (err) {
    return next(err);
  }
};

// GET /api/batches/near-expiry?days=90 (Warehouse, Manager, Boss, Admin)
exports.getNearExpiryBatches = async (req, res, next) => {
  try {
    const { page, limit, skip } = getPaginationParams(req, 50, 200);
    const days = Math.min(365, Math.max(1, Math.floor(getSafeNumberParam(req, 'days', 90))));
    const warehouse = getSafeStringParam(req, 'warehouse');

    const now = new Date();
    const horizon = new Date(now.getTime() + days * MS_PER_DAY);

    const filter = {
      status: { $in: ['ACTIVE', 'EXPIRED'] },
      qtyAvailable: { $gt: 0 },
      expiryDate: { $ne: null, $lte: horizon },
    };
    if (warehouse) filter.warehouse = warehouse;

    const [items, total] = await Promise.all([
      StockBatch.find(filter)
        .populate('product', 'sku name brand trackingMode minShelfLifeDays')
        .populate('warehouse', 'code name')
        .sort({ expiryDate: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      StockBatch.countDocuments(filter),
    ]);

    return res.json({
      success: true,
      daysWindow: days,
      data: items,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
    });
  } catch (err) {
    return next(err);
  }
};

// POST /api/batches/fefo-preview (Warehouse, Manager, Boss, Admin)
exports.previewFEFOAllocation = async (req, res, next) => {
  try {
    const { productId, warehouseId = null, quantity } = req.body || {};
    const qty = Math.floor(Number(quantity));
    if (!productId || !Number.isFinite(qty) || qty < 1) {
      return res.status(400).json({ success: false, message: 'productId and positive quantity are required' });
    }

    const product = await Product.findById(productId).lean();
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const filter = { product: product._id, status: 'ACTIVE', qtyAvailable: { $gt: 0 } };
    if (warehouseId) filter.warehouse = warehouseId;

    const batches = await StockBatch.find(filter)
      .populate('warehouse', 'code name')
      .sort({ expiryDate: 1, createdAt: 1 })
      .lean();

    const fefo = allocateBatchFEFO({
      batches,
      requiredQty: qty,
      minShelfLifeDays: product.minShelfLifeDays || 0,
    });
    const cogs = calculateInventoryCOGS({
      method: product.valuationMethod || 'FIFO',
      layers: batches,
      qtyOut: Math.min(qty, fefo.allocatedQty),
    });

    return res.json({
      success: true,
      data: {
        productId: product._id,
        sku: product.sku,
        name: product.name,
        trackingMode: product.trackingMode || 'NONE',
        minShelfLifeDays: product.minShelfLifeDays || 0,
        valuationMethod: product.valuationMethod || 'FIFO',
        fefo,
        cogs,
      },
    });
  } catch (err) {
    return next(err);
  }
};

// POST /api/batches (Warehouse, Manager, Boss, Admin) — Inward new/existing batch
exports.inwardBatch = async (req, res, next) => {
  try {
    const body = req.body || {};
    const batch = await inwardBatchAtomic({
      productId: body.productId || body.product,
      warehouseId: body.warehouseId || body.warehouse || null,
      batchNumber: body.batchNumber,
      serialNumbers: body.serialNumbers || [],
      mfgDate: body.mfgDate || null,
      expiryDate: body.expiryDate || null,
      unitCost: body.unitCost,
      quantity: body.quantity ?? body.qtyAvailable,
      sourceRef: body.sourceRef || '',
      notes: body.notes || '',
      actorId: req.user._id || req.user.id,
      ipAddress: req.ip || '',
    });

    return res.status(201).json({ success: true, data: batch });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    return next(err);
  }
};

// PATCH /api/batches/:id/status (Warehouse, Manager, Boss, Admin)
exports.updateBatchStatus = async (req, res, next) => {
  try {
    const { status, reason = '' } = req.body || {};
    const updated = await updateBatchStatusAtomic({
      batchId: req.params.id,
      nextStatus: status,
      reason,
      actorId: req.user._id || req.user.id,
      ipAddress: req.ip || '',
    });
    return res.json({ success: true, data: updated });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    return next(err);
  }
};
