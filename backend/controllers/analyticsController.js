const Order = require('../models/Order');
const Retailer = require('../models/Retailer');
const Product = require('../models/Product');
const {
  getUnifiedCollectionTotals,
  getUnifiedDailyCollectionSeries,
} = require('../services/ledgerService');

exports.getBossAnalytics = async (req, res) => {
  try {
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

    // 1. HEADLINES & 2. 7-DAY TREND (run in parallel; unified Payment + Collection inflows)
    const [totalSales, totalCollected, totalDebt, salesTrend, collectionTrend] = await Promise.all([
      Order.aggregate([
        { $match: { status: { $nin: ['Cancelled', 'Pending'] } } },
        { $group: { _id: null, total: { $sum: '$netPayable' } } },
      ]),
      getUnifiedCollectionTotals(),
      Retailer.aggregate([
        { $match: { isActive: { $ne: false } } },
        { $group: { _id: null, total: { $sum: '$outstandingBalance' } } },
      ]),
      Order.aggregate([
        { $match: { createdAt: { $gte: sevenDaysAgo }, status: { $nin: ['Cancelled', 'Pending'] } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'Asia/Kolkata' } },
            sales: { $sum: '$netPayable' },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      getUnifiedDailyCollectionSeries(sevenDaysAgo),
    ]);

    // Merge union of dates from sales and collections
    const dateSet = new Set([
      ...salesTrend.map((s) => s._id),
      ...collectionTrend.map((c) => c._id),
    ]);
    const salesMap = new Map(salesTrend.map((s) => [s._id, s.sales || 0]));
    const collectionMap = new Map(collectionTrend.map((c) => [c._id, c.total || 0]));

    const graphData = Array.from(dateSet)
      .sort()
      .map((date) => ({
        date,
        Sales: salesMap.get(date) || 0,
        Collection: collectionMap.get(date) || 0,
      }));

    res.json({
      headlines: {
        sales: totalSales[0]?.total || 0,
        collected: totalCollected?.grandTotal || 0,
        debt: totalDebt[0]?.total || 0,
      },
      graphData,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc  Scientific Reorder Report - ABC Analysis of LOW/CRITICAL stock items
// @route GET /api/analytics/reorder
// @access Private (Manager, Boss, Admin)
exports.getReorderReport = async (req, res) => {
  try {
    // Match real Product schema fields: inventory.restockStatus, metrics.reorderPoint, inventory.alertLevel
    const lowStockProducts = await Product.find({
      isActive: { $ne: false },
      $or: [
        { 'inventory.restockStatus': { $in: ['LOW', 'CRITICAL'] } },
        { 'inventory.stockCount': { $lte: 0 } },
        {
          $expr: {
            $lte: [
              '$inventory.stockCount',
              { $ifNull: ['$metrics.reorderPoint', { $ifNull: ['$inventory.alertLevel', 10] }] },
            ],
          },
        },
      ],
    })
      .sort({ mrp: -1 })
      .limit(200)
      .select('name sku brand mrp inventory metrics category')
      .lean();

    const total = lowStockProducts.length;

    if (total === 0) {
      return res.json({
        success: true,
        summary: { totalLowStock: 0, aClassCritical: 0, bClassHigh: 0, cClassNormal: 0 },
        aClass: [],
        bClass: [],
        cClass: [],
        shoppingList: [],
      });
    }

    // ABC Classification: prefer computed metrics.classification when present, else 20/30/50 fallback
    const aClassCount = Math.max(1, Math.ceil(total * 0.2));
    const bClassCount = Math.max(1, Math.ceil(total * 0.3));

    const classified = lowStockProducts.map((p, i) => {
      let classification = ['A', 'B', 'C'].includes(p.metrics?.classification)
        ? p.metrics.classification
        : i < aClassCount
          ? 'A'
          : i < aClassCount + bClassCount
            ? 'B'
            : 'C';

      const currentStock = p.inventory?.stockCount ?? 0;
      const reorderLevel = p.metrics?.reorderPoint ?? p.inventory?.alertLevel ?? 10;
      const suggestedOrderQty = Math.max(reorderLevel * 2 - currentStock, Math.max(1, reorderLevel));
      const restockStatus = p.inventory?.restockStatus || (currentStock <= 0 ? 'CRITICAL' : 'LOW');

      return {
        _id: p._id,
        name: p.name,
        sku: p.sku,
        brand: p.brand,
        category: p.category,
        mrp: p.mrp,
        currentStock,
        reorderLevel,
        reorderPoint: reorderLevel,
        restockStatus,
        stockStatus: restockStatus, // backward-compatible alias
        classification,
        urgency: classification === 'A' ? 'CRITICAL' : classification === 'B' ? 'HIGH' : 'NORMAL',
        suggestedOrderQty,
      };
    });

    const aClass = classified.filter((p) => p.classification === 'A');
    const bClass = classified.filter((p) => p.classification === 'B');
    const cClass = classified.filter((p) => p.classification === 'C');

    res.json({
      success: true,
      summary: {
        totalLowStock: total,
        aClassCritical: aClass.length,
        bClassHigh: bClass.length,
        cClassNormal: cClass.length,
      },
      aClass,
      bClass,
      cClass,
      shoppingList: aClass.map((p) => ({
        sku: p.sku,
        name: p.name,
        brand: p.brand,
        currentStock: p.currentStock,
        reorderQty: p.suggestedOrderQty,
        estimatedCost: p.mrp * p.suggestedOrderQty,
        urgency: 'CRITICAL',
      })),
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};