const StockTransfer = require('../models/StockTransfer');
const {
  getSafeStringParam,
  getPaginationParams,
  escapeRegex,
} = require('../utils/sanitizeQuery');
const {
  createTransferAtomic,
  dispatchTransferAtomic,
  receiveTransferAtomic,
  cancelTransferAtomic,
} = require('../services/wmsService');

const ALLOWED_STATUSES = ['DRAFT', 'IN_TRANSIT', 'RECEIVED', 'CANCELLED'];

// GET /api/transfers (Warehouse, Manager, Boss, Admin)
exports.listTransfers = async (req, res, next) => {
  try {
    const { page, limit, skip } = getPaginationParams(req, 50, 200);
    const status = getSafeStringParam(req, 'status');
    const warehouse = getSafeStringParam(req, 'warehouse');
    const search = getSafeStringParam(req, 'search');

    const filter = {};
    if (status && ALLOWED_STATUSES.includes(status)) filter.status = status;
    if (warehouse) {
      filter.$or = [{ fromWarehouse: warehouse }, { toWarehouse: warehouse }];
    }
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i');
      filter.transferNumber = rx;
    }

    const [items, total] = await Promise.all([
      StockTransfer.find(filter)
        .populate('fromWarehouse', 'code name')
        .populate('toWarehouse', 'code name')
        .populate('items.product', 'sku name trackingMode')
        .populate('items.batchId', 'batchNumber expiryDate qtyAvailable')
        .populate('createdBy', 'username role')
        .populate('dispatchedBy', 'username role')
        .populate('receivedBy', 'username role')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      StockTransfer.countDocuments(filter),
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

// POST /api/transfers (Warehouse, Manager, Boss, Admin)
exports.createTransfer = async (req, res, next) => {
  try {
    const body = req.body || {};
    const transfer = await createTransferAtomic({
      fromWarehouseId: body.fromWarehouse,
      toWarehouseId: body.toWarehouse,
      items: body.items,
      notes: body.notes || '',
      actorId: req.user._id || req.user.id,
    });
    return res.status(201).json({ success: true, data: transfer });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    return next(err);
  }
};

// POST /api/transfers/:id/dispatch (Warehouse, Manager, Boss, Admin)
exports.dispatchTransfer = async (req, res, next) => {
  try {
    const transfer = await dispatchTransferAtomic({
      transferId: req.params.id,
      actorId: req.user._id || req.user.id,
      ipAddress: req.ip || '',
    });
    return res.json({ success: true, data: transfer });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    return next(err);
  }
};

// POST /api/transfers/:id/receive (Warehouse, Manager, Boss, Admin)
exports.receiveTransfer = async (req, res, next) => {
  try {
    const transfer = await receiveTransferAtomic({
      transferId: req.params.id,
      actorId: req.user._id || req.user.id,
      ipAddress: req.ip || '',
    });
    return res.json({ success: true, data: transfer });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    return next(err);
  }
};

// POST /api/transfers/:id/cancel (Warehouse, Manager, Boss, Admin)
exports.cancelTransfer = async (req, res, next) => {
  try {
    const transfer = await cancelTransferAtomic({
      transferId: req.params.id,
      actorId: req.user._id || req.user.id,
      ipAddress: req.ip || '',
    });
    return res.json({ success: true, data: transfer });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    return next(err);
  }
};
