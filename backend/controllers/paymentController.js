const Payment = require('../models/Payment');
const { runInTransaction } = require('../utils/transaction');
const { getIstDayRange } = require('../utils/geofence');
const { getPaginationParams } = require('../utils/sanitizeQuery');
const {
  recordPaymentInSession,
  updatePaymentStatusAtomic,
  getUnifiedCollectionTotals,
} = require('../services/ledgerService');

function extractClientSyncId(req) {
  const raw = req.body?.clientSyncId || req.headers?.['idempotency-key'];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 128) : null;
}

// @desc    Record a new payment atomically with clientSyncId idempotency
// @route   POST /api/payments
exports.recordPayment = async (req, res) => {
  const clientSyncId = extractClientSyncId(req);
  const { retailerId, amount, method, transactionReference, chequeDate, bankName, location, notes } = req.body || {};

  if (!retailerId || !Number.isFinite(Number(amount)) || Number(amount) <= 0) {
    return res.status(400).json({ success: false, message: 'Valid retailerId and positive amount are required.' });
  }

  try {
    if (clientSyncId) {
      const existing = await Payment.findOne({ clientSyncId }).lean();
      if (existing) {
        return res.status(200).json({
          success: true,
          duplicate: true,
          msg: 'Payment already synced (idempotent replay).',
          payment: existing,
        });
      }
    }

    const numericAmount = Number(amount);

    const { payment, retailer } = await runInTransaction(async (session, { registerCompensation }) => {
      return recordPaymentInSession({
        session,
        registerCompensation,
        retailerId,
        collectedBy: req.user._id || req.user.id,
        amount: numericAmount,
        method: method || 'CASH',
        transactionReference,
        chequeDate,
        bankName,
        location,
        notes,
        clientSyncId,
        ipAddress: req.ip,
      });
    });

    res.status(201).json({
      success: true,
      duplicate: false,
      msg: `Payment of ₹${numericAmount} recorded. New Balance: ₹${retailer?.outstandingBalance ?? 0}`,
      payment,
    });
  } catch (error) {
    if (error && error.code === 11000 && clientSyncId) {
      const existing = await Payment.findOne({ clientSyncId }).lean();
      if (existing) {
        return res.status(200).json({
          success: true,
          duplicate: true,
          msg: 'Payment already synced (idempotent replay).',
          payment: existing,
        });
      }
    }
    res.status(error.statusCode || 500).json({ success: false, message: error.message });
  }
};

// @desc    Get Daily Collection Report for Salesman (IST day boundary, unified Payment + Collection ledger)
// @route   GET /api/payments/eod-report
exports.getEODReport = async (req, res) => {
  const { startUtc, endUtc, istDateKey } = getIstDayRange();

  try {
    const salesmanId = req.user.role === 'Salesman' ? (req.user._id || req.user.id) : null;
    const { summary, grandTotal } = await getUnifiedCollectionTotals({
      startDate: startUtc,
      endDate: endUtc,
      salesmanId,
    });

    res.json({
      date: istDateKey,
      salesman: req.user.username,
      summary,
      grandTotal,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Get all payments (Role based filter)
// @route   GET /api/payments
exports.getPayments = async (req, res) => {
  try {
    const query = {};
    if (req.user.role === 'Salesman') {
      query.collectedBy = req.user._id;
    }

    const { limit, skip } = getPaginationParams(req, 100, 200);
    const payments = await Payment.find(query)
      .populate('retailer', 'shopName')
      .populate('collectedBy', 'username')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    res.json(payments);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Update Payment Status atomically via strict Payment FSM (reverses balance on BOUNCED)
// @route   PATCH /api/payments/:id/status
exports.updatePaymentStatus = async (req, res) => {
  try {
    const { status, notes } = req.body || {};
    const updatedPayment = await updatePaymentStatusAtomic({
      paymentId: req.params.id,
      nextStatus: status,
      notes,
      actorId: req.user._id || req.user.id,
      ipAddress: req.ip,
    });

    res.json({ success: true, payment: updatedPayment });
  } catch (error) {
    res.status(error.statusCode || 500).json({ message: error.message });
  }
};