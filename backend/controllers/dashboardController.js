const Order = require('../models/Order');
const Payment = require('../models/Payment');
const Product = require('../models/Product');
const Retailer = require('../models/Retailer');
const Quotation = require('../models/Quotation');
const CreditRequest = require('../models/CreditRequest');
const User = require('../models/User');
const { getIstDayRange } = require('../utils/geofence');
const {
  getUnifiedCollectionTotals,
  getUnifiedDailyCollectionSeries,
} = require('../services/ledgerService');

function formatDateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Pure helper: turns grouped YYYY-MM-DD aggregation rows into a contiguous 7-day chart series.
 */
function buildSevenDaySeries(orderRows = [], paymentRows = [], now = new Date()) {
  const orderMap = new Map(orderRows.map((r) => [r._id, Number(r.total) || 0]));
  const paymentMap = new Map(paymentRows.map((r) => [r._id, Number(r.total) || 0]));

  const graphData = [];
  for (let i = 6; i >= 0; i--) {
    const day = new Date(now);
    day.setDate(day.getDate() - i);
    day.setHours(0, 0, 0, 0);
    const key = formatDateKey(day);

    graphData.push({
      date: day.toLocaleDateString('en-IN', { weekday: 'short' }),
      Sales: orderMap.get(key) || 0,
      Collection: paymentMap.get(key) || 0,
    });
  }
  return graphData;
}

/**
 * Executes grouped Order + unified Payment/Collection aggregations instead of 14 per-day queries.
 */
async function getSevenDayTrend() {
  const { startUtc } = getIstDayRange();
  const startDate = new Date(startUtc.getTime() - 6 * 24 * 60 * 60 * 1000);

  const [orderRows, paymentRows] = await Promise.all([
    Order.aggregate([
      { $match: { createdAt: { $gte: startDate }, status: { $nin: ['Cancelled', 'Pending'] } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'Asia/Kolkata' } },
          total: { $sum: '$netPayable' },
        },
      },
    ]),
    getUnifiedDailyCollectionSeries(startDate),
  ]);

  return buildSevenDaySeries(orderRows, paymentRows);
}

// @desc    Get Boss/Admin Dashboard Stats (single $facet for orders + unified ledger KPIs)
// @route   GET /api/dashboard/boss
// @access  Private (Boss, Admin)
exports.getDashboardStats = async (req, res) => {
  try {
    const { startUtc: today } = getIstDayRange();

    const thirtyDaysAgo = new Date(); thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const sixtyDaysAgo = new Date(); sixtyDaysAgo.setDate(sixtyDaysAgo.getDate() - 60);
    const ninetyDaysAgo = new Date(); ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);

    const [
      orderFacetResult,
      dailyCollections,
      totalDebts,
      lowStock,
      graphData,
    ] = await Promise.all([
      Order.aggregate([
        { $match: { status: { $nin: ['Cancelled', 'Pending'] } } },
        {
          $facet: {
            dailyStats: [
              { $match: { createdAt: { $gte: today } } },
              {
                $group: {
                  _id: null,
                  totalRevenue: { $sum: '$netPayable' },
                  totalIncentives: { $sum: '$staffIncentiveAmount' },
                  orderCount: { $sum: 1 },
                },
              },
            ],
            brandStats: [
              { $unwind: '$items' },
              {
                $lookup: {
                  from: 'products',
                  localField: 'items.product',
                  foreignField: '_id',
                  as: 'productDetails',
                },
              },
              { $unwind: '$productDetails' },
              {
                $group: {
                  _id: '$productDetails.brand',
                  totalSold: { $sum: '$items.subTotal' },
                  quantity: { $sum: '$items.quantity' },
                },
              },
              { $sort: { totalSold: -1 } },
            ],
            agingData: [
              {
                $group: {
                  _id: null,
                  days30: { $sum: { $cond: [{ $gte: ['$createdAt', thirtyDaysAgo] }, '$netPayable', 0] } },
                  days60: {
                    $sum: {
                      $cond: [
                        { $and: [{ $gte: ['$createdAt', sixtyDaysAgo] }, { $lt: ['$createdAt', thirtyDaysAgo] }] },
                        '$netPayable',
                        0,
                      ],
                    },
                  },
                  days90: {
                    $sum: {
                      $cond: [
                        { $and: [{ $gte: ['$createdAt', ninetyDaysAgo] }, { $lt: ['$createdAt', sixtyDaysAgo] }] },
                        '$netPayable',
                        0,
                      ],
                    },
                  },
                  days90plus: { $sum: { $cond: [{ $lt: ['$createdAt', ninetyDaysAgo] }, '$netPayable', 0] } },
                },
              },
            ],
          },
        },
      ]),
      getUnifiedCollectionTotals({ startDate: today }),
      Retailer.aggregate([
        { $group: { _id: null, outstanding: { $sum: '$outstandingBalance' } } },
      ]),
      Product.find({ 'inventory.stockCount': { $lt: 20 } })
        .select('name brand inventory sku')
        .limit(5)
        .lean(),
      getSevenDayTrend(),
    ]);

    const facets = orderFacetResult[0] || {};
    const dailyStats = facets.dailyStats || [];
    const brandStats = facets.brandStats || [];
    const agingData = facets.agingData || [];

    res.json({
      success: true,
      today: {
        revenue: dailyStats[0]?.totalRevenue || 0,
        incentivesOwed: dailyStats[0]?.totalIncentives || 0,
        orders: dailyStats[0]?.orderCount || 0,
        collected: dailyCollections?.grandTotal || 0,
        outstandingDebts: totalDebts[0]?.outstanding || 0,
      },
      brands: brandStats,
      inventoryAlerts: lowStock,
      graphData,
      agingLedger: agingData[0] || { days30: 0, days60: 0, days90: 0, days90plus: 0 },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get Manager Dashboard Stats
// @route   GET /api/dashboard/manager
// @access  Private (Manager)
exports.getManagerDashboard = async (req, res) => {
  try {
    const [pendingQuotations, pendingCreditRequests, pendingCreditOrders] = await Promise.all([
      Quotation.find({ status: 'PENDING_APPROVAL' })
        .populate('salesman', 'username')
        .populate('retailer', 'shopName')
        .sort({ createdAt: -1 })
        .limit(100)
        .lean(),
      CreditRequest.find({ status: 'PENDING' })
        .populate('retailer', 'shopName')
        .populate('requestedBy', 'username')
        .sort({ createdAt: -1 })
        .limit(100)
        .lean(),
      Order.find({ status: 'Pending' })
        .populate('retailer', 'shopName ownerName creditLimit outstandingBalance')
        .populate('salesman', 'username')
        .sort({ createdAt: -1 })
        .limit(100)
        .lean(),
    ]);

    // Filter spot discounts from the already-fetched pendingQuotations (saves 1 DB roundtrip)
    const spotDiscountRequests = pendingQuotations.filter((q) => q.marginStatus === 'Low_Margin');

    res.json({
      success: true,
      pendingQuotations,
      pendingCreditRequests,
      pendingCreditOrders,
      spotDiscountRequests,
      counts: {
        quotations: pendingQuotations.length,
        creditRequests: pendingCreditRequests.length,
        pendingCreditOrders: pendingCreditOrders.length,
        spotDiscounts: spotDiscountRequests.length,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get Warehouse Dashboard Stats
// @route   GET /api/dashboard/warehouse
// @access  Private (Warehouse)
exports.getWarehouseDashboard = async (req, res) => {
  try {
    const pendingOrders = await Order.find({ status: { $in: ['Pending', 'Processing'] } })
      .populate('retailer', 'shopName ownerName address')
      .populate('items.product', 'name sku inventory')
      .sort({ createdAt: 1 })
      .limit(100)
      .lean();

    res.json({
      success: true,
      pendingOrders,
      queueCount: pendingOrders.length,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get Salesman Dashboard Stats
// @route   GET /api/dashboard/salesman
// @access  Private (Salesman)
exports.getSalesmanDashboard = async (req, res) => {
  try {
    const { startUtc: today } = getIstDayRange();

    const [orders, payments, unifiedCollections] = await Promise.all([
      Order.find({ salesman: req.user._id, createdAt: { $gte: today } })
        .populate('retailer', 'shopName')
        .sort({ createdAt: -1 })
        .limit(100)
        .lean(),
      Payment.find({ collectedBy: req.user._id, createdAt: { $gte: today } })
        .populate('retailer', 'shopName')
        .sort({ createdAt: -1 })
        .limit(100)
        .lean(),
      getUnifiedCollectionTotals({ startDate: today, salesmanId: req.user._id }),
    ]);

    const totalOrders = orders.reduce((acc, curr) => acc + (curr.netPayable || 0), 0);
    const totalCollected = unifiedCollections?.grandTotal ?? payments.reduce((acc, curr) => acc + (curr.amount || 0), 0);

    res.json({
      success: true,
      today: {
        totalOrdersValue: totalOrders,
        totalCollectedValue: totalCollected,
        orderCount: orders.length,
        paymentCount: payments.length,
      },
      routingFlags: {
        canAddOrder: true,
        canAddShop: true,
        canViewStock: true,
        canViewEod: true,
        offlineSyncEnabled: true,
      },
      orders,
      payments,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get Admin HQ Dashboard Stats (single $facet for today orders + 2-query 7-day trend)
// @route   GET /api/dashboard/admin
// @access  Private (Admin only)
exports.getAdminDashboard = async (req, res) => {
  try {
    const { startUtc: today } = getIstDayRange();

    const [
      todayOrderFacet,
      dailyCollections,
      usersByRole,
      totalRetailers,
      outstandingDebts,
      graphData,
    ] = await Promise.all([
      Order.aggregate([
        { $match: { createdAt: { $gte: today }, status: { $nin: ['Cancelled', 'Pending'] } } },
        {
          $facet: {
            dailyStats: [
              { $group: { _id: null, revenue: { $sum: '$netPayable' }, orders: { $sum: 1 } } },
            ],
            repLeaderboard: [
              { $group: { _id: '$salesman', totalSales: { $sum: '$netPayable' }, orderCount: { $sum: 1 } } },
              { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'repInfo' } },
              { $unwind: { path: '$repInfo', preserveNullAndEmptyArrays: true } },
              { $sort: { totalSales: -1 } },
              { $limit: 10 },
              { $project: { username: '$repInfo.username', totalSales: 1, orderCount: 1 } },
            ],
            topProducts: [
              { $unwind: '$items' },
              { $group: { _id: '$items.product', totalQty: { $sum: '$items.quantity' }, totalRevenue: { $sum: '$items.subTotal' } } },
              { $lookup: { from: 'products', localField: '_id', foreignField: '_id', as: 'productInfo' } },
              { $unwind: { path: '$productInfo', preserveNullAndEmptyArrays: true } },
              { $sort: { totalRevenue: -1 } },
              { $limit: 5 },
              { $project: { name: '$productInfo.name', totalQty: 1, totalRevenue: 1 } },
            ],
          },
        },
      ]),
      getUnifiedCollectionTotals({ startDate: today }),
      User.aggregate([
        { $match: { isActive: { $ne: false } } },
        { $group: { _id: '$role', count: { $sum: 1 } } },
      ]),
      Retailer.countDocuments({ isActive: { $ne: false } }),
      Retailer.aggregate([
        { $match: { isActive: { $ne: false } } },
        {
          $group: {
            _id: null,
            total: { $sum: '$outstandingBalance' },
            count: { $sum: { $cond: [{ $gt: ['$outstandingBalance', 0] }, 1, 0] } },
          },
        },
      ]),
      getSevenDayTrend(),
    ]);

    const facets = todayOrderFacet[0] || {};
    const dailyStats = facets.dailyStats || [];
    const repLeaderboard = facets.repLeaderboard || [];
    const topProducts = facets.topProducts || [];

    res.json({
      success: true,
      today: {
        revenue: dailyStats[0]?.revenue || 0,
        orders: dailyStats[0]?.orders || 0,
        collected: dailyCollections?.grandTotal || 0,
        outstandingDebts: outstandingDebts[0]?.total || 0,
        shopsWithDebt: outstandingDebts[0]?.count || 0,
      },
      repLeaderboard,
      topProducts,
      usersByRole,
      totalRetailers,
      graphData,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.buildSevenDaySeries = buildSevenDaySeries;