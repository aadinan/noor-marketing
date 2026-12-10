// backend/controllers/retailerController.js
const Retailer = require('../models/Retailer');
const { getSafeStringParam, escapeRegex, getPaginationParams } = require('../utils/sanitizeQuery');
const { VALID_PRICING_TIERS } = require('../services/pricingAndSchemeService');

// @desc    Register a new Retailer (Shop)
// @route   POST /api/retailers
exports.createRetailer = async (req, res) => {
  try {
    const {
      shopName,
      ownerName,
      phoneNumber,
      gstNumber,
      address,
      creditLimit,
      pricingTier,
      rateSheetId,
      // Optionals
      incentiveStaffName,
      incentiveStaffPhone,
      incentivePercentage,
      incentiveTarget
    } = req.body;

    // 1. Basic Validation
    if (!shopName || !ownerName || !phoneNumber || !gstNumber || !address?.city) {
      return res.status(400).json({ message: "Missing required fields (Shop Name, Owner, Phone, GST, City)" });
    }

    // 2. Check for Duplicates
    const existingShop = await Retailer.findOne({
      $or: [{ phoneNumber }, { gstNumber }]
    });

    if (existingShop) {
      return res.status(400).json({ message: 'Shop with this Phone or GST already exists.' });
    }

    // 3. Create Retailer explicitly (Avoid spreading req.body to prevent pollution)
    // Only privileged roles may set a custom initial creditLimit; Salesman defaults to 10000
    const isPrivilegedCreator = req.user && ['Admin', 'Boss', 'Manager'].includes(req.user.role);
    const safeCreditLimit = isPrivilegedCreator && creditLimit !== undefined
      ? Number(creditLimit)
      : 10000;
    // Guardrail 1: Salesman may choose pricingTier during onboarding; rateSheetId restricted to Admin/Boss/Manager
    const safePricingTier = VALID_PRICING_TIERS.includes(pricingTier) ? pricingTier : 'Retailer';
    const safeRateSheetId = isPrivilegedCreator && rateSheetId ? rateSheetId : null;

    const retailer = new Retailer({
      shopName,
      ownerName,
      phoneNumber,
      gstNumber,
      address, // Ensure this is an object: { line1, city }
      pricingTier: safePricingTier,
      rateSheetId: safeRateSheetId,
      creditLimit: Number.isFinite(safeCreditLimit) && safeCreditLimit >= 0 ? safeCreditLimit : 10000,

      incentiveStaffName: incentiveStaffName || "",
      incentiveStaffPhone: incentiveStaffPhone || "",
      incentivePercentage: Number(incentivePercentage) || 0,
      incentiveTarget: Number(incentiveTarget) || 0,

      assignedSalesman: req.user ? req.user._id : null
    });

    // 4. Save
    await retailer.save();

    res.status(201).json({
      success: true,
      data: retailer
    });

  } catch (error) {
    console.error("CREATE RETAILER ERROR:", error);
    // Return the actual error message
    res.status(500).json({ message: error.message || "Server Error" });
  }
};

// @desc    Quick Register Retailer (Minimal payload)
// @route   POST /api/retailers/quick-add
exports.createRetailerQuick = async (req, res) => {
  try {
    const { shopName, phoneNumber } = req.body;

    if (!shopName || !phoneNumber) {
      return res.status(400).json({ message: "Shop Name and Phone Number are required" });
    }

    const existingShop = await Retailer.findOne({ phoneNumber });
    if (existingShop) {
      return res.status(400).json({ message: 'Shop with this Phone already exists.' });
    }

    // Generate dummy GST using phone prefix, default city to Unassigned
    const dummyGst = `UNR${phoneNumber.substring(0, 4)}PENDING`;

    const retailer = new Retailer({
      shopName,
      ownerName: "Pending",
      phoneNumber,
      gstNumber: dummyGst,
      address: { city: "Unassigned" },
      creditLimit: 5000, // Small default for quick-add shops
      assignedSalesman: req.user ? req.user._id : null
    });

    await retailer.save();

    res.status(201).json({ success: true, data: retailer });
  } catch (error) {
    res.status(500).json({ message: error.message || "Server Error" });
  }
};

// @desc    Get all retailers (Supports Search & Sort)
// @route   GET /api/retailers
exports.getRetailers = async (req, res) => {
  try {
    const search = getSafeStringParam(req, 'search');
    const includeInactive = getSafeStringParam(req, 'includeInactive') === 'true';
    const { limit, skip } = getPaginationParams(req, 100, 200);
    const query = {};

    if (!includeInactive || !['Admin', 'Boss', 'Manager'].includes(req.user?.role)) {
      query.isActive = { $ne: false };
    }

    // If search term is provided, filter by Name, Owner, or City
    if (search) {
      const safePattern = escapeRegex(search);
      query.$or = [
        { shopName: { $regex: safePattern, $options: 'i' } },
        { ownerName: { $regex: safePattern, $options: 'i' } },
        { 'address.city': { $regex: safePattern, $options: 'i' } }
      ];
    }

    // Fetch and Sort Alphabetically by Shop Name (bounded <= 200)
    const retailers = await Retailer.find(query)
      .populate('assignedSalesman', 'username')
      .sort({ shopName: 1 })
      .skip(skip)
      .limit(limit)
      .lean();

    // Return standard response format
    res.json({
      success: true,
      count: retailers.length,
      data: retailers
    });

  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Get Single Retailer by ID (Useful for details page)
// @route   GET /api/retailers/:id
exports.getRetailerById = async (req, res) => {
  try {
    const retailer = await Retailer.findById(req.params.id);
    if (!retailer) return res.status(404).json({ message: "Retailer not found" });
    if (
      req.user?.role === 'Salesman' &&
      retailer.assignedSalesman &&
      String(retailer.assignedSalesman) !== String(req.user._id || req.user.id)
    ) {
      return res.status(403).json({ message: 'Not authorized to view this retailer' });
    }
    res.json(retailer);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// @desc    Update Retailer Details
// @route   PUT /api/retailers/:id
exports.updateRetailer = async (req, res) => {
  try {
    const existing = await Retailer.findById(req.params.id);
    if (!existing) return res.status(404).json({ message: 'Retailer not found' });

    if (
      req.user?.role === 'Salesman' &&
      existing.assignedSalesman &&
      String(existing.assignedSalesman) !== String(req.user._id || req.user.id)
    ) {
      return res.status(403).json({ message: 'Not authorized to update this retailer' });
    }
    const STANDARD_FIELDS = [
      'shopName',
      'ownerName',
      'phoneNumber',
      'gstNumber',
      'address',
      'tagName',
      'gpsLocation',
      'incentiveStaffName',
      'incentiveStaffPhone',
      'incentivePercentage',
      'incentiveTarget',
    ];
    // Guardrail 1: Changing pricingTier or rateSheetId on PUT /api/retailers/:id is restricted to Admin, Boss, Manager
    const PRIVILEGED_FIELDS = ['creditLimit', 'isActive', 'assignedSalesman', 'creditFrozen', 'freezeReason', 'pricingTier', 'rateSheetId'];
    const isPrivileged = req.user && ['Admin', 'Boss', 'Manager'].includes(req.user.role);

    const allowedKeys = isPrivileged
      ? [...STANDARD_FIELDS, ...PRIVILEGED_FIELDS]
      : STANDARD_FIELDS;

    const updates = {};
    for (const key of allowedKeys) {
      if (Object.prototype.hasOwnProperty.call(req.body || {}, key)) {
        updates[key] = req.body[key];
      }
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ success: false, message: 'No permitted fields provided for update' });
    }

    const retailer = await Retailer.findByIdAndUpdate(
      req.params.id,
      { $set: updates },
      { new: true, runValidators: true }
    );
    if (!retailer) return res.status(404).json({ message: 'Retailer not found' });
    res.json({ success: true, data: retailer });
  } catch (err) {
    res.status(err.name === 'ValidationError' ? 422 : 500).json({ message: err.message });
  }
};

// @desc    Soft-Delete (Deactivate) Retailer preserving order & ledger referential integrity
// @route   DELETE /api/retailers/:id
exports.deleteRetailer = async (req, res) => {
  try {
    const Order = require('../models/Order');
    const AuditLog = require('../models/AuditLog');
    const retailer = await Retailer.findById(req.params.id);
    if (!retailer) return res.status(404).json({ message: 'Retailer not found' });

    const force = getSafeStringParam(req, 'force') === 'true' && req.user?.role === 'Admin';
    const openOrdersCount = await Order.countDocuments({
      retailer: retailer._id,
      status: { $in: ['Pending', 'Processing', 'Packed', 'Out for Delivery', 'Delivery Failed'] },
    });

    if (!force && (openOrdersCount > 0 || Number(retailer.outstandingBalance || 0) > 0)) {
      return res.status(409).json({
        success: false,
        message: `Cannot deactivate retailer with ${openOrdersCount} open order(s) and ₹${retailer.outstandingBalance || 0} outstanding balance.`,
      });
    }

    retailer.isActive = false;
    retailer.creditFrozen = true;
    retailer.freezeReason = retailer.freezeReason || 'Retailer deactivated';
    await retailer.save();

    await AuditLog.create({
      action: 'RETAILER_DEACTIVATED',
      performedBy: req.user._id || req.user.id,
      targetId: retailer._id.toString(),
      details: {
        shopName: retailer.shopName,
        outstandingBalance: retailer.outstandingBalance || 0,
        forced: force,
      },
      ipAddress: req.ip,
    });

    res.json({ success: true, softDeleted: true, message: 'Retailer deactivated (soft-deleted).' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// @desc    Freeze/Unfreeze Credit for a Retailer
// @route   PUT /api/retailers/:id/freeze
exports.freezeCredit = async (req, res) => {
  try {
    const { freeze, reason } = req.body;
    const retailer = await Retailer.findByIdAndUpdate(
      req.params.id,
      { creditFrozen: freeze, freezeReason: reason || '' },
      { new: true, strict: false }
    );
    if (!retailer) return res.status(404).json({ message: 'Retailer not found' });
    res.json({ success: true, message: freeze ? 'Credit frozen' : 'Credit unfrozen', data: retailer });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// @desc    Get Dormant Retailers (no order in 30+ days)
// @route   GET /api/retailers/dormant
exports.getDormantRetailers = async (req, res) => {
  // Shops with no order in last 30 days
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
  try {
    const dormant = await Retailer.find({
      $or: [
        { lastOrderDate: { $lt: thirtyDaysAgo } },
        { lastOrderDate: null }
      ]
    }).sort({ lastOrderDate: 1 }).select('shopName ownerName phoneNumber outstandingBalance address lastOrderDate creditLimit');
    res.json({ success: true, count: dormant.length, data: dormant });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};