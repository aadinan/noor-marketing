const Retailer = require('../models/Retailer');
const Product = require('../models/Product');
const RateSheet = require('../models/RateSheet');
const TradeScheme = require('../models/TradeScheme');
const Order = require('../models/Order');
const Collection = require('../models/Collection');
const LoyaltyLedger = require('../models/LoyaltyLedger');
const { createOrderAtomic } = require('../services/orderService');
const {
  resolveEffectiveUnitPrice,
  isWithinValidityWindow,
  isRetailerEligibleForScheme,
} = require('../services/pricingAndSchemeService');
const {
  buildInvoiceData,
  formatThermalReceipt,
  formatWhatsAppInvoiceText,
} = require('../utils/invoiceGenerator');
const { buildWhatsAppDeepLink } = require('../utils/whatsappClient');
const {
  getSafeStringParam,
  getPaginationParams,
  escapeRegex,
} = require('../utils/sanitizeQuery');

function getPortalRetailerId(req) {
  return req.user?.retailerId?._id || req.user?.retailerId || null;
}

async function loadAuthenticatedRetailer(req, res) {
  const retailerId = getPortalRetailerId(req);
  if (!retailerId) {
    res.status(403).json({
      success: false,
      message: 'No linked Retailer account assigned to this portal login.',
    });
    return null;
  }

  const retailer = await Retailer.findById(retailerId)
    .select(
      'shopName ownerName phoneNumber gstNumber address pricingTier rateSheetId outstandingBalance creditLimit creditTermsDays loyaltyPoints creditFrozen freezeReason assignedSalesman isActive'
    )
    .lean();

  if (!retailer || retailer.isActive === false) {
    res.status(403).json({
      success: false,
      message: 'Linked Retailer account is inactive or unavailable.',
    });
    return null;
  }

  return retailer;
}

function extractClientSyncId(req) {
  const raw = req.body?.clientSyncId || req.headers?.['idempotency-key'];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 128) : null;
}

// @desc    B2B Retailer Portal Dashboard (strictly self-only)
// @route   GET /api/portal/dashboard
exports.getPortalDashboard = async (req, res) => {
  try {
    const retailer = await loadAuthenticatedRetailer(req, res);
    if (!retailer) return;

    const orders = await Order.find({ retailer: retailer._id })
      .select('status netPayable createdAt')
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();

    let pendingOrders = 0;
    let inTransitOrders = 0;
    let deliveredOrders = 0;
    let totalOrderSpend = 0;

    for (const o of orders) {
      if (o.status === 'Pending' || o.status === 'Processing' || o.status === 'Packed') pendingOrders += 1;
      else if (o.status === 'Out for Delivery') inTransitOrders += 1;
      else if (o.status === 'Delivered') deliveredOrders += 1;
      if (o.status !== 'Cancelled') {
        totalOrderSpend += Number(o.netPayable || 0);
      }
    }

    res.json({
      success: true,
      retailer,
      summary: {
        totalOrders: orders.length,
        pendingOrders,
        inTransitOrders,
        deliveredOrders,
        totalOrderSpend: Math.round(totalOrderSpend * 100) / 100,
        outstandingBalance: Number(retailer.outstandingBalance || 0),
        creditLimit: Number(retailer.creditLimit || 0),
        availableCredit: Math.max(0, Number(retailer.creditLimit || 0) - Number(retailer.outstandingBalance || 0)),
        loyaltyPoints: Number(retailer.loyaltyPoints || 0),
      },
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// @desc    B2B Retailer Personalized Catalog (resolved rate-sheet pricing)
// @route   GET /api/portal/catalog
exports.getPortalCatalog = async (req, res) => {
  try {
    const retailer = await loadAuthenticatedRetailer(req, res);
    if (!retailer) return;

    const keyword = getSafeStringParam(req, 'keyword');
    const category = getSafeStringParam(req, 'category');
    const { limit, skip } = getPaginationParams(req, 100, 200);

    const filter = { isActive: { $ne: false } };
    if (category && category !== 'ALL') {
      filter.category = category;
    }
    if (keyword) {
      const safe = escapeRegex(keyword);
      filter.$or = [
        { name: { $regex: safe, $options: 'i' } },
        { sku: { $regex: safe, $options: 'i' } },
        { brand: { $regex: safe, $options: 'i' } },
      ];
    }

    const now = new Date();
    const [products, rateSheets] = await Promise.all([
      Product.find(filter)
        .select('name sku hsnCode brand category basePrice mrp inventory.stockCount isActive')
        .sort({ name: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      RateSheet.find({
        isActive: true,
        validFrom: { $lte: now },
        $or: [{ validTo: null }, { validTo: { $gte: now } }],
      }).lean(),
    ]);

    const pricedCatalog = products.map((prod) => {
      const resolved = resolveEffectiveUnitPrice(prod, retailer, 1, rateSheets, now);
      return {
        _id: prod._id,
        name: prod.name,
        sku: prod.sku,
        hsnCode: prod.hsnCode || '8544',
        brand: prod.brand,
        category: prod.category,
        basePrice: Number(prod.basePrice || 0),
        mrp: Number(prod.mrp || 0),
        effectivePrice: resolved.unitPrice,
        priceSource: resolved.source,
        inStock: Number(prod.inventory?.stockCount || 0) > 0,
        stockCount: Number(prod.inventory?.stockCount || 0),
      };
    });

    res.json({ success: true, data: pricedCatalog });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// @desc    Active Trade Schemes eligible for the authenticated Retailer
// @route   GET /api/portal/schemes
exports.getPortalSchemes = async (req, res) => {
  try {
    const retailer = await loadAuthenticatedRetailer(req, res);
    if (!retailer) return;

    const { limit } = getPaginationParams(req, 50, 200);
    const now = new Date();
    const schemes = await TradeScheme.find({
      isActive: true,
      validFrom: { $lte: now },
      $or: [{ validTo: null }, { validTo: { $gte: now } }],
    })
      .populate('buyXGetY.triggerProduct', 'name sku')
      .populate('buyXGetY.freeProduct', 'name sku')
      .sort({ validTo: 1, createdAt: -1 })
      .limit(limit)
      .lean();

    const eligible = schemes.filter(
      (s) => isWithinValidityWindow(s, now) && isRetailerEligibleForScheme(s, retailer)
    );

    res.json({ success: true, data: eligible });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// @desc    List self-only orders for the authenticated Retailer
// @route   GET /api/portal/orders
exports.getPortalOrders = async (req, res) => {
  try {
    const retailer = await loadAuthenticatedRetailer(req, res);
    if (!retailer) return;

    const status = getSafeStringParam(req, 'status');
    const { limit, skip } = getPaginationParams(req, 50, 200);

    const query = { retailer: retailer._id };
    if (status && status !== 'ALL') {
      query.status = status;
    }

    const orders = await Order.find(query)
      .populate('items.product', 'name sku hsnCode')
      .populate('salesman', 'username')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    res.json({ success: true, data: orders });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// @desc    Place self-service B2B Order (strictly scoped to req.user.retailerId)
// @route   POST /api/portal/orders
exports.createPortalOrder = async (req, res) => {
  const clientSyncId = extractClientSyncId(req);

  try {
    const retailer = await loadAuthenticatedRetailer(req, res);
    if (!retailer) return;

    const { items, paymentTerms, promoCode, deliveryInfo } = req.body || {};
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, message: 'Order items are required.' });
    }

    if (clientSyncId) {
      const existingOrder = await Order.findOne({ clientSyncId }).lean();
      if (existingOrder) {
        if (String(existingOrder.retailer) !== String(retailer._id)) {
          return res.status(409).json({
            success: false,
            message: 'Idempotency key belongs to another account.',
          });
        }
        return res.status(200).json({
          success: true,
          duplicate: true,
          requiresCreditApproval: existingOrder.status === 'Pending',
          message: 'Portal order already synced (idempotent replay).',
          order: existingOrder,
        });
      }
    }

    // Force retailerId from authenticated user; ignore any spoofed retailerId in req.body
    const { order, isOverLimit, warnings = [] } = await createOrderAtomic({
      retailerId: retailer._id,
      salesmanId: retailer.assignedSalesman || req.user._id || req.user.id,
      actorId: req.user._id || req.user.id,
      items,
      deliveryInfo: deliveryInfo && typeof deliveryInfo === 'object' ? deliveryInfo : undefined,
      paymentTerms: paymentTerms === 'Ready Cash' ? 'Ready Cash' : 'Credit',
      promoCode: typeof promoCode === 'string' ? promoCode : '',
      clientSyncId,
      ipAddress: req.ip,
      sourceReason: 'B2B Portal Order',
    });

    res.status(201).json({
      success: true,
      duplicate: false,
      requiresCreditApproval: isOverLimit,
      message: isOverLimit
        ? 'Portal order placed and queued for Manager credit approval.'
        : 'Portal order placed and stock reserved.',
      warnings,
      order,
    });
  } catch (error) {
    if (error && error.code === 11000 && clientSyncId) {
      const existingOrder = await Order.findOne({ clientSyncId }).lean();
      if (existingOrder && String(existingOrder.retailer) === String(getPortalRetailerId(req))) {
        return res.status(200).json({
          success: true,
          duplicate: true,
          requiresCreditApproval: existingOrder.status === 'Pending',
          message: 'Portal order already synced (idempotent replay).',
          order: existingOrder,
        });
      }
    }
    res.status(error.statusCode || 400).json({ success: false, message: error.message });
  }
};

// @desc    Self-only GST Invoice & UPI QR for a specific Retailer Order (IDOR-protected)
// @route   GET /api/portal/orders/:id/invoice
exports.getPortalOrderInvoice = async (req, res) => {
  try {
    const retailer = await loadAuthenticatedRetailer(req, res);
    if (!retailer) return;

    const order = await Order.findById(req.params.id)
      .populate('retailer', 'shopName ownerName phoneNumber gstNumber address tagName')
      .populate('salesman', 'username role')
      .populate('items.product', 'name sku brand hsnCode')
      .lean();

    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    const orderRetailerId = String(order.retailer?._id || order.retailer || '');
    if (!orderRetailerId || orderRetailerId !== String(retailer._id)) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to access invoices belonging to another retailer.',
      });
    }

    const invoice = buildInvoiceData(order);
    const thermalReceipt = formatThermalReceipt(invoice);
    const whatsappMessage = formatWhatsAppInvoiceText(invoice);
    const whatsappUrl = buildWhatsAppDeepLink(invoice.customer.phoneNumber, whatsappMessage);

    res.json({
      success: true,
      invoice,
      thermalReceipt,
      whatsappMessage,
      whatsappUrl,
      whatsappSent: Boolean(order.whatsappSent),
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// @desc    Self-only Financial & Loyalty Ledger for the authenticated Retailer
// @route   GET /api/portal/ledger
exports.getPortalLedger = async (req, res) => {
  try {
    const retailer = await loadAuthenticatedRetailer(req, res);
    if (!retailer) return;

    const { limit, skip } = getPaginationParams(req, 50, 200);

    const [collections, loyaltyEntries] = await Promise.all([
      Collection.find({ retailer: retailer._id })
        .select('amountCollected paymentMode referenceNumber note createdAt')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      LoyaltyLedger.find({ retailer: retailer._id })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    res.json({
      success: true,
      account: {
        outstandingBalance: Number(retailer.outstandingBalance || 0),
        creditLimit: Number(retailer.creditLimit || 0),
        loyaltyPoints: Number(retailer.loyaltyPoints || 0),
      },
      collections,
      loyaltyEntries,
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};
