const SchemeClaim = require('../models/SchemeClaim');
const TradeScheme = require('../models/TradeScheme');
const Order = require('../models/Order');
const {
  processClaimReconciliation,
  createSchemeClaimAtomic,
  settleSchemeClaimAtomic,
  rejectSchemeClaimAtomic,
} = require('../services/claimAndLoyaltyService');
const {
  getSafeStringParam,
  getPaginationParams,
} = require('../utils/sanitizeQuery');

// @desc    List brand scheme claims (paginated, limit <= 200)
// @route   GET /api/claims
// @access  Private (Admin, Boss, Manager)
exports.listClaims = async (req, res) => {
  try {
    const status = getSafeStringParam(req, 'status');
    const schemeId = getSafeStringParam(req, 'schemeId');
    const { limit, skip } = getPaginationParams(req, 100, 200);

    const query = {};
    if (status && status !== 'ALL') query.status = status.toUpperCase();
    if (schemeId) query.schemeId = schemeId;

    const claims = await SchemeClaim.find(query)
      .populate('schemeId', 'name type brand code')
      .populate('submittedBy', 'username role')
      .populate('settledBy', 'username role')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    res.json({ success: true, data: claims });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// @desc    Dry-run compile qualifying secondary orders for a TradeScheme in a date range
// @route   POST /api/claims/preview
// @access  Private (Admin, Boss, Manager)
exports.previewClaim = async (req, res) => {
  try {
    const { schemeId, periodFrom, periodTo } = req.body || {};
    if (!schemeId) {
      return res.status(400).json({ success: false, message: 'schemeId is required.' });
    }

    const scheme = await TradeScheme.findById(schemeId).lean();
    if (!scheme) {
      return res.status(404).json({ success: false, message: 'TradeScheme not found.' });
    }

    const fromDate = periodFrom ? new Date(periodFrom) : new Date(Date.now() - 30 * 86400000);
    const toDate = periodTo ? new Date(periodTo) : new Date();
    fromDate.setUTCHours(0, 0, 0, 0);
    toDate.setUTCHours(23, 59, 59, 999);

    const orders = await Order.find({
      status: { $ne: 'Cancelled' },
      'appliedSchemes.schemeId': scheme._id,
      createdAt: { $gte: fromDate, $lte: toDate },
    })
      .select('_id createdAt status appliedSchemes netPayable')
      .lean();

    const preview = processClaimReconciliation({
      orders,
      scheme,
      periodFrom: fromDate,
      periodTo: toDate,
    });

    res.json({ success: true, data: preview });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// @desc    Create & submit a SchemeClaim from secondary orders
// @route   POST /api/claims
// @access  Private (Admin, Boss, Manager)
exports.createClaim = async (req, res) => {
  try {
    const { schemeId, brand, periodFrom, periodTo, claimedAmountOverride, notes } = req.body || {};
    const claim = await createSchemeClaimAtomic({
      schemeId,
      brand,
      periodFrom,
      periodTo,
      claimedAmountOverride,
      notes,
      actorId: req.user._id || req.user.id,
      ipAddress: req.ip,
    });

    res.status(201).json({
      success: true,
      message: `Scheme claim ${claim.claimNumber} submitted.`,
      data: claim,
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({ success: false, message: err.message });
  }
};

// @desc    Settle a SUBMITTED SchemeClaim (2-step SUBMITTED -> SETTLED)
// @route   POST /api/claims/:id/settle
// @access  Private (Admin, Boss, Manager)
exports.settleClaim = async (req, res) => {
  try {
    const { approvedAmount, settlementNoteNumber, notes } = req.body || {};
    const settled = await settleSchemeClaimAtomic({
      claimId: req.params.id,
      approvedAmount,
      settlementNoteNumber,
      notes,
      actorId: req.user._id || req.user.id,
      ipAddress: req.ip,
    });

    res.json({
      success: true,
      message: `Claim ${settled.claimNumber} settled (${settled.settlementNoteNumber}).`,
      data: settled,
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({ success: false, message: err.message });
  }
};

// @desc    Reject a SUBMITTED SchemeClaim
// @route   POST /api/claims/:id/reject
// @access  Private (Admin, Boss, Manager)
exports.rejectClaim = async (req, res) => {
  try {
    const { reason } = req.body || {};
    const rejected = await rejectSchemeClaimAtomic({
      claimId: req.params.id,
      reason,
      actorId: req.user._id || req.user.id,
      ipAddress: req.ip,
    });

    res.json({
      success: true,
      message: `Claim ${rejected.claimNumber} rejected.`,
      data: rejected,
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({ success: false, message: err.message });
  }
};
