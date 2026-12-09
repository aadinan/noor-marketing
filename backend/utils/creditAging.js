/**
 * Pure Overdue Credit Aging Calculator & WhatsApp Reminder Composer.
 * Supports FIFO unpaid-order aging when order history is provided, with safe
 * fallback to retailer reference dates and Invalid Date guards.
 */

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function getAgingBucket(daysOutstanding) {
  if (daysOutstanding > 90) return '90+';
  if (daysOutstanding > 60) return '61-90';
  if (daysOutstanding > 30) return '31-60';
  return '0-30';
}

function getSeverity(daysOverdue, creditFrozen) {
  if (creditFrozen || daysOverdue > 60) return 'Critical';
  if (daysOverdue > 30) return 'High';
  if (daysOverdue > 0) return 'Watch';
  return 'Current';
}

function parseValidTimestamp(raw, fallbackTime) {
  if (raw === null || raw === undefined || raw === '') return fallbackTime;
  const ts = raw instanceof Date ? raw.getTime() : new Date(raw).getTime();
  return Number.isFinite(ts) ? ts : fallbackTime;
}

/**
 * Allocates a retailer's outstanding balance across newest-first approved orders
 * (FIFO settlement means the oldest orders are paid first, so the remaining unpaid
 * balance sits on the most recent orders; the oldest among those unpaid slices sets
 * the retailer's true daysOutstanding).
 */
function allocateFifoBalance(balance, orders, nowTime) {
  const bucketTotals = { '0-30': 0, '31-60': 0, '61-90': 0, '90+': 0 };
  if (!Array.isArray(orders) || orders.length === 0) {
    return null;
  }

  // Sort newest first so we walk back until cumulative order value covers balance
  const sorted = [...orders]
    .filter((o) => Number(o.netPayable) > 0)
    .sort((a, b) => parseValidTimestamp(b.createdAt, 0) - parseValidTimestamp(a.createdAt, 0));

  if (sorted.length === 0) return null;

  let remaining = balance;
  let oldestUnpaidTime = nowTime;

  for (const order of sorted) {
    if (remaining <= 0) break;
    const orderVal = Number(order.netPayable) || 0;
    const slice = Math.min(remaining, orderVal);
    const orderTime = parseValidTimestamp(order.createdAt, nowTime);
    const ageDays = Math.max(0, Math.floor((nowTime - orderTime) / MS_PER_DAY));
    const bucket = getAgingBucket(ageDays);
    bucketTotals[bucket] += slice;
    if (orderTime < oldestUnpaidTime) {
      oldestUnpaidTime = orderTime;
    }
    remaining -= slice;
  }

  // Any opening balance older than all recorded orders falls into the oldest order's bucket
  if (remaining > 0) {
    const ageDays = Math.max(0, Math.floor((nowTime - oldestUnpaidTime) / MS_PER_DAY));
    bucketTotals[getAgingBucket(ageDays)] += remaining;
  }

  return { bucketTotals, oldestUnpaidTime };
}

/**
 * Classifies retailers with outstanding balances into 0-30, 31-60, 61-90, and 90+ day buckets.
 * Optional `ordersByRetailer` (Map or plain object keyed by retailer _id) enables true FIFO aging.
 */
function calculateCreditAging(retailers = [], now = new Date(), ordersByRetailer = null) {
  const nowTime = parseValidTimestamp(now, Date.now());

  const summary = {
    days0to30: 0,
    days31to60: 0,
    days61to90: 0,
    days90plus: 0,
    totalOutstanding: 0,
    overdueCount: 0,
    criticalCount: 0,
  };

  const rows = [];

  for (const retailer of retailers) {
    const balance = Number(retailer.outstandingBalance) || 0;
    if (balance <= 0) continue;

    const retailerKey = String(retailer._id ?? '');
    const retailerOrders =
      retailer.unpaidOrders ||
      (ordersByRetailer instanceof Map
        ? ordersByRetailer.get(retailerKey)
        : ordersByRetailer?.[retailerKey]) ||
      null;

    const fifo = allocateFifoBalance(balance, retailerOrders, nowTime);

    let refTime;
    if (fifo) {
      refTime = fifo.oldestUnpaidTime;
      summary.days0to30 += fifo.bucketTotals['0-30'];
      summary.days31to60 += fifo.bucketTotals['31-60'];
      summary.days61to90 += fifo.bucketTotals['61-90'];
      summary.days90plus += fifo.bucketTotals['90+'];
    } else {
      const referenceDateRaw =
        retailer.metrics?.lastPaymentDate || retailer.lastOrderDate || retailer.createdAt || nowTime;
      refTime = parseValidTimestamp(referenceDateRaw, nowTime);
    }

    const daysOutstanding = Math.max(0, Math.floor((nowTime - refTime) / MS_PER_DAY));
    const allowedDaysRaw = retailer.creditTermsDays ?? retailer.metrics?.averagePaymentDays ?? 30;
    const allowedDays = Number.isFinite(Number(allowedDaysRaw)) ? Math.max(0, Number(allowedDaysRaw)) : 30;
    const daysOverdue = Math.max(0, daysOutstanding - allowedDays);
    const bucket = getAgingBucket(daysOutstanding);
    const severity = getSeverity(daysOverdue, Boolean(retailer.creditFrozen));

    summary.totalOutstanding += balance;
    if (!fifo) {
      if (bucket === '0-30') summary.days0to30 += balance;
      else if (bucket === '31-60') summary.days31to60 += balance;
      else if (bucket === '61-90') summary.days61to90 += balance;
      else summary.days90plus += balance;
    }

    if (daysOverdue > 0) summary.overdueCount += 1;
    if (severity === 'Critical') summary.criticalCount += 1;

    rows.push({
      _id: retailer._id,
      shopName: retailer.shopName,
      ownerName: retailer.ownerName,
      phoneNumber: retailer.phoneNumber,
      city: retailer.address?.city || '',
      outstandingBalance: balance,
      creditLimit: Number(retailer.creditLimit ?? 0),
      creditTermsDays: allowedDays,
      creditFrozen: Boolean(retailer.creditFrozen),
      daysOutstanding,
      daysOverdue,
      bucket,
      severity,
      fifoBuckets: fifo ? fifo.bucketTotals : null,
      referenceDate: new Date(refTime).toISOString(),
    });
  }

  // Sort most overdue & highest balance first
  rows.sort((a, b) => b.daysOverdue - a.daysOverdue || b.outstandingBalance - a.outstandingBalance);

  return { summary, retailers: rows };
}

function buildPaymentReminderMessage(retailerRow) {
  const amountStr = `₹${Number(retailerRow.outstandingBalance || 0).toLocaleString('en-IN')}`;
  const overdueClause =
    retailerRow.daysOverdue > 0
      ? ` (overdue by ${retailerRow.daysOverdue} days)`
      : ` (${retailerRow.daysOutstanding} days outstanding)`;

  return [
    `Hello ${retailerRow.ownerName || retailerRow.shopName},`,
    `This is a polite payment reminder from *Noor Marketing*.`,
    `Your current outstanding balance for *${retailerRow.shopName}* is *${amountStr}*${overdueClause}.`,
    `Kindly arrange settlement via Cash/UPI/NEFT at your earliest convenience to keep your credit line active.`,
    `Thank you!`,
  ].join('\n');
}

module.exports = {
  getAgingBucket,
  calculateCreditAging,
  buildPaymentReminderMessage,
};
