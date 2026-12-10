const ReturnRequest = require('../models/ReturnRequest');
const Retailer = require('../models/Retailer');
const {
  getSafeStringParam,
  getPaginationParams,
  escapeRegex,
} = require('../utils/sanitizeQuery');
const {
  createReturnRequestAtomic,
  inspectReturnAtomic,
  approveReturnAndIssueCreditNoteAtomic,
  rejectReturnAtomic,
} = require('../services/wmsService');

const ALLOWED_STATUSES = ['REQUESTED', 'INSPECTED', 'APPROVED', 'REJECTED', 'SETTLED'];

// GET /api/returns (Salesman scoped to own retailers, Warehouse, Manager, Boss, Admin)
exports.listReturns = async (req, res, next) => {
  try {
    const { page, limit, skip } = getPaginationParams(req, 50, 200);
    const status = getSafeStringParam(req, 'status');
    const retailerId = getSafeStringParam(req, 'retailer');
    const search = getSafeStringParam(req, 'search');

    const filter = {};
    if (status && ALLOWED_STATUSES.includes(status)) filter.status = status;
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i');
      filter.$or = [{ rmaNumber: rx }, { creditNoteNumber: rx }];
    }

    if (req.user?.role === 'Salesman') {
      const userId = req.user._id || req.user.id;
      const ownRetailers = await Retailer.find({ assignedSalesman: userId }).select('_id').lean();
      const ownIds = ownRetailers.map((r) => r._id);

      if (retailerId) {
        const ownsTarget = ownIds.some((id) => String(id) === String(retailerId));
        if (!ownsTarget) {
          return res.status(403).json({
            success: false,
            message: 'Not authorized to view RMAs for this retailer',
          });
        }
        filter.retailer = retailerId;
      } else {
        filter.retailer = { $in: ownIds };
      }
    } else if (retailerId) {
      filter.retailer = retailerId;
    }

    const [items, total] = await Promise.all([
      ReturnRequest.find(filter)
        .populate('order', '_id status netPayable createdAt')
        .populate('retailer', 'shopName ownerName pricingTier outstandingBalance')
        .populate('salesman', 'username role')
        .populate('warehouse', 'code name')
        .populate('items.product', 'sku name basePrice trackingMode')
        .populate('inspectedBy', 'username role')
        .populate('approvedBy', 'username role')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      ReturnRequest.countDocuments(filter),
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

// POST /api/returns (Salesman with IDOR check, Manager, Boss, Admin)
exports.createReturn = async (req, res, next) => {
  try {
    const body = req.body || {};
    const rma = await createReturnRequestAtomic({
      orderId: body.order || body.orderId,
      retailerId: body.retailer || body.retailerId,
      warehouseId: body.warehouse || body.warehouseId || null,
      items: body.items,
      notes: body.notes || '',
      actorId: req.user._id || req.user.id,
      actorRole: req.user.role,
    });
    return res.status(201).json({ success: true, data: rma });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    return next(err);
  }
};

// PUT /api/returns/:id/inspect (Warehouse, Manager, Boss, Admin)
exports.inspectReturn = async (req, res, next) => {
  try {
    const body = req.body || {};
    const updated = await inspectReturnAtomic({
      returnId: req.params.id,
      items: body.items || [],
      warehouseId: body.warehouse || body.warehouseId || null,
      inspectionNotes: body.inspectionNotes || '',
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

// POST /api/returns/:id/approve (Manager, Boss, Admin)
exports.approveReturn = async (req, res, next) => {
  try {
    const body = req.body || {};
    const settled = await approveReturnAndIssueCreditNoteAtomic({
      returnId: req.params.id,
      approvalNotes: body.approvalNotes || '',
      actorId: req.user._id || req.user.id,
      ipAddress: req.ip || '',
    });
    return res.json({
      success: true,
      message: `Credit Note ${settled.creditNoteNumber} issued for ₹${settled.creditNoteAmount}`,
      data: settled,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    return next(err);
  }
};

// POST /api/returns/:id/reject (Manager, Boss, Admin)
exports.rejectReturn = async (req, res, next) => {
  try {
    const body = req.body || {};
    const rejected = await rejectReturnAtomic({
      returnId: req.params.id,
      rejectionReason: body.rejectionReason || '',
      actorId: req.user._id || req.user.id,
      ipAddress: req.ip || '',
    });
    return res.json({ success: true, data: rejected });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    return next(err);
  }
};
