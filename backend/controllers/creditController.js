const Retailer = require('../models/Retailer');
const CreditRequest = require('../models/CreditRequest');
const Order = require('../models/Order');

async function loadOrdersByRetailer(retailers) {
  const ids = retailers.map((r) => r._id).filter(Boolean);
  if (ids.length === 0) return new Map();
  const orders = await Order.find({
    retailer: { $in: ids },
    status: { $nin: ['Cancelled', 'Pending'] },
  })
    .select('retailer netPayable createdAt')
    .sort({ createdAt: -1 })
    .lean();

  const map = new Map();
  for (const o of orders) {
    const key = String(o.retailer);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(o);
  }
  return map;
}

exports.requestLimitIncrease = async (req, res) => {
  try {
    const { retailerId, requestedAmount, reason } = req.body;

    const retailer = await Retailer.findById(retailerId);
    if (!retailer) return res.status(404).json({ msg: "Retailer not found" });

    const request = await CreditRequest.create({
      retailer: retailerId,
      requestedBy: req.user._id,
      currentLimit: retailer.creditLimit,
      requestedAmount,
      reason
    });

    // TODO: Send notification to Admin (Socket.io or Email)
    res.status(201).json({ msg: "Request sent to Admin", request });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.approveCreditRequest = async (req, res) => {
  try {
    const requestId = req.params.id || req.body?.requestId;
    const { adminComment } = req.body || {};

    const request = await CreditRequest.findById(requestId);
    if (!request) return res.status(404).json({ msg: "Request not found" });

    // 1. Update the Request Status
    request.status = 'APPROVED';
    request.adminComment = adminComment;
    request.reviewedBy = req.user._id;
    request.reviewedAt = Date.now();
    await request.save();

    // 2. IMPORTANT: Update the Retailer and set it to Manual Override
    const retailer = await Retailer.findById(request.retailer);
    retailer.creditLimit = request.requestedAmount;

    // Ensure metrics object exists
    if (!retailer.metrics) retailer.metrics = {};

    retailer.metrics.isManualLimit = true; // Switch to Manual so Auto-Engine doesn't revert it
    retailer.metrics.manualLimitValue = request.requestedAmount;

    await retailer.save();

    res.json({ msg: "Credit limit updated successfully", newLimit: retailer.creditLimit });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.getPendingCreditRequests = async (req, res) => {
  try {
    const requests = await CreditRequest.find({ status: 'PENDING' })
      .populate('retailer', 'shopName currentLimit outstandingBalance')
      .populate('requestedBy', 'username');
    res.json(requests);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.rejectCreditRequest = async (req, res) => {
  try {
    const requestId = req.params.id || req.body?.requestId;
    const { adminComment } = req.body || {};

    const request = await CreditRequest.findById(requestId);
    if (!request) return res.status(404).json({ msg: "Request not found" });

    request.status = 'REJECTED';
    request.adminComment = adminComment;
    request.reviewedBy = req.user._id;
    request.reviewedAt = Date.now();
    await request.save();

    res.json({ msg: "Credit request rejected successfully" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Get overdue credit aging breakdown & prioritized retailer list
// @route   GET /api/credit/aging-report
// @access  Private (Manager, Boss, Admin)
exports.getCreditAgingReport = async (req, res) => {
  try {
    const { calculateCreditAging, buildPaymentReminderMessage } = require('../utils/creditAging');
    const { buildWhatsAppDeepLink } = require('../utils/whatsappClient');

    const retailers = await Retailer.find({ outstandingBalance: { $gt: 0 } })
      .select('shopName ownerName phoneNumber address outstandingBalance creditLimit creditTermsDays creditFrozen lastOrderDate metrics createdAt')
      .lean();

    const ordersByRetailer = await loadOrdersByRetailer(retailers);
    const report = calculateCreditAging(retailers, new Date(), ordersByRetailer);
    const enrichedRetailers = report.retailers.map((row) => {
      const reminderText = buildPaymentReminderMessage(row);
      return {
        ...row,
        reminderPreview: reminderText,
        whatsappUrl: buildWhatsAppDeepLink(row.phoneNumber, reminderText),
      };
    });

    res.json({
      success: true,
      generatedAt: new Date().toISOString(),
      summary: report.summary,
      retailers: enrichedRetailers,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Send WhatsApp payment reminders to selected or overdue retailers
// @route   POST /api/credit/send-reminders
// @access  Private (Manager, Boss, Admin)
exports.sendCreditReminders = async (req, res) => {
  try {
    const AuditLog = require('../models/AuditLog');
    const { calculateCreditAging, buildPaymentReminderMessage } = require('../utils/creditAging');
    const { sendWhatsAppTextMessage } = require('../utils/whatsappClient');

    const { retailerIds, minDaysOverdue = 0 } = req.body || {};

    const query = { outstandingBalance: { $gt: 0 } };
    if (Array.isArray(retailerIds) && retailerIds.length > 0) {
      query._id = { $in: retailerIds };
    }

    const retailers = await Retailer.find(query)
      .select('shopName ownerName phoneNumber address outstandingBalance creditLimit creditTermsDays creditFrozen lastOrderDate metrics createdAt')
      .lean();

    const ordersByRetailer = await loadOrdersByRetailer(retailers);
    const { retailers: agedRows } = calculateCreditAging(retailers, new Date(), ordersByRetailer);
    const targets = agedRows.filter((row) =>
      Array.isArray(retailerIds) && retailerIds.length > 0
        ? true
        : row.daysOverdue >= Number(minDaysOverdue || 0)
    );

    if (targets.length === 0) {
      return res.json({
        success: true,
        message: 'No matching overdue retailers found for reminders.',
        sentCount: 0,
        results: [],
      });
    }

    const uniqueTargets = [];
    const seenIds = new Set();
    for (const row of targets.slice(0, 50)) {
      const id = String(row._id);
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      uniqueTargets.push(row);
    }

    // Bounded-concurrency async dispatch (5 workers in parallel) with per-item error isolation
    const CONCURRENCY = 5;
    const results = new Array(uniqueTargets.length);
    let cursor = 0;

    async function worker() {
      while (cursor < uniqueTargets.length) {
        const index = cursor++;
        const row = uniqueTargets[index];
        try {
          const message = buildPaymentReminderMessage(row);
          const delivery = await sendWhatsAppTextMessage({
            to: row.phoneNumber,
            message,
          });
          results[index] = {
            retailerId: row._id,
            shopName: row.shopName,
            phoneNumber: row.phoneNumber,
            outstandingBalance: row.outstandingBalance,
            daysOverdue: row.daysOverdue,
            ...delivery,
          };
        } catch (err) {
          results[index] = {
            retailerId: row._id,
            shopName: row.shopName,
            phoneNumber: row.phoneNumber,
            outstandingBalance: row.outstandingBalance,
            daysOverdue: row.daysOverdue,
            sent: false,
            error: err.message,
          };
        }
      }
    }

    const workerCount = Math.min(CONCURRENCY, uniqueTargets.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    const sentCount = results.filter((r) => r.sent).length;
    const cloudConfigured = results.some((r) => r.configured);

    AuditLog.create({
      action: 'CREDIT_REMINDER_SENT',
      performedBy: req.user._id || req.user.id,
      targetId: results.map((r) => String(r.retailerId)).join(',').slice(0, 200),
      details: {
        targetedCount: results.length,
        sentViaCloudApi: sentCount,
        cloudConfigured,
      },
      ipAddress: req.ip,
    }).catch(() => {});

    res.json({
      success: true,
      message: cloudConfigured
        ? `Dispatched ${sentCount}/${results.length} WhatsApp reminders via Cloud API.`
        : `Generated ${results.length} WhatsApp payment reminder link(s) (Cloud API credentials not configured).`,
      sentCount,
      cloudConfigured,
      results,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};