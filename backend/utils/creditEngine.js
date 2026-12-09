const cron = require('node-cron');
const Retailer = require('../models/Retailer');
const Order = require('../models/Order');

const MIN_CREDIT_FLOOR = 5000;
const MAX_CREDIT_CAP = 500000;
const GRACE_PERIOD_DAYS = 30;

/**
 * Pure scientific credit limit formula (unit-testable without MongoDB).
 * Computes recommended credit limit from 3-month sales history and payment speed.
 */
function computeRetailerCreditLimit(retailer, salesHistory = [], nowMs = Date.now()) {
  const createdMs = retailer.createdAt ? new Date(retailer.createdAt).getTime() : nowMs;
  const shopAgeDays = (nowMs - createdMs) / (1000 * 60 * 60 * 24);

  if (shopAgeDays < GRACE_PERIOD_DAYS) {
    return {
      newLimit: retailer.creditLimit,
      averageMonthlySales: retailer.metrics?.averageMonthlySales || 0,
      skippedReason: 'GRACE_PERIOD',
    };
  }

  const totalVolume = salesHistory.reduce((acc, curr) => acc + (Number(curr.monthlyTotal) || 0), 0);
  const activeMonths = salesHistory.length || 1;
  const AMV = totalVolume / activeMonths;

  const avgDays = retailer.metrics?.averagePaymentDays ?? 30;

  let multiplier = 1.0;
  if (avgDays <= 7) multiplier = 1.5;
  else if (avgDays <= 15) multiplier = 1.2;
  else if (avgDays <= 30) multiplier = 1.0;
  else if (avgDays <= 45) multiplier = 0.8;
  else if (avgDays <= 60) multiplier = 0.6;
  else multiplier = 0.4;

  // Consistency bonus for ordering in at least 3 distinct months
  if (salesHistory.length >= 3) multiplier += 0.1;

  let newLimit = AMV * 1.5 * multiplier;
  if (newLimit < MIN_CREDIT_FLOOR) newLimit = MIN_CREDIT_FLOOR;
  if (newLimit > MAX_CREDIT_CAP) newLimit = MAX_CREDIT_CAP;
  newLimit = Math.ceil(newLimit / 100) * 100;

  return {
    newLimit,
    averageMonthlySales: AMV,
    multiplier,
    skippedReason: null,
  };
}

/**
 * Single-retailer recalculation (used on-demand, e.g., after payment events).
 */
async function recalculateCreditLimit(retailer) {
  if (!retailer || !retailer._id) return retailer?.creditLimit;
  try {
    const threeMonthsAgo = new Date();
    threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);

    const salesHistory = await Order.aggregate([
      {
        $match: {
          retailer: retailer._id,
          createdAt: { $gte: threeMonthsAgo },
          status: { $ne: 'Cancelled' },
        },
      },
      {
        $group: {
          _id: { year: { $year: '$createdAt' }, month: { $month: '$createdAt' } },
          monthlyTotal: { $sum: '$netPayable' },
        },
      },
    ]);

    const { newLimit, averageMonthlySales, skippedReason } = computeRetailerCreditLimit(retailer, salesHistory);
    if (skippedReason) return retailer.creditLimit;

    if (newLimit !== retailer.creditLimit) {
      await Retailer.findByIdAndUpdate(retailer._id, {
        $set: {
          creditLimit: newLimit,
          'metrics.averageMonthlySales': averageMonthlySales,
          'metrics.lastReviewDate': new Date(),
        },
      });
    }

    return newLimit;
  } catch (err) {
    console.error(`Error calculating credit limit for ${retailer.shopName}:`, err.message);
    return retailer.creditLimit;
  }
}

/**
 * Batched weekly evaluation across all active, non-frozen retailers.
 * Uses 1 Order.aggregate + 1 Retailer.bulkWrite (zero N+1 queries).
 */
async function evaluateAllRetailers() {
  const threeMonthsAgo = new Date();
  threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);
  const now = new Date();

  const [retailers, aggregatedSales] = await Promise.all([
    Retailer.find({ isActive: { $ne: false }, creditFrozen: { $ne: true } }).lean(),
    Order.aggregate([
      {
        $match: {
          createdAt: { $gte: threeMonthsAgo },
          status: { $ne: 'Cancelled' },
        },
      },
      {
        $group: {
          _id: {
            retailer: '$retailer',
            year: { $year: '$createdAt' },
            month: { $month: '$createdAt' },
          },
          monthlyTotal: { $sum: '$netPayable' },
        },
      },
      {
        $group: {
          _id: '$_id.retailer',
          months: { $push: { monthlyTotal: '$monthlyTotal' } },
        },
      },
    ]),
  ]);

  const salesByRetailer = new Map(
    aggregatedSales.map((row) => [String(row._id), row.months || []])
  );

  const bulkOps = [];
  for (const shop of retailers) {
    const history = salesByRetailer.get(String(shop._id)) || [];
    const { newLimit, averageMonthlySales, skippedReason } = computeRetailerCreditLimit(shop, history, now.getTime());
    if (skippedReason || newLimit === shop.creditLimit) continue;

    bulkOps.push({
      updateOne: {
        filter: { _id: shop._id },
        update: {
          $set: {
            creditLimit: newLimit,
            'metrics.averageMonthlySales': averageMonthlySales,
            'metrics.lastReviewDate': now,
          },
        },
      },
    });
  }

  if (bulkOps.length > 0) {
    await Retailer.bulkWrite(bulkOps, { ordered: false });
  }

  return { evaluated: retailers.length, updated: bulkOps.length };
}

/**
 * Weekly cron scheduler (Sunday 00:00).
 */
const runCreditEngine = () => {
  return cron.schedule('0 0 * * 0', async () => {
    try {
      await evaluateAllRetailers();
    } catch (err) {
      console.error('Credit engine scheduled run failed:', err.message);
    }
  });
};

runCreditEngine.computeRetailerCreditLimit = computeRetailerCreditLimit;
runCreditEngine.recalculateCreditLimit = recalculateCreditLimit;
runCreditEngine.evaluateAllRetailers = evaluateAllRetailers;

module.exports = runCreditEngine;