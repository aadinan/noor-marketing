const TradeScheme = require('../models/TradeScheme');
const Retailer = require('../models/Retailer');
const AuditLog = require('../models/AuditLog');
const {
  getSafeStringParam,
  getPaginationParams,
  escapeRegex,
} = require('../utils/sanitizeQuery');
const { aggregateOrderItems } = require('../services/orderService');
const {
  VALID_PRICING_TIERS,
  isWithinValidityWindow,
  isRetailerEligibleForScheme,
  evaluateCartPricingAndSchemes,
} = require('../services/pricingAndSchemeService');

const ALLOWED_SCHEME_TYPES = ['SLAB_DISCOUNT', 'VOLUME_DISCOUNT', 'BUY_X_GET_Y', 'PROMO_CODE'];
const ALLOWED_DISCOUNT_TYPES = ['PERCENT', 'FLAT'];

function assertSalesmanOwnsRetailer(req, retailer) {
  if (req.user?.role !== 'Salesman') return true;
  const userId = String(req.user._id || req.user.id || '');
  const assigned = retailer?.assignedSalesman ? String(retailer.assignedSalesman._id || retailer.assignedSalesman) : '';
  return Boolean(assigned && assigned === userId);
}

function sanitizeSlabs(rawSlabs) {
  if (!Array.isArray(rawSlabs)) return [];
  return rawSlabs
    .map((s) => ({
      minQty: Math.max(0, Number(s?.minQty || 0)),
      minOrderValue: Math.max(0, Number(s?.minOrderValue || 0)),
      discountValue: Math.max(0, Number(s?.discountValue || 0)),
    }))
    .filter((s) => Number.isFinite(s.discountValue) && s.discountValue > 0);
}

function sanitizeBuyXGetY(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const buyQty = Math.floor(Number(raw.buyQty || 0));
  const freeQty = Math.floor(Number(raw.freeQty || 0));
  if (buyQty < 1 || freeQty < 1) return null;
  return {
    triggerProduct: raw.triggerProduct || null,
    triggerCategory: String(raw.triggerCategory || '').trim(),
    buyQty,
    freeProduct: raw.freeProduct || null,
    freeQty,
    maxFreeQty: raw.maxFreeQty ? Math.max(1, Math.floor(Number(raw.maxFreeQty))) : null,
  };
}

function buildSchemeWhitelistPayload(body, { isCreate = false } = {}) {
  const payload = {};
  if (body.name !== undefined) payload.name = String(body.name).trim();
  if (body.description !== undefined) payload.description = String(body.description || '').trim();
  if (body.code !== undefined) {
    const cleaned = String(body.code || '').trim().toUpperCase();
    if (cleaned) payload.code = cleaned;
  }
  if (body.type !== undefined && ALLOWED_SCHEME_TYPES.includes(body.type)) {
    payload.type = body.type;
  }
  if (body.discountType !== undefined && ALLOWED_DISCOUNT_TYPES.includes(body.discountType)) {
    payload.discountType = body.discountType;
  }
  if (body.slabs !== undefined) payload.slabs = sanitizeSlabs(body.slabs);
  if (body.buyXGetY !== undefined) payload.buyXGetY = sanitizeBuyXGetY(body.buyXGetY);
  if (Array.isArray(body.applicableProducts)) payload.applicableProducts = body.applicableProducts.filter(Boolean);
  if (Array.isArray(body.applicableCategories)) {
    payload.applicableCategories = body.applicableCategories.map((c) => String(c).trim()).filter(Boolean);
  }
  if (Array.isArray(body.eligibleTiers)) {
    payload.eligibleTiers = body.eligibleTiers.filter((t) => VALID_PRICING_TIERS.includes(t));
  }
  if (Array.isArray(body.eligibleRetailers)) payload.eligibleRetailers = body.eligibleRetailers.filter(Boolean);
  if (Array.isArray(body.excludedRetailers)) payload.excludedRetailers = body.excludedRetailers.filter(Boolean);
  if (body.validFrom !== undefined) payload.validFrom = body.validFrom ? new Date(body.validFrom) : new Date();
  if (body.validTo !== undefined) payload.validTo = body.validTo ? new Date(body.validTo) : null;
  if (body.budgetCap !== undefined) {
    if (body.budgetCap === null || body.budgetCap === '') {
      payload.budgetCap = null;
    } else {
      const cap = Number(body.budgetCap);
      if (Number.isFinite(cap) && cap >= 0) payload.budgetCap = cap;
    }
  }
  if (body.isMandatory !== undefined) payload.isMandatory = Boolean(body.isMandatory);
  if (body.isActive !== undefined) payload.isActive = Boolean(body.isActive);
  else if (isCreate) payload.isActive = true;

  // Note: budgetUsed is NEVER writable via client body (only atomic order/cancel mutations)
  return payload;
}

// GET /api/schemes (Admin, Boss, Manager)
exports.listSchemes = async (req, res, next) => {
  try {
    const { page, limit, skip } = getPaginationParams(req, 50, 200);
    const type = getSafeStringParam(req, 'type');
    const isActiveParam = getSafeStringParam(req, 'isActive');
    const search = getSafeStringParam(req, 'search');

    const filter = {};
    if (type && ALLOWED_SCHEME_TYPES.includes(type)) filter.type = type;
    if (isActiveParam === 'true') filter.isActive = true;
    else if (isActiveParam === 'false') filter.isActive = false;
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i');
      filter.$or = [{ name: rx }, { code: rx }, { description: rx }];
    }

    const [items, total] = await Promise.all([
      TradeScheme.find(filter)
        .populate('buyXGetY.triggerProduct', 'sku name basePrice')
        .populate('buyXGetY.freeProduct', 'sku name basePrice')
        .populate('applicableProducts', 'sku name')
        .sort({ isActive: -1, createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      TradeScheme.countDocuments(filter),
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

// GET /api/schemes/active?retailerId=... (Salesman, Manager, Boss, Admin)
exports.getActiveSchemes = async (req, res, next) => {
  try {
    const retailerId = getSafeStringParam(req, 'retailerId');
    let retailer = null;

    if (retailerId) {
      retailer = await Retailer.findById(retailerId).lean();
      if (!retailer) {
        return res.status(404).json({ success: false, message: 'Retailer not found' });
      }
      // Guardrail 2: Salesman IDOR check
      if (!assertSalesmanOwnsRetailer(req, retailer)) {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to view schemes for this retailer',
        });
      }
    }

    const now = new Date();
    const allActive = await TradeScheme.find({ isActive: true })
      .populate('buyXGetY.triggerProduct', 'sku name basePrice')
      .populate('buyXGetY.freeProduct', 'sku name basePrice')
      .sort({ isMandatory: -1, createdAt: -1 })
      .limit(200)
      .lean();

    const filtered = allActive.filter((scheme) => {
      if (!isWithinValidityWindow(scheme, now)) return false;
      if (retailer) return isRetailerEligibleForScheme(scheme, retailer);
      return true;
    });

    return res.json({ success: true, data: filtered });
  } catch (err) {
    return next(err);
  }
};

// POST /api/schemes/evaluate (Salesman, Manager, Boss, Admin)
exports.evaluateCartSchemes = async (req, res, next) => {
  try {
    const { retailerId, items, paymentTerms = 'Credit', promoCode = '' } = req.body || {};
    if (!retailerId) {
      return res.status(400).json({ success: false, message: 'retailerId is required' });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, message: 'Cart items are required' });
    }

    const retailer = await Retailer.findById(retailerId).lean();
    if (!retailer) {
      return res.status(404).json({ success: false, message: 'Retailer not found' });
    }
    // Guardrail 2: Salesman IDOR check
    if (!assertSalesmanOwnsRetailer(req, retailer)) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to evaluate cart pricing for this retailer',
      });
    }

    const normalizedItems = aggregateOrderItems(items);
    const evalRes = await evaluateCartPricingAndSchemes({
      retailer,
      normalizedItems,
      paymentTerms: paymentTerms === 'Ready Cash' ? 'Ready Cash' : 'Credit',
      promoCode,
    });

    return res.json({
      success: true,
      data: {
        retailerId: retailer._id,
        pricingTier: retailer.pricingTier || 'Retailer',
        items: evalRes.pricedItems.map((it) => ({
          product: it.product,
          name: it.name,
          sku: it.sku,
          quantity: it.quantity,
          basePrice: it.basePrice,
          unitPrice: it.unitPrice,
          subTotal: it.subTotal,
          priceSource: it.priceSource,
          rateSheetApplied: it.rateSheetApplied,
          rateSheetName: it.rateSheetName,
        })),
        freeItems: evalRes.freeItems,
        appliedSchemes: evalRes.appliedSchemes,
        grossTotal: evalRes.grossTotal,
        schemeDiscountTotal: evalRes.schemeDiscountTotal,
        postSchemeSubtotal: evalRes.postSchemeSubtotal,
        readyCashDiscount: evalRes.readyCashDiscount,
        totalDiscount: evalRes.totalDiscount,
        netPayable: evalRes.netPayable,
        totalSchemeLiability: evalRes.totalSchemeLiability,
        promoCodeError: evalRes.promoCodeError,
        warnings: evalRes.warnings,
      },
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    return next(err);
  }
};

// POST /api/schemes (Admin, Boss, Manager)
exports.createScheme = async (req, res, next) => {
  try {
    const body = req.body || {};
    if (!body.name || !ALLOWED_SCHEME_TYPES.includes(body.type)) {
      return res.status(400).json({
        success: false,
        message: 'Scheme name and valid type (SLAB_DISCOUNT|VOLUME_DISCOUNT|BUY_X_GET_Y|PROMO_CODE) are required',
      });
    }
    if (body.type === 'PROMO_CODE' && !String(body.code || '').trim()) {
      return res.status(400).json({
        success: false,
        message: 'Promo code string is required for PROMO_CODE schemes',
      });
    }

    const payload = buildSchemeWhitelistPayload(body, { isCreate: true });
    payload.createdBy = req.user._id || req.user.id;

    const created = await TradeScheme.create(payload);
    await AuditLog.create({
      action: 'TRADE_SCHEME_CREATED',
      performedBy: req.user._id || req.user.id,
      targetId: String(created._id),
      details: { name: created.name, type: created.type, budgetCap: created.budgetCap },
      ipAddress: req.ip || '',
    });

    return res.status(201).json({ success: true, data: created });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ success: false, message: 'A trade scheme with this promo code already exists' });
    }
    return next(err);
  }
};

// PUT /api/schemes/:id (Admin, Boss, Manager)
exports.updateScheme = async (req, res, next) => {
  try {
    const updates = buildSchemeWhitelistPayload(req.body || {});
    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ success: false, message: 'No permitted fields provided for update' });
    }

    const updated = await TradeScheme.findByIdAndUpdate(
      req.params.id,
      { $set: updates },
      { new: true, runValidators: true }
    );
    if (!updated) {
      return res.status(404).json({ success: false, message: 'Trade scheme not found' });
    }

    return res.json({ success: true, data: updated });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ success: false, message: 'Duplicate promo code' });
    }
    return next(err);
  }
};

// DELETE /api/schemes/:id (Guardrail 3: Soft-delete sets isActive: false)
exports.deactivateScheme = async (req, res, next) => {
  try {
    const updated = await TradeScheme.findByIdAndUpdate(
      req.params.id,
      { $set: { isActive: false } },
      { new: true }
    );
    if (!updated) {
      return res.status(404).json({ success: false, message: 'Trade scheme not found' });
    }

    await AuditLog.create({
      action: 'TRADE_SCHEME_DEACTIVATED',
      performedBy: req.user._id || req.user.id,
      targetId: String(updated._id),
      details: { name: updated.name, budgetUsed: updated.budgetUsed },
      ipAddress: req.ip || '',
    });

    return res.json({
      success: true,
      message: 'Trade scheme deactivated (soft-deleted) to preserve historical order references.',
      data: updated,
    });
  } catch (err) {
    return next(err);
  }
};
