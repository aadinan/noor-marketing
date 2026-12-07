/**
 * Pure Overdue Credit Aging Calculator & WhatsApp Reminder Composer.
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

/**
 * Classifies retailers with outstanding balances into 0-30, 31-60, 61-90, and 90+ day buckets.
 */
function calculateCreditAging(retailers = [], now = new Date()) {
  const nowTime = now instanceof Date ? now.getTime() : new Date(now).getTime();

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

    // Reference date: lastPaymentDate, falling back to lastOrderDate or createdAt
    const referenceDateRaw =
      retailer.metrics?.lastPaymentDate || retailer.lastOrderDate || retailer.createdAt || now;
    const refTime = new Date(referenceDateRaw).getTime();
    const daysOutstanding = Math.max(0, Math.floor((nowTime - refTime) / MS_PER_DAY));
    const allowedDays = Number(retailer.metrics?.averagePaymentDays) || 30;
    const daysOverdue = Math.max(0, daysOutstanding - allowedDays);
    const bucket = getAgingBucket(daysOutstanding);
    const severity = getSeverity(daysOverdue, Boolean(retailer.creditFrozen));

    summary.totalOutstanding += balance;
    if (bucket === '0-30') summary.days0to30 += balance;
    else if (bucket === '31-60') summary.days31to60 += balance;
    else if (bucket === '61-90') summary.days61to90 += balance;
    else summary.days90plus += balance;

    if (daysOverdue > 0) summary.overdueCount += 1;
    if (severity === 'Critical') summary.criticalCount += 1;

    rows.push({
      _id: retailer._id,
      shopName: retailer.shopName,
      ownerName: retailer.ownerName,
      phoneNumber: retailer.phoneNumber,
      city: retailer.address?.city || '',
      outstandingBalance: balance,
      creditLimit: Number(retailer.creditLimit) || 0,
      creditFrozen: Boolean(retailer.creditFrozen),
      daysOutstanding,
      daysOverdue,
      bucket,
      severity,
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
