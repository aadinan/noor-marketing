const Order = require('../models/Order');
const Product = require('../models/Product');

/**
 * Pure ABC velocity & Dynamic Reorder Point (ROP) calculation for one product.
 * Uses nullish coalescing (`??`) so explicit 0 values are preserved.
 */
function classifyProductInventory(product, totalSold30d = 0) {
  const dailySales = (Number(totalSold30d) || 0) / 30;

  let classification = 'C';
  if (dailySales >= 1.0) classification = 'A';
  else if (dailySales >= 0.3) classification = 'B';
  else if (dailySales > 0) classification = 'C';
  else classification = 'Dead';

  const leadTime = Number(product.metrics?.leadTimeDays ?? 7);
  const safetyBuffer = Number(product.metrics?.safetyStock ?? 5);
  const reorderPoint = Math.ceil(dailySales * leadTime + safetyBuffer);

  const stockCount = Number(product.inventory?.stockCount ?? 0);
  const maxCapacity = Number(product.inventory?.maxCapacity ?? 500);

  let restockStatus = 'OK';
  if (stockCount <= 0) {
    restockStatus = 'CRITICAL';
  } else if (stockCount <= reorderPoint && classification !== 'Dead') {
    restockStatus = 'LOW';
  } else if ((classification === 'Dead' && stockCount > 0) || stockCount > maxCapacity) {
    restockStatus = 'OVERSTOCK';
  }

  const alert =
    stockCount <= reorderPoint && classification !== 'Dead'
      ? {
          product: product.name,
          sku: product.sku,
          currentStock: stockCount,
          reorderLevel: reorderPoint,
          velocity: classification,
          message: `Urgent! ${product.name} (Class ${classification}) is at or below reorder point (${reorderPoint}).`,
        }
      : null;

  return {
    averageDailySales: Number(dailySales.toFixed(2)),
    classification,
    reorderPoint,
    restockStatus,
    alert,
  };
}

/**
 * Runs ABC Velocity & Reorder Point analysis across all products using
 * 1 Order.aggregate + 1 Product.bulkWrite (eliminates N+1 query loop).
 * Excludes Cancelled and Pending (unapproved credit-hold) orders.
 */
const runInventoryAnalysis = async () => {
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
  const now = new Date();

  const [products, salesByProductRows] = await Promise.all([
    Product.find().lean(),
    Order.aggregate([
      {
        $match: {
          createdAt: { $gte: thirtyDaysAgo },
          status: { $nin: ['Cancelled', 'Pending'] },
        },
      },
      { $unwind: '$items' },
      {
        $group: {
          _id: '$items.product',
          totalQty: { $sum: '$items.quantity' },
        },
      },
    ]),
  ]);

  const soldMap = new Map(
    salesByProductRows.map((row) => [String(row._id), Number(row.totalQty) || 0])
  );

  const alerts = [];
  const bulkOps = [];

  for (const product of products) {
    const totalSold = soldMap.get(String(product._id)) || 0;
    const analysis = classifyProductInventory(product, totalSold);

    if (analysis.alert) {
      alerts.push(analysis.alert);
    }

    bulkOps.push({
      updateOne: {
        filter: { _id: product._id },
        update: {
          $set: {
            'metrics.averageDailySales': analysis.averageDailySales,
            'metrics.classification': analysis.classification,
            'metrics.reorderPoint': analysis.reorderPoint,
            'metrics.lastAnalyzed': now,
            'inventory.restockStatus': analysis.restockStatus,
          },
        },
      },
    });
  }

  if (bulkOps.length > 0) {
    await Product.bulkWrite(bulkOps, { ordered: false });
  }

  return alerts;
};

module.exports = {
  runInventoryAnalysis,
  classifyProductInventory,
};
