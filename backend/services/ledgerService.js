const Payment = require('../models/Payment');
const Collection = require('../models/Collection');
const Retailer = require('../models/Retailer');
const AuditLog = require('../models/AuditLog');
const { runInTransaction, withSession } = require('../utils/transaction');
const { computeUpdatedAveragePaymentDays } = require('../utils/creditEngine');

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Strict Payment Finite State Machine (F-06).
 * CLEARED and BOUNCED are terminal states (cannot be reversed or re-bounced).
 */
const PAYMENT_TRANSITIONS = Object.freeze({
  COLLECTED: Object.freeze(['VERIFIED', 'CLEARED', 'BOUNCED']),
  VERIFIED: Object.freeze(['CLEARED', 'BOUNCED']),
  CLEARED: Object.freeze([]),
  BOUNCED: Object.freeze([]),
});

function assertValidPaymentTransition(currentStatus, nextStatus) {
  if (!nextStatus || typeof nextStatus !== 'string') {
    const err = new Error('Target payment status is required');
    err.statusCode = 400;
    throw err;
  }
  const allowed = PAYMENT_TRANSITIONS[currentStatus];
  if (!allowed || !allowed.includes(nextStatus)) {
    const err = new Error(`Invalid payment status transition: ${currentStatus} -> ${nextStatus}`);
    err.statusCode = 400;
    throw err;
  }
  return true;
}

/**
 * Computes updated averagePaymentDays from retailer's lastOrderDate/lastPaymentDate.
 */
function calculateNextAvgPaymentDays(retailerDoc, now = new Date()) {
  if (!retailerDoc) return 30;
  const refRaw = retailerDoc.lastOrderDate || retailerDoc.metrics?.lastPaymentDate || retailerDoc.createdAt;
  const refMs = refRaw ? new Date(refRaw).getTime() : NaN;
  const elapsedDays = Number.isFinite(refMs)
    ? Math.max(0, Math.floor((now.getTime() - refMs) / MS_PER_DAY))
    : 30;
  return computeUpdatedAveragePaymentDays(retailerDoc.metrics?.averagePaymentDays, elapsedDays);
}

/**
 * Records a Payment inside an existing transaction/session (or standalone compensating scope).
 * Provisionally deducts Retailer.outstandingBalance and updates averagePaymentDays.
 */
async function recordPaymentInSession({
  session,
  registerCompensation = () => {},
  retailerId,
  collectedBy,
  amount,
  method = 'CASH',
  orderId = null,
  transactionReference,
  chequeDate,
  bankName,
  location,
  notes,
  clientSyncId = null,
  ipAddress = '',
}) {
  const numericAmount = Number(amount);
  if (!retailerId || !Number.isFinite(numericAmount) || numericAmount <= 0) {
    const err = new Error('Valid retailerId and positive amount are required.');
    err.statusCode = 400;
    throw err;
  }

  const normalizedMethod = String(method || 'CASH').toUpperCase();
  const validMethods = ['CASH', 'CHEQUE', 'UPI', 'NEFT'];
  if (!validMethods.includes(normalizedMethod)) {
    const err = new Error(`Unsupported payment method: ${method}`);
    err.statusCode = 400;
    throw err;
  }

  const doc = {
    retailer: retailerId,
    collectedBy,
    amount: numericAmount,
    method: normalizedMethod,
    transactionReference,
    chequeDate,
    bankName,
    location,
    notes,
  };
  if (orderId) doc.orderId = orderId;
  if (clientSyncId) doc.clientSyncId = clientSyncId;

  const existingRetailer = await Retailer.findById(retailerId).session(session || null);
  if (!existingRetailer || existingRetailer.isActive === false) {
    const err = new Error('Retailer not found or inactive.');
    err.statusCode = 404;
    throw err;
  }

  const [createdPayment] = await Payment.create([doc], withSession(session));
  registerCompensation(async () => {
    await Payment.deleteOne({ _id: createdPayment._id });
  });

  const now = new Date();
  const nextAvgDays = calculateNextAvgPaymentDays(existingRetailer, now);

  const updatedRetailer = await Retailer.findByIdAndUpdate(
    retailerId,
    {
      $inc: { outstandingBalance: -numericAmount },
      $set: {
        'metrics.lastPaymentDate': now,
        'metrics.averagePaymentDays': nextAvgDays,
      },
    },
    withSession(session, { new: true })
  );
  registerCompensation(async () => {
    await Retailer.findByIdAndUpdate(retailerId, {
      $inc: { outstandingBalance: numericAmount },
    });
  });

  await AuditLog.create(
    [
      {
        action: 'PAYMENT_RECORDED',
        performedBy: collectedBy,
        targetId: createdPayment._id.toString(),
        details: {
          retailerId,
          amount: numericAmount,
          method: normalizedMethod,
          orderId: orderId || undefined,
          clientSyncId: clientSyncId || undefined,
        },
        ipAddress,
      },
    ],
    withSession(session)
  );

  return { payment: createdPayment, retailer: updatedRetailer };
}

/**
 * Transitions a Payment status via PAYMENT_TRANSITIONS FSM.
 * Atomically reverses Retailer.outstandingBalance (+amount) when transitioning to BOUNCED.
 */
async function updatePaymentStatusAtomic({ paymentId, nextStatus, notes, actorId, ipAddress = '' }) {
  return runInTransaction(async (session, { registerCompensation }) => {
    const payment = await Payment.findById(paymentId).session(session || null);
    if (!payment) {
      const err = new Error('Payment not found');
      err.statusCode = 404;
      throw err;
    }

    const previousStatus = payment.status;
    assertValidPaymentTransition(previousStatus, nextStatus);

    // Atomic conditional update prevents concurrent double-bounce reversal
    const updated = await Payment.findOneAndUpdate(
      { _id: payment._id, status: previousStatus },
      {
        $set: {
          status: nextStatus,
          ...(notes !== undefined ? { notes } : {}),
        },
      },
      withSession(session, { new: true })
    );

    if (!updated) {
      const err = new Error('Payment status was modified concurrently; please retry.');
      err.statusCode = 409;
      throw err;
    }

    registerCompensation(async () => {
      await Payment.findByIdAndUpdate(payment._id, { $set: { status: previousStatus } });
    });

    if (nextStatus === 'BOUNCED') {
      await Retailer.findByIdAndUpdate(
        payment.retailer,
        { $inc: { outstandingBalance: payment.amount } },
        withSession(session)
      );
      registerCompensation(async () => {
        await Retailer.findByIdAndUpdate(payment.retailer, {
          $inc: { outstandingBalance: -payment.amount },
        });
      });
    }

    await AuditLog.create(
      [
        {
          action: 'PAYMENT_STATUS_UPDATED',
          performedBy: actorId,
          targetId: payment._id.toString(),
          details: { from: previousStatus, to: nextStatus, amount: payment.amount },
          ipAddress,
        },
      ],
      withSession(session)
    );

    return updated;
  });
}

/**
 * Unifies Payment (excluding BOUNCED) and Collection ledgers for reporting.
 */
async function getUnifiedCollectionTotals({ startDate, endDate = null, salesmanId = null }) {
  const dateFilter = endDate
    ? { $gte: startDate, $lte: endDate }
    : { $gte: startDate };

  const paymentMatch = {
    createdAt: dateFilter,
    status: { $ne: 'BOUNCED' },
  };
  const collectionMatch = {
    createdAt: dateFilter,
  };

  if (salesmanId) {
    paymentMatch.collectedBy = salesmanId;
    collectionMatch.salesman = salesmanId;
  }

  const [paymentRows, collectionRows] = await Promise.all([
    Payment.aggregate([
      { $match: paymentMatch },
      {
        $group: {
          _id: { $toUpper: '$method' },
          totalAmount: { $sum: '$amount' },
          count: { $sum: 1 },
        },
      },
    ]),
    Collection.aggregate([
      { $match: collectionMatch },
      {
        $group: {
          _id: { $toUpper: '$paymentMode' },
          totalAmount: { $sum: '$amountCollected' },
          count: { $sum: 1 },
        },
      },
    ]),
  ]);

  const byMethod = new Map();
  for (const row of [...paymentRows, ...collectionRows]) {
    const key = row._id === 'BANK TRANSFER' ? 'NEFT' : (row._id || 'CASH');
    const prev = byMethod.get(key) || { _id: key, totalAmount: 0, count: 0 };
    prev.totalAmount += Number(row.totalAmount) || 0;
    prev.count += Number(row.count) || 0;
    byMethod.set(key, prev);
  }

  const summary = Array.from(byMethod.values());
  const grandTotal = summary.reduce((acc, r) => acc + r.totalAmount, 0);

  return { summary, grandTotal };
}

/**
 * Unifies Payment (non-BOUNCED) + Collection daily totals by YYYY-MM-DD for 7-day trend charts.
 */
async function getUnifiedDailyCollectionSeries(startDate) {
  const [paymentRows, collectionRows] = await Promise.all([
    Payment.aggregate([
      { $match: { createdAt: { $gte: startDate }, status: { $ne: 'BOUNCED' } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'Asia/Kolkata' } },
          total: { $sum: '$amount' },
        },
      },
    ]),
    Collection.aggregate([
      { $match: { createdAt: { $gte: startDate } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'Asia/Kolkata' } },
          total: { $sum: '$amountCollected' },
        },
      },
    ]),
  ]);

  const totalsByDay = new Map();
  for (const row of [...paymentRows, ...collectionRows]) {
    totalsByDay.set(row._id, (totalsByDay.get(row._id) || 0) + (Number(row.total) || 0));
  }
  return Array.from(totalsByDay.entries()).map(([_id, total]) => ({ _id, total }));
}

module.exports = {
  PAYMENT_TRANSITIONS,
  assertValidPaymentTransition,
  calculateNextAvgPaymentDays,
  recordPaymentInSession,
  updatePaymentStatusAtomic,
  getUnifiedCollectionTotals,
  getUnifiedDailyCollectionSeries,
};
