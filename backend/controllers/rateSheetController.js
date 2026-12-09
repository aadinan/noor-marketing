const RateSheet = require('../models/RateSheet');
const Retailer = require('../models/Retailer');
const Product = require('../models/Product');
const AuditLog = require('../models/AuditLog');
const {
  getSafeStringParam,
  getSafeNumberParam,
  getPaginationParams,
  escapeRegex,
} = require('../utils/sanitizeQuery');
const {
  resolveEffectiveUnitPrice,
  round2,
} = require('../services/pricingAndSchemeService');

const ALLOWED_TIERS = ['Super Stockist', 'Distributor', 'Wholesaler', 'Retailer', 'Custom'];

function sanitizeRateSheetItems(rawItems) {
  if (!Array.isArray(rawItems)) return [];
  const cleaned = [];
  for (const item of rawItems) {
    const product = item?.product?._id || item?.product;
    const customPrice = Number(item?.customPrice);
    const minQty = Math.max(1, Math.floor(Number(item?.minQty || 1)));
    if (!product || !Number.isFinite(customPrice) || customPrice < 0) continue;
    cleaned.push({
      product,
      customPrice: round2(customPrice),
      minQty,
    });
  }
  return cleaned;
}

function assertSalesmanOwnsRetailer(req, retailer) {
  if (req.user?.role !== 'Salesman') return true;
  const userId = String(req.user._id || req.user.id || '');
  const assigned = retailer?.assignedSalesman ? String(retailer.assignedSalesman._id || retailer.assignedSalesman) : '';
  return Boolean(assigned && assigned === userId);
}

// GET /api/rate-sheets
exports.listRateSheets = async (req, res, next) => {
  try {
    const { page, limit, skip } = getPaginationParams(req, 50, 200);
    const tier = getSafeStringParam(req, 'tier');
    const isActiveParam = getSafeStringParam(req, 'isActive');
    const search = getSafeStringParam(req, 'search');

    const filter = {};
    if (tier && ALLOWED_TIERS.includes(tier)) filter.tier = tier;
    if (isActiveParam === 'true') filter.isActive = true;
    else if (isActiveParam === 'false') filter.isActive = false;
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i');
      filter.$or = [{ name: rx }, { code: rx }];
    }

    const [items, total] = await Promise.all([
      RateSheet.find(filter)
        .populate('retailerId', 'shopName pricingTier')
        .populate('items.product', 'sku name basePrice mrp')
        .sort({ isActive: -1, updatedAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      RateSheet.countDocuments(filter),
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

// GET /api/rate-sheets/resolve?retailerId=...&productId=...&qty=1
exports.resolvePrice = async (req, res, next) => {
  try {
    const retailerId = getSafeStringParam(req, 'retailerId');
    const productId = getSafeStringParam(req, 'productId');
    const qty = Math.max(1, Number(getSafeNumberParam(req, 'qty', 1)));

    if (!retailerId || !productId) {
      return res.status(400).json({
        success: false,
        message: 'retailerId and productId query parameters are required',
      });
    }

    const [retailer, product] = await Promise.all([
      Retailer.findById(retailerId).lean(),
      Product.findById(productId).lean(),
    ]);

    if (!retailer) {
      return res.status(404).json({ success: false, message: 'Retailer not found' });
    }
    if (!assertSalesmanOwnsRetailer(req, retailer)) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to resolve pricing for this retailer',
      });
    }
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const orClauses = [{ tier: retailer.pricingTier || 'Retailer', retailerId: null }, { retailerId: retailer._id }];
    if (retailer.rateSheetId) orClauses.push({ _id: retailer.rateSheetId });

    const sheets = await RateSheet.find({ isActive: true, $or: orClauses }).lean();
    const resolved = resolveEffectiveUnitPrice(product, retailer, qty, sheets, new Date());

    return res.json({
      success: true,
      data: {
        retailerId: retailer._id,
        pricingTier: retailer.pricingTier || 'Retailer',
        productId: product._id,
        sku: product.sku,
        basePrice: round2(product.basePrice),
        qty,
        ...resolved,
      },
    });
  } catch (err) {
    return next(err);
  }
};

// POST /api/rate-sheets (Admin, Boss, Manager)
exports.createRateSheet = async (req, res, next) => {
  try {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    if (!name) {
      return res.status(400).json({ success: false, message: 'Rate sheet name is required' });
    }

    const tier = ALLOWED_TIERS.includes(body.tier) ? body.tier : 'Retailer';
    const items = sanitizeRateSheetItems(body.items);

    const doc = {
      name,
      tier,
      retailerId: body.retailerId || null,
      validFrom: body.validFrom ? new Date(body.validFrom) : new Date(),
      validTo: body.validTo ? new Date(body.validTo) : null,
      items,
      isActive: body.isActive !== undefined ? Boolean(body.isActive) : true,
      createdBy: req.user._id || req.user.id,
    };
    if (body.code && String(body.code).trim()) {
      doc.code = String(body.code).trim().toUpperCase();
    }

    const created = await RateSheet.create(doc);
    await AuditLog.create({
      action: 'RATE_SHEET_CREATED',
      performedBy: req.user._id || req.user.id,
      targetId: String(created._id),
      details: { name: created.name, tier: created.tier, itemCount: items.length },
      ipAddress: req.ip || '',
    });

    return res.status(201).json({ success: true, data: created });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ success: false, message: 'A rate sheet with this code already exists' });
    }
    return next(err);
  }
};

// PUT /api/rate-sheets/:id (Admin, Boss, Manager)
exports.updateRateSheet = async (req, res, next) => {
  try {
    const body = req.body || {};
    const updates = {};
    if (body.name !== undefined) updates.name = String(body.name).trim();
    if (body.code !== undefined) {
      const cleanedCode = String(body.code || '').trim().toUpperCase();
      if (cleanedCode) updates.code = cleanedCode;
    }
    if (body.tier !== undefined && ALLOWED_TIERS.includes(body.tier)) updates.tier = body.tier;
    if (body.retailerId !== undefined) updates.retailerId = body.retailerId || null;
    if (body.validFrom !== undefined) updates.validFrom = body.validFrom ? new Date(body.validFrom) : new Date();
    if (body.validTo !== undefined) updates.validTo = body.validTo ? new Date(body.validTo) : null;
    if (body.items !== undefined) updates.items = sanitizeRateSheetItems(body.items);
    if (body.isActive !== undefined) updates.isActive = Boolean(body.isActive);

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ success: false, message: 'No permitted fields provided for update' });
    }

    const updated = await RateSheet.findByIdAndUpdate(
      req.params.id,
      { $set: updates },
      { new: true, runValidators: true }
    );
    if (!updated) {
      return res.status(404).json({ success: false, message: 'Rate sheet not found' });
    }

    return res.json({ success: true, data: updated });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ success: false, message: 'Duplicate rate sheet code' });
    }
    return next(err);
  }
};

// DELETE /api/rate-sheets/:id (Guardrail 3: Soft-delete sets isActive: false)
exports.deactivateRateSheet = async (req, res, next) => {
  try {
    const updated = await RateSheet.findByIdAndUpdate(
      req.params.id,
      { $set: { isActive: false } },
      { new: true }
    );
    if (!updated) {
      return res.status(404).json({ success: false, message: 'Rate sheet not found' });
    }

    await AuditLog.create({
      action: 'RATE_SHEET_DEACTIVATED',
      performedBy: req.user._id || req.user.id,
      targetId: String(updated._id),
      details: { name: updated.name },
      ipAddress: req.ip || '',
    });

    return res.json({
      success: true,
      message: 'Rate sheet deactivated (soft-deleted) to preserve historical references.',
      data: updated,
    });
  } catch (err) {
    return next(err);
  }
};
