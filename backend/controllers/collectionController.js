const Collection = require('../models/Collection');
const Retailer = require('../models/Retailer');
const AuditLog = require('../models/AuditLog');
const { runInTransaction, withSession } = require('../utils/transaction');
const { calculateNextAvgPaymentDays } = require('../services/ledgerService');
const { getPaginationParams } = require('../utils/sanitizeQuery');

// Configuration: How much can a Salesman discount without asking the Boss?
const MAX_AUTO_DISCOUNT = 50;

function extractClientSyncId(req) {
  const raw = req.body?.clientSyncId || req.headers?.['idempotency-key'];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 128) : null;
}

exports.createCollection = async (req, res) => {
  const clientSyncId = extractClientSyncId(req);

  try {
    const body = req.body || {};
    const clientId = body.clientId || body.retailerId || null;
    const clientType = body.clientType || (clientId ? 'Shop' : 'Contractor');
    const amount = Number(body.amount);
    const mode = body.mode || body.paymentMode || 'Cash';
    const refNum = body.refNum ?? body.reference ?? '';
    const discount = Number(body.discount || 0);
    const note = body.note || '';
    const isOffline = Boolean(body.isOffline);

    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ success: false, message: 'Valid positive collection amount is required.' });
    }
    if (clientType === 'Shop' && !clientId) {
      return res.status(400).json({ success: false, message: 'Retailer ID is required for Shop collections.' });
    }

    // Fast-path idempotency check
    if (clientSyncId) {
      const existing = await Collection.findOne({ clientSyncId }).lean();
      if (existing) {
        return res.status(200).json({
          success: true,
          duplicate: true,
          message: 'Collection already synced (idempotent replay).',
          data: existing,
        });
      }
    }

    // 1. DISCOUNT VALIDATION
    let discStatus = 'None';
    let approvedDiscountValue = 0;

    if (discount > 0) {
      if (discount <= MAX_AUTO_DISCOUNT) {
        discStatus = 'Auto-Approved';
        approvedDiscountValue = discount;
      } else {
        discStatus = 'Pending_Approval';
        approvedDiscountValue = 0; // Boss/Manager must approve before deducting from ledger
      }
    }

    const { collection, updatedRetailer } = await runInTransaction(async (session) => {
      let retailerDoc = null;
      if (clientType === 'Shop') {
        if (!clientId) {
          const err = new Error('Valid retailer (clientId) is required for Shop collections.');
          err.statusCode = 400;
          throw err;
        }
        retailerDoc = await Retailer.findById(clientId).session(session || null);
        if (!retailerDoc || retailerDoc.isActive === false) {
          const err = new Error('Retailer not found or inactive.');
          err.statusCode = 404;
          throw err;
        }
      }

      const doc = {
        salesman: req.user._id || req.user.id,
        clientType,
        retailer: clientType === 'Shop' ? clientId : null,
        amountCollected: amount,
        paymentMode: mode,
        referenceNumber: refNum,
        note,
        discountAsked: discount,
        discountStatus: discStatus,
        isOfflineEntry: isOffline,
      };
      if (clientSyncId) {
        doc.clientSyncId = clientSyncId;
      }

      const [created] = await Collection.create([doc], withSession(session));

      let retailerAfter = null;
      if (clientType === 'Shop') {
        const reduction = amount + approvedDiscountValue;
        let newTrustScore = 100;
        const debtRatio = (retailerDoc.outstandingBalance - reduction) / (retailerDoc.creditLimit || 10000);
        if (debtRatio <= 0.2) newTrustScore = 95;
        else if (debtRatio <= 0.5) newTrustScore = 80;
        else if (debtRatio <= 0.8) newTrustScore = 60;
        else newTrustScore = 40;

        const now = new Date();
        const nextAvgDays = calculateNextAvgPaymentDays(retailerDoc, now);
        retailerAfter = await Retailer.findByIdAndUpdate(
          clientId,
          {
            $inc: { outstandingBalance: -reduction },
            $set: {
              'metrics.lastReviewDate': now,
              'metrics.lastPaymentDate': now,
              'metrics.averagePaymentDays': nextAvgDays,
              'metrics.trustScore': newTrustScore,
            },
          },
          withSession(session, { new: true })
        );
      }

      await AuditLog.create(
        [
          {
            action: 'COLLECTION_RECORDED',
            performedBy: req.user._id || req.user.id,
            targetId: created._id.toString(),
            details: {
              clientType,
              retailerId: clientId,
              amount,
              mode,
              discountStatus: discStatus,
              clientSyncId: clientSyncId || undefined,
            },
            ipAddress: req.ip,
          },
        ],
        withSession(session)
      );

      return { collection: created, updatedRetailer: retailerAfter };
    });

    if (clientType === 'Shop') {
      return res.status(201).json({
        success: true,
        duplicate: false,
        message:
          discStatus === 'Pending_Approval'
            ? 'Payment saved. High discount sent to Manager for approval.'
            : 'Payment recorded and ledger updated.',
        data: collection,
        currentBalance: updatedRetailer?.outstandingBalance,
      });
    }

    return res.status(201).json({ success: true, duplicate: false, data: collection });
  } catch (error) {
    if (error && error.code === 11000 && clientSyncId) {
      const existing = await Collection.findOne({ clientSyncId }).lean();
      if (existing) {
        return res.status(200).json({
          success: true,
          duplicate: true,
          message: 'Collection already synced (idempotent replay).',
          data: existing,
        });
      }
    }
    res.status(error.statusCode || 400).json({ success: false, message: error.message });
  }
};

// @desc Get History for specific user or all for Admin
exports.getCollections = async (req, res) => {
  try {
    let query = {};
    if (req.user.role !== 'Admin' && req.user.role !== 'Boss' && req.user.role !== 'Manager') {
      query = { salesman: req.user._id || req.user.id };
    }

    const { limit, skip } = getPaginationParams(req, 100, 200);
    const logs = await Collection.find(query)
      .populate('retailer', 'shopName')
      .populate('salesman', 'username')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    res.json(logs);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * @desc    Manager/Boss: Approve a pending spot discount atomically
 * @route   PUT /api/collections/:id/approve-discount
 */
exports.approveDiscount = async (req, res) => {
  try {
    await runInTransaction(async (session) => {
      const collection = await Collection.findById(req.params.id).session(session || null);
      if (!collection) {
        const err = new Error('Collection record not found.');
        err.statusCode = 404;
        throw err;
      }

      if (collection.discountStatus !== 'Pending_Approval') {
        const err = new Error('This discount is not pending approval.');
        err.statusCode = 400;
        throw err;
      }

      collection.discountStatus = 'Manager_Approved';
      await collection.save(withSession(session));

      if (collection.retailer) {
        await Retailer.findByIdAndUpdate(
          collection.retailer,
          { $inc: { outstandingBalance: -collection.discountAsked } },
          withSession(session)
        );
      }

      await AuditLog.create(
        [
          {
            action: 'APPROVED_SPOT_DISCOUNT_COLLECTION',
            performedBy: req.user._id || req.user.id,
            targetId: collection._id.toString(),
            details: { amount: collection.discountAsked, retailerId: collection.retailer },
            ipAddress: req.ip,
          },
        ],
        withSession(session)
      );
    });

    res.json({
      success: true,
      message: 'Discount approved. Retailer ledger has been updated.',
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ message: err.message });
  }
};

// @desc    End-Of-Day Report: Group today's collections by payment mode
// @route   GET /api/collections/eod-report
// @access  Private (Any logged-in role)
exports.getEodReport = async (req, res) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const matchQuery = { createdAt: { $gte: today } };
    if (req.user.role === 'Salesman') {
      matchQuery.salesman = req.user._id;
    }

    const collections = await Collection.aggregate([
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
          _id: '$paymentMode',
          totalAmount: { $sum: '$amountCollected' },
          transactions: {
            $push: {
              amount: '$amountCollected',
              shopName: { $arrayElemAt: ['$retailerInfo.shopName', 0] },
              mode: '$paymentMode',
              refNum: '$referenceNumber',
              time: '$createdAt',
            },
          },
        },
      },
      { $sort: { _id: 1 } },
    ]);

    const grandTotal = collections.reduce((sum, g) => sum + g.totalAmount, 0);
    const totalCash = collections.find((c) => c._id === 'Cash')?.totalAmount || 0;
    const totalCheque = collections.find((c) => c._id === 'Cheque')?.totalAmount || 0;
    const totalOnline = collections
      .filter((c) => ['UPI', 'Bank Transfer', 'NEFT'].includes(c._id))
      .reduce((s, g) => s + g.totalAmount, 0);

    res.json({
      success: true,
      date: today.toDateString(),
      summary: collections,
      totalCash,
      totalOnline,
      totalCheque,
      grandTotal,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// @desc    Get Today's Collections (fast endpoint for Dashboard)
// @route   GET /api/collections/today
exports.getTodaysCollections = async (req, res) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const matchQuery = { createdAt: { $gte: today } };
    if (req.user.role === 'Salesman') {
      matchQuery.salesman = req.user._id;
    }

    const collections = await Collection.find(matchQuery)
      .populate('retailer', 'shopName ownerName')
      .populate('salesman', 'username')
      .sort({ createdAt: -1 })
      .lean();

    const grandTotal = collections.reduce((sum, c) => sum + (c.amountCollected || 0), 0);

    res.json({ success: true, count: collections.length, grandTotal, data: collections });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};