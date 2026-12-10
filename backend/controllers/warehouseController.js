const Warehouse = require('../models/Warehouse');
const AuditLog = require('../models/AuditLog');
const {
  getSafeStringParam,
  getPaginationParams,
  escapeRegex,
} = require('../utils/sanitizeQuery');
const { ensureDefaultWarehouse } = require('../services/wmsService');

// GET /api/warehouses (All authenticated roles)
exports.listWarehouses = async (req, res, next) => {
  try {
    const { page, limit, skip } = getPaginationParams(req, 50, 200);
    const isActiveParam = getSafeStringParam(req, 'isActive');
    const search = getSafeStringParam(req, 'search');

    // Lazily ensure default MAIN warehouse exists when listing all/active warehouses
    const existingCount = await Warehouse.countDocuments({});
    if (existingCount === 0) {
      await ensureDefaultWarehouse(null, req.user?._id || null);
    }

    const filter = {};
    if (isActiveParam === 'true') filter.isActive = true;
    else if (isActiveParam === 'false') filter.isActive = false;
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i');
      filter.$or = [{ code: rx }, { name: rx }, { 'address.city': rx }];
    }

    const [items, total] = await Promise.all([
      Warehouse.find(filter)
        .sort({ isDefault: -1, isActive: -1, name: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Warehouse.countDocuments(filter),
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

// POST /api/warehouses (Admin, Boss, Manager)
exports.createWarehouse = async (req, res, next) => {
  try {
    const body = req.body || {};
    const code = String(body.code || '').trim().toUpperCase();
    const name = String(body.name || '').trim();
    if (!code || !name) {
      return res.status(400).json({ success: false, message: 'Warehouse code and name are required' });
    }

    const isDefault = Boolean(body.isDefault);
    if (isDefault) {
      await Warehouse.updateMany({ isDefault: true }, { $set: { isDefault: false } });
    }

    const created = await Warehouse.create({
      code,
      name,
      address: {
        line1: String(body.address?.line1 || '').trim(),
        city: String(body.address?.city || '').trim(),
        state: String(body.address?.state || '').trim(),
        pincode: String(body.address?.pincode || '').trim(),
      },
      isDefault,
      isActive: body.isActive !== undefined ? Boolean(body.isActive) : true,
      createdBy: req.user._id || req.user.id,
    });

    await AuditLog.create({
      action: 'WAREHOUSE_CREATED',
      actor: req.user._id || req.user.id,
      targetModel: 'Warehouse',
      targetId: created._id,
      details: { code: created.code, name: created.name, isDefault: created.isDefault },
      ipAddress: req.ip || '',
    });

    return res.status(201).json({ success: true, data: created });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ success: false, message: 'A warehouse with this code already exists' });
    }
    return next(err);
  }
};

// PUT /api/warehouses/:id (Admin, Boss, Manager)
exports.updateWarehouse = async (req, res, next) => {
  try {
    const body = req.body || {};
    const updates = {};
    if (body.name !== undefined) updates.name = String(body.name).trim();
    if (body.address && typeof body.address === 'object') {
      updates.address = {
        line1: String(body.address.line1 || '').trim(),
        city: String(body.address.city || '').trim(),
        state: String(body.address.state || '').trim(),
        pincode: String(body.address.pincode || '').trim(),
      };
    }
    if (body.isActive !== undefined) updates.isActive = Boolean(body.isActive);
    if (body.isDefault === true) {
      await Warehouse.updateMany({ _id: { $ne: req.params.id }, isDefault: true }, { $set: { isDefault: false } });
      updates.isDefault = true;
      updates.isActive = true;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ success: false, message: 'No permitted warehouse fields provided' });
    }

    const updated = await Warehouse.findByIdAndUpdate(
      req.params.id,
      { $set: updates },
      { new: true, runValidators: true }
    );
    if (!updated) {
      return res.status(404).json({ success: false, message: 'Warehouse not found' });
    }

    return res.json({ success: true, data: updated });
  } catch (err) {
    return next(err);
  }
};

// DELETE /api/warehouses/:id (Admin, Boss, Manager) — Soft-delete only
exports.deleteWarehouse = async (req, res, next) => {
  try {
    const existing = await Warehouse.findById(req.params.id).lean();
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Warehouse not found' });
    }
    if (existing.isDefault) {
      return res.status(400).json({
        success: false,
        message: 'Cannot deactivate the default warehouse. Assign another default warehouse first.',
      });
    }

    const updated = await Warehouse.findByIdAndUpdate(
      req.params.id,
      { $set: { isActive: false } },
      { new: true }
    );

    await AuditLog.create({
      action: 'WAREHOUSE_DEACTIVATED',
      actor: req.user._id || req.user.id,
      targetModel: 'Warehouse',
      targetId: updated._id,
      details: { code: updated.code, name: updated.name },
      ipAddress: req.ip || '',
    });

    return res.json({ success: true, message: 'Warehouse deactivated', data: updated });
  } catch (err) {
    return next(err);
  }
};
