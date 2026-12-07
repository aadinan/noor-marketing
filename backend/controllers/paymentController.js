const Payment = require('../models/Payment');
const Retailer = require('../models/Retailer');
const AuditLog = require('../models/AuditLog');
const { runInTransaction, withSession } = require('../utils/transaction');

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

    const { payment, retailer } = await runInTransaction(async (session) => {
      const doc = {
        retailer: retailerId,
        collectedBy: req.user._id || req.user.id,
        amount: numericAmount,
        method: String(method || 'CASH').toUpperCase(),
        transactionReference,
        chequeDate,
        bankName,
        location,
        notes,
      };
      if (clientSyncId) {
        doc.clientSyncId = clientSyncId;
      }

      const [createdPayment] = await Payment.create([doc], withSession(session));

      const updatedRetailer = await Retailer.findByIdAndUpdate(
        retailerId,
        {
          $inc: { outstandingBalance: -numericAmount },
          $set: { 'metrics.lastPaymentDate': new Date() },
        },
        withSession(session, { new: true })
      );

      await AuditLog.create(
        [
          {
            action: 'PAYMENT_RECORDED',
            performedBy: req.user._id || req.user.id,
            targetId: createdPayment._id.toString(),
            details: { retailerId, amount: numericAmount, method: doc.method, clientSyncId: clientSyncId || undefined },
            ipAddress: req.ip,
          },
        ],
        withSession(session)
      );

      return { payment: createdPayment, retailer: updatedRetailer };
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

// @desc    Get Daily Collection Report for Salesman
// @route   GET /api/payments/eod-report
exports.getEODReport = async (req, res) => {
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  const todayEnd = new Date();
  todayEnd.setHours(23, 59, 59, 999);

  try {
    const matchQuery = { createdAt: { $gte: todayStart, $lte: todayEnd } };
    if (req.user.role === 'Salesman') {
      matchQuery.collectedBy = req.user._id;
    }

    const report = await Payment.aggregate([
      { $match: matchQuery },
      {
        $lookup: {
          from: 'retailers',
          localField: 'retailer',
          foreignField: '_id',
          as: 'retailerInfo',
        },
      },
      {
        $group: {
          _id: '$method',
          totalAmount: { $sum: '$amount' },
          count: { $sum: 1 },
          transactions: {
            $push: {
              shop: { $ifNull: [{ $arrayElemAt: ['$retailerInfo.shopName', 0] }, '$retailer'] },
              amount: '$amount',
              ref: '$transactionReference',
            },
          },
        },
      },
    ]);

    const grandTotal = report.reduce((acc, curr) => acc + curr.totalAmount, 0);

    res.json({
      date: new Date().toDateString(),
      salesman: req.user.username,
      summary: report,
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

    const payments = await Payment.find(query)
      .populate('retailer', 'shopName')
      .populate('collectedBy', 'username')
      .sort({ createdAt: -1 })
      .lean();

    res.json(payments);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Update Payment Status atomically (reverses ledger balance on BOUNCED)
// @route   PATCH /api/payments/:id/status
exports.updatePaymentStatus = async (req, res) => {
  try {
    const { status, notes } = req.body || {};

    const updatedPayment = await runInTransaction(async (session) => {
      const payment = await Payment.findById(req.params.id).session(session || null);
      if (!payment) {
        const err = new Error('Payment not found');
        err.statusCode = 404;
        throw err;
      }

      const previousStatus = payment.status;
      if (status === 'BOUNCED' && previousStatus !== 'BOUNCED') {
        await Retailer.findByIdAndUpdate(
          payment.retailer,
          { $inc: { outstandingBalance: payment.amount } },
          withSession(session)
        );
      }

      payment.status = status;
      if (notes) payment.notes = notes;
      await payment.save(withSession(session));

      await AuditLog.create(
        [
          {
            action: 'PAYMENT_STATUS_UPDATED',
            performedBy: req.user._id || req.user.id,
            targetId: payment._id.toString(),
            details: { from: previousStatus, to: status, amount: payment.amount },
            ipAddress: req.ip,
          },
        ],
        withSession(session)
      );

      return payment;
    });

    res.json({ success: true, payment: updatedPayment });
  } catch (error) {
    res.status(error.statusCode || 500).json({ message: error.message });
  }
};