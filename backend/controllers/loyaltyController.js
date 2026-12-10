const LoyaltyLedger = require('../models/LoyaltyLedger');
const Retailer = require('../models/Retailer');
const {
  adjustOrEarnLoyaltyAtomic,
  redeemLoyaltyPointsAtomic,
} = require('../services/claimAndLoyaltyService');
const {
  getSafeStringParam,
  getPaginationParams,
} = require('../utils/sanitizeQuery');

// @desc    Authenticated Retailer's self-only loyalty balance & ledger history
// @route   GET /api/loyalty/me
// @access  Private (Retailer)
exports.getMyLoyalty = async (req, res) => {
  try {
    const retailerId = req.user?.retailerId?._id || req.user?.retailerId || null;
    if (!retailerId) {
      return res.status(403).json({
        success: false,
        message: 'No linked Retailer account assigned to this portal login.',
      });
    }

    const { limit, skip } = getPaginationParams(req, 50, 200);
    const [retailer, entries] = await Promise.all([
      Retailer.findById(retailerId).select('shopName loyaltyPoints outstandingBalance pricingTier').lean(),
      LoyaltyLedger.find({ retailer: retailerId })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    if (!retailer) {
      return res.status(404).json({ success: false, message: 'Retailer account not found.' });
    }

    res.json({
      success: true,
      balance: Number(retailer.loyaltyPoints || 0),
      retailer,
      entries,
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// @desc    Admin/Boss/Manager loyalty ledger & retailer balances (paginated, limit <= 200)
// @route   GET /api/loyalty/ledger
// @access  Private (Admin, Boss, Manager)
exports.getLoyaltyLedger = async (req, res) => {
  try {
    const retailerId = getSafeStringParam(req, 'retailerId');
    const type = getSafeStringParam(req, 'type');
    const { limit, skip } = getPaginationParams(req, 100, 200);

    const query = {};
    if (retailerId) query.retailer = retailerId;
    if (type && type !== 'ALL') query.type = type.toUpperCase();

    const [entries, retailers] = await Promise.all([
      LoyaltyLedger.find(query)
        .populate('retailer', 'shopName phoneNumber pricingTier loyaltyPoints outstandingBalance')
        .populate('createdBy', 'username role')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Retailer.find({ isActive: { $ne: false }, tagName: { $ne: 'WALK-IN' } })
        .select('shopName phoneNumber pricingTier loyaltyPoints outstandingBalance')
        .sort({ loyaltyPoints: -1, shopName: 1 })
        .limit(200)
        .lean(),
    ]);

    res.json({
      success: true,
      data: entries,
      retailers,
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// @desc    Manual award / adjust / expire loyalty points (Admin, Boss, Manager)
// @route   POST /api/loyalty/adjust
// @access  Private (Admin, Boss, Manager)
exports.adjustLoyaltyPoints = async (req, res) => {
  try {
    const { retailerId, type, points, description, reference } = req.body || {};
    if (!retailerId) {
      return res.status(400).json({ success: false, message: 'retailerId is required.' });
    }

    const result = await adjustOrEarnLoyaltyAtomic({
      retailerId,
      type: type || 'EARN',
      points,
      description,
      reference,
      actorId: req.user._id || req.user.id,
      ipAddress: req.ip,
    });

    res.status(201).json({
      success: true,
      message: `Loyalty balance updated to ${result.retailer.loyaltyPoints} pts.`,
      data: result,
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({ success: false, message: err.message });
  }
};

// @desc    Redeem loyalty points (atomic $gte guard + optional Credit Note deduction on AR balance)
// @route   POST /api/loyalty/redeem
// @access  Private (Admin, Boss, Manager)
exports.redeemLoyaltyPoints = async (req, res) => {
  try {
    const { retailerId, points, applyAsCreditNote, rupeePerPoint, description, reference } = req.body || {};
    if (!retailerId) {
      return res.status(400).json({ success: false, message: 'retailerId is required.' });
    }

    const result = await redeemLoyaltyPointsAtomic({
      retailerId,
      points,
      applyAsCreditNote: applyAsCreditNote !== false,
      rupeePerPoint: rupeePerPoint || 1,
      description,
      reference,
      actorId: req.user._id || req.user.id,
      ipAddress: req.ip,
    });

    res.status(201).json({
      success: true,
      message: `Redeemed ${Math.abs(result.ledgerEntry.points)} pts cleanly.`,
      data: result,
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({ success: false, message: err.message });
  }
};
