/**
 * Phase D4: Brand Trade Scheme Claim Settlement & Channel Loyalty Service.
 * Contains pure deterministic reconciliation/calculation functions + atomic MongoDB transaction handlers.
 */

const crypto = require('crypto');
const SchemeClaim = require('../models/SchemeClaim');
const TradeScheme = require('../models/TradeScheme');
const Order = require('../models/Order');
const Retailer = require('../models/Retailer');
const LoyaltyLedger = require('../models/LoyaltyLedger');
const AuditLog = require('../models/AuditLog');
const { runInTransaction, withSession } = require('../utils/transaction');

function round2(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

function generateClaimNumber(now = new Date()) {
  const yr = now.getUTCFullYear();
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `CLM-${yr}-${suffix}`;
}

/**
 * Pure deterministic claim compiler from Order.appliedSchemes[].
 * Matches non-cancelled orders containing the target scheme within [periodFrom, periodTo].
 */
function processClaimReconciliation({ orders = [], scheme, periodFrom = null, periodTo = null }) {
  if (!scheme || !scheme._id) {
    throw new Error('TradeScheme is required for claim reconciliation.');
  }

  const targetSchemeId = String(scheme._id);
  const start = periodFrom ? new Date(periodFrom) : null;
  const end = periodTo ? new Date(periodTo) : null;
  if (end && !Number.isNaN(end.getTime())) {
    end.setUTCHours(23, 59, 59, 999);
  }

  const qualifyingOrderIds = [];
  let claimedAmount = 0;

  for (const order of orders) {
    if (!order || order.status === 'Cancelled') continue;
    const orderDate = order.createdAt ? new Date(order.createdAt) : null;
    if (start && orderDate && orderDate < start) continue;
    if (end && orderDate && orderDate > end) continue;

    const applied = Array.isArray(order.appliedSchemes) ? order.appliedSchemes : [];
    let orderSchemeLiability = 0;
    let matched = false;

    for (const s of applied) {
      if (String(s?.schemeId || '') === targetSchemeId) {
        matched = true;
        const explicitLiability = Number(s.schemeLiability);
        if (Number.isFinite(explicitLiability) && explicitLiability > 0) {
          orderSchemeLiability += explicitLiability;
        } else {
          const disc = Number(s.discountAmount || 0);
          const freeVal = Array.isArray(s.freeItems)
            ? s.freeItems.reduce((sum, fi) => sum + Number(fi?.valuation || 0), 0)
            : 0;
          orderSchemeLiability += disc + freeVal;
        }
      }
    }

    if (matched) {
      qualifyingOrderIds.push(order._id);
      claimedAmount = round2(claimedAmount + orderSchemeLiability);
    }
  }

  return {
    schemeId: scheme._id,
    schemeName: scheme.name || '',
    orderIds: qualifyingOrderIds,
    orderCount: qualifyingOrderIds.length,
    claimedAmount,
    approvedAmount: claimedAmount,
  };
}

/**
 * Compiles qualifying secondary orders and creates a SchemeClaim in 'SUBMITTED' status atomically.
 */
async function createSchemeClaimAtomic({
  schemeId,
  brand = '',
  periodFrom,
  periodTo,
  claimedAmountOverride = null,
  notes = '',
  actorId,
  ipAddress = '',
}) {
  if (!schemeId) {
    const err = new Error('schemeId is required to compile a scheme claim.');
    err.statusCode = 400;
    throw err;
  }

  const fromDate = periodFrom ? new Date(periodFrom) : new Date(Date.now() - 30 * 86400000);
  const toDate = periodTo ? new Date(periodTo) : new Date();
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
    const err = new Error('Valid periodFrom and periodTo dates are required.');
    err.statusCode = 400;
    throw err;
  }
  const normalizedFrom = new Date(fromDate);
  normalizedFrom.setUTCHours(0, 0, 0, 0);
  const normalizedTo = new Date(toDate);
  normalizedTo.setUTCHours(23, 59, 59, 999);

  if (normalizedFrom > normalizedTo) {
    const err = new Error('periodFrom cannot be after periodTo.');
    err.statusCode = 400;
    throw err;
  }

  return runInTransaction(async (session) => {
    const scheme = await TradeScheme.findById(schemeId).session(session || null).lean();
    if (!scheme) {
      const err = new Error('TradeScheme not found.');
      err.statusCode = 404;
      throw err;
    }

    const orders = await Order.find({
      status: { $ne: 'Cancelled' },
      'appliedSchemes.schemeId': scheme._id,
      createdAt: { $gte: normalizedFrom, $lte: normalizedTo },
    })
      .select('_id createdAt status appliedSchemes')
      .session(session || null)
      .lean();

    const compiled = processClaimReconciliation({
      orders,
      scheme,
      periodFrom: normalizedFrom,
      periodTo: normalizedTo,
    });

    const hasOverride =
      claimedAmountOverride !== null &&
      claimedAmountOverride !== undefined &&
      claimedAmountOverride !== '' &&
      Number.isFinite(Number(claimedAmountOverride)) &&
      Number(claimedAmountOverride) >= 0;

    const finalClaimedAmount = hasOverride ? round2(Number(claimedAmountOverride)) : compiled.claimedAmount;
    if (finalClaimedAmount <= 0 && compiled.orderCount === 0 && !hasOverride) {
      const err = new Error('No secondary orders with this scheme were found in the selected period.');
      err.statusCode = 400;
      throw err;
    }

    const [created] = await SchemeClaim.create(
      [
        {
          claimNumber: generateClaimNumber(),
          schemeId: scheme._id,
          schemeName: scheme.name || '',
          brand: String(brand || '').trim().slice(0, 80),
          periodFrom: normalizedFrom,
          periodTo: normalizedTo,
          orderIds: compiled.orderIds,
          orderCount: compiled.orderCount,
          claimedAmount: finalClaimedAmount,
          approvedAmount: 0,
          status: 'SUBMITTED',
          notes: String(notes || '').trim().slice(0, 500),
          submittedBy: actorId,
        },
      ],
      withSession(session)
    );

    await AuditLog.create(
      [
        {
          action: 'SCHEME_CLAIM_SUBMITTED',
          performedBy: actorId,
          targetId: created._id.toString(),
          details: {
            claimNumber: created.claimNumber,
            schemeId: scheme._id.toString(),
            schemeName: scheme.name,
            brand: created.brand,
            orderCount: created.orderCount,
            claimedAmount: created.claimedAmount,
          },
          ipAddress,
        },
      ],
      withSession(session)
    );

    return created;
  });
}

/**
 * Settles a SUBMITTED SchemeClaim -> SETTLED atomically with Credit/Debit Note reference.
 * Uses conditional status: 'SUBMITTED' filter to reject concurrent double-settlement with 409.
 */
async function settleSchemeClaimAtomic({
  claimId,
  approvedAmount = null,
  settlementNoteNumber = '',
  notes = '',
  actorId,
  ipAddress = '',
}) {
  return runInTransaction(async (session) => {
    const existing = await SchemeClaim.findById(claimId).session(session || null);
    if (!existing) {
      const err = new Error('Scheme claim not found.');
      err.statusCode = 404;
      throw err;
    }

    const finalApproved =
      approvedAmount !== null && approvedAmount !== undefined && approvedAmount !== ''
        ? round2(Number(approvedAmount))
        : round2(existing.claimedAmount);

    if (!Number.isFinite(finalApproved) || finalApproved < 0) {
      const err = new Error('approvedAmount must be a non-negative number.');
      err.statusCode = 400;
      throw err;
    }

    const cleanNoteNo = String(settlementNoteNumber || `CN-${existing.claimNumber}`).trim().toUpperCase().slice(0, 60);

    const settled = await SchemeClaim.findOneAndUpdate(
      { _id: existing._id, status: 'SUBMITTED' },
      {
        $set: {
          status: 'SETTLED',
          approvedAmount: finalApproved,
          settlementNoteNumber: cleanNoteNo,
          notes: notes ? String(notes).trim().slice(0, 500) : existing.notes,
          settledBy: actorId,
          settledAt: new Date(),
        },
      },
      withSession(session, { new: true })
    );

    if (!settled) {
      const err = new Error(`Scheme claim is already '${existing.status}' and cannot be settled again.`);
      err.statusCode = 409;
      throw err;
    }

    await AuditLog.create(
      [
        {
          action: 'SCHEME_CLAIM_SETTLED',
          performedBy: actorId,
          targetId: settled._id.toString(),
          details: {
            claimNumber: settled.claimNumber,
            claimedAmount: settled.claimedAmount,
            approvedAmount: finalApproved,
            settlementNoteNumber: cleanNoteNo,
          },
          ipAddress,
        },
      ],
      withSession(session)
    );

    return settled;
  });
}

/**
 * Rejects a SUBMITTED SchemeClaim -> REJECTED atomically.
 */
async function rejectSchemeClaimAtomic({ claimId, reason = '', actorId, ipAddress = '' }) {
  return runInTransaction(async (session) => {
    const existing = await SchemeClaim.findById(claimId).session(session || null);
    if (!existing) {
      const err = new Error('Scheme claim not found.');
      err.statusCode = 404;
      throw err;
    }

    const cleanReason = String(reason || 'Rejected by management').trim().slice(0, 300);
    const rejected = await SchemeClaim.findOneAndUpdate(
      { _id: existing._id, status: 'SUBMITTED' },
      {
        $set: {
          status: 'REJECTED',
          rejectionReason: cleanReason,
          settledBy: actorId,
          settledAt: new Date(),
        },
      },
      withSession(session, { new: true })
    );

    if (!rejected) {
      const err = new Error(`Scheme claim is already '${existing.status}' and cannot be rejected.`);
      err.statusCode = 409;
      throw err;
    }

    await AuditLog.create(
      [
        {
          action: 'SCHEME_CLAIM_REJECTED',
          performedBy: actorId,
          targetId: rejected._id.toString(),
          details: {
            claimNumber: rejected.claimNumber,
            rejectionReason: cleanReason,
          },
          ipAddress,
        },
      ],
      withSession(session)
    );

    return rejected;
  });
}

/**
 * Pure helper: calculates recommended loyalty points from net order value (default: 1 pt per ₹100).
 */
function calculateLoyaltyPoints({ netPayable, ratePer100 = 1 }) {
  const net = Number(netPayable);
  const rate = Number(ratePer100);
  if (!Number.isFinite(net) || net <= 0 || !Number.isFinite(rate) || rate <= 0) {
    return 0;
  }
  return Math.max(0, Math.floor(net / 100) * Math.floor(rate));
}

/**
 * Manually awards, adjusts, or expires Retailer loyalty points atomically (Admin/Boss/Manager only).
 * Enforces $gte guard when deducting points so loyaltyPoints never goes negative.
 */
async function adjustOrEarnLoyaltyAtomic({
  retailerId,
  type = 'EARN',
  points,
  description = '',
  reference = '',
  actorId,
  ipAddress = '',
}) {
  const allowedTypes = ['EARN', 'ADJUST', 'EXPIRE'];
  if (!allowedTypes.includes(type)) {
    const err = new Error(`Invalid loyalty ledger type '${type}'. Allowed: EARN, ADJUST, EXPIRE.`);
    err.statusCode = 400;
    throw err;
  }

  const numericPts = Math.round(Number(points));
  if (!Number.isFinite(numericPts) || numericPts === 0) {
    const err = new Error('Points must be a non-zero integer.');
    err.statusCode = 400;
    throw err;
  }
  if ((type === 'EARN' || type === 'EXPIRE') && numericPts < 0) {
    const err = new Error(`Points must be positive for type '${type}'.`);
    err.statusCode = 400;
    throw err;
  }

  const delta = type === 'EXPIRE' ? -Math.abs(numericPts) : numericPts;

  return runInTransaction(async (session, { registerCompensation }) => {
    const retailerExists = await Retailer.findById(retailerId).select('shopName loyaltyPoints').session(session || null).lean();
    if (!retailerExists) {
      const err = new Error('Retailer not found.');
      err.statusCode = 404;
      throw err;
    }

    const filter = delta < 0
      ? { _id: retailerId, loyaltyPoints: { $gte: Math.abs(delta) } }
      : { _id: retailerId };

    const updatedRetailer = await Retailer.findOneAndUpdate(
      filter,
      { $inc: { loyaltyPoints: delta } },
      withSession(session, { new: true })
    );

    if (!updatedRetailer) {
      const err = new Error(
        `Insufficient loyalty points balance for ${retailerExists.shopName} (Available: ${retailerExists.loyaltyPoints || 0}).`
      );
      err.statusCode = 400;
      throw err;
    }

    registerCompensation(async () => {
      await Retailer.findByIdAndUpdate(retailerId, { $inc: { loyaltyPoints: -delta } });
    });

    const [ledgerEntry] = await LoyaltyLedger.create(
      [
        {
          retailer: retailerId,
          type,
          points: delta,
          balanceAfter: Number(updatedRetailer.loyaltyPoints || 0),
          creditAppliedAmount: 0,
          reference: String(reference || '').trim().slice(0, 80),
          description: String(description || `Manual ${type.toLowerCase()} (${delta > 0 ? '+' : ''}${delta} pts)`).trim().slice(0, 300),
          createdBy: actorId,
        },
      ],
      withSession(session)
    );

    await AuditLog.create(
      [
        {
          action: 'LOYALTY_POINTS_ADJUSTED',
          performedBy: actorId,
          targetId: String(retailerId),
          details: {
            type,
            points: delta,
            balanceAfter: ledgerEntry.balanceAfter,
            reference: ledgerEntry.reference,
          },
          ipAddress,
        },
      ],
      withSession(session)
    );

    return { retailer: updatedRetailer, ledgerEntry };
  });
}

/**
 * Redeems Retailer loyalty points atomically with $gte guard and optional AR credit-note deduction.
 */
async function redeemLoyaltyPointsAtomic({
  retailerId,
  points,
  applyAsCreditNote = true,
  rupeePerPoint = 1,
  description = '',
  reference = '',
  actorId,
  ipAddress = '',
}) {
  const numericPts = Math.round(Number(points));
  const rate = Number(rupeePerPoint);
  if (!Number.isFinite(numericPts) || numericPts <= 0) {
    const err = new Error('Redemption points must be a positive integer.');
    err.statusCode = 400;
    throw err;
  }
  if (!Number.isFinite(rate) || rate <= 0) {
    const err = new Error('rupeePerPoint must be positive.');
    err.statusCode = 400;
    throw err;
  }

  const creditValue = applyAsCreditNote ? round2(numericPts * rate) : 0;

  return runInTransaction(async (session, { registerCompensation }) => {
    const existingRetailer = await Retailer.findById(retailerId)
      .select('shopName loyaltyPoints outstandingBalance')
      .session(session || null)
      .lean();
    if (!existingRetailer) {
      const err = new Error('Retailer not found.');
      err.statusCode = 404;
      throw err;
    }

    const updateDoc = {
      $inc: {
        loyaltyPoints: -numericPts,
        ...(creditValue > 0 ? { outstandingBalance: -creditValue } : {}),
      },
    };

    const updatedRetailer = await Retailer.findOneAndUpdate(
      { _id: retailerId, loyaltyPoints: { $gte: numericPts } },
      updateDoc,
      withSession(session, { new: true })
    );

    if (!updatedRetailer) {
      const err = new Error(
        `Insufficient loyalty points for redemption (Available: ${existingRetailer.loyaltyPoints || 0}, Requested: ${numericPts}).`
      );
      err.statusCode = 400;
      throw err;
    }

    registerCompensation(async () => {
      await Retailer.findByIdAndUpdate(retailerId, {
        $inc: {
          loyaltyPoints: numericPts,
          ...(creditValue > 0 ? { outstandingBalance: creditValue } : {}),
        },
      });
    });

    const [ledgerEntry] = await LoyaltyLedger.create(
      [
        {
          retailer: retailerId,
          type: 'REDEEM',
          points: -numericPts,
          balanceAfter: Number(updatedRetailer.loyaltyPoints || 0),
          creditAppliedAmount: creditValue,
          reference: String(reference || '').trim().slice(0, 80),
          description: String(
            description ||
              (creditValue > 0
                ? `Redeemed ${numericPts} pts as ₹${creditValue} credit-note deduction`
                : `Redeemed ${numericPts} loyalty pts`)
          ).trim().slice(0, 300),
          createdBy: actorId,
        },
      ],
      withSession(session)
    );

    await AuditLog.create(
      [
        {
          action: 'LOYALTY_POINTS_REDEEMED',
          performedBy: actorId,
          targetId: String(retailerId),
          details: {
            pointsRedeemed: numericPts,
            creditAppliedAmount: creditValue,
            balanceAfter: ledgerEntry.balanceAfter,
            outstandingBalanceAfter: updatedRetailer.outstandingBalance,
          },
          ipAddress,
        },
      ],
      withSession(session)
    );

    return { retailer: updatedRetailer, ledgerEntry };
  });
}

module.exports = {
  round2,
  processClaimReconciliation,
  createSchemeClaimAtomic,
  settleSchemeClaimAtomic,
  rejectSchemeClaimAtomic,
  calculateLoyaltyPoints,
  adjustOrEarnLoyaltyAtomic,
  redeemLoyaltyPointsAtomic,
};
