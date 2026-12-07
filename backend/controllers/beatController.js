const Retailer = require('../models/Retailer');
const BeatCheckIn = require('../models/BeatCheckIn');
const AuditLog = require('../models/AuditLog');
const { evaluateGeofence, optimizeBeatRoute, isValidCoordinate } = require('../utils/geofence');

// @desc    Get optimized daily beat route & check-in progress for today
// @route   GET /api/beats/today
// @access  Private (Salesman, Manager, Boss, Admin)
exports.getTodayBeat = async (req, res) => {
  try {
    const query = req.sanitizedQuery || req.query || {};
    const origin =
      query.lat !== undefined && query.lng !== undefined
        ? { lat: Number(query.lat), lng: Number(query.lng) }
        : null;

    const userId = req.user._id || req.user.id;
    const isSalesman = req.user.role === 'Salesman';

    // Prefer assigned retailers for Salesman; fall back to all active shops if none assigned yet
    let retailers = [];
    if (isSalesman) {
      retailers = await Retailer.find({ assignedSalesman: userId, isActive: { $ne: false } })
        .select('shopName ownerName phoneNumber address gpsLocation outstandingBalance creditLimit creditFrozen lastVisitDate lastOrderDate')
        .lean();
    }
    if (retailers.length === 0) {
      retailers = await Retailer.find({ isActive: { $ne: false } })
        .select('shopName ownerName phoneNumber address gpsLocation outstandingBalance creditLimit creditFrozen lastVisitDate lastOrderDate')
        .limit(50)
        .lean();
    }

    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const checkInFilter = { checkInAt: { $gte: startOfDay } };
    if (isSalesman) checkInFilter.salesman = userId;

    const todaysCheckIns = await BeatCheckIn.find(checkInFilter)
      .sort({ checkInAt: -1 })
      .lean();

    const checkInByRetailer = new Map();
    for (const ci of todaysCheckIns) {
      const key = String(ci.retailer);
      if (!checkInByRetailer.has(key)) {
        checkInByRetailer.set(key, ci);
      }
    }

    const optimizedStops = optimizeBeatRoute(
      retailers,
      isValidCoordinate(origin) ? origin : null
    ).map((stop) => {
      const ci = checkInByRetailer.get(String(stop._id)) || null;
      return {
        ...stop,
        checkedInToday: Boolean(ci),
        todayCheckIn: ci,
      };
    });

    const visitedCount = optimizedStops.filter((s) => s.checkedInToday).length;
    const verifiedCount = optimizedStops.filter((s) => s.todayCheckIn?.geofenceVerified).length;

    res.json({
      success: true,
      date: startOfDay.toISOString(),
      summary: {
        totalStops: optimizedStops.length,
        visitedCount,
        verifiedCount,
        remainingCount: Math.max(0, optimizedStops.length - visitedCount),
      },
      stops: optimizedStops,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Record geofenced check-in at a retailer shop
// @route   POST /api/beats/check-in
// @access  Private (Salesman, Manager, Boss, Admin)
exports.checkInAtRetailer = async (req, res) => {
  try {
    const { retailerId, lat, lng, visitOutcome = 'CHECK_IN', notes = '' } = req.body || {};

    if (!retailerId) {
      return res.status(400).json({ success: false, message: 'retailerId is required' });
    }

    const userCoord = { lat: Number(lat), lng: Number(lng) };
    if (!isValidCoordinate(userCoord)) {
      return res.status(400).json({ success: false, message: 'Valid GPS coordinates (lat, lng) are required' });
    }

    const retailer = await Retailer.findById(retailerId);
    if (!retailer) {
      return res.status(404).json({ success: false, message: 'Retailer not found' });
    }

    const geo = evaluateGeofence(retailer.gpsLocation, userCoord);
    const userId = req.user._id || req.user.id;

    const checkIn = await BeatCheckIn.create({
      salesman: userId,
      retailer: retailer._id,
      coordinates: userCoord,
      distanceMeters: geo.distanceMeters,
      geofenceVerified: geo.verified,
      visitOutcome,
      notes: String(notes || '').slice(0, 500),
      checkInAt: new Date(),
    });

    await Retailer.findByIdAndUpdate(retailer._id, {
      $set: { lastVisitDate: new Date() },
      $inc: { visitCount: 1 },
    });

    AuditLog.create({
      action: 'BEAT_CHECK_IN',
      performedBy: userId,
      targetId: String(retailer._id),
      details: {
        shopName: retailer.shopName,
        geofenceVerified: geo.verified,
        distanceMeters: geo.distanceMeters,
        visitOutcome,
      },
      ipAddress: req.ip,
    }).catch(() => {});

    res.status(201).json({
      success: true,
      message: geo.reason,
      geofence: geo,
      checkIn,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get recent beat check-in history
// @route   GET /api/beats/history
// @access  Private (Salesman, Manager, Boss, Admin)
exports.getBeatHistory = async (req, res) => {
  try {
    const query = req.sanitizedQuery || req.query || {};
    const filter = {};
    if (req.user.role === 'Salesman') {
      filter.salesman = req.user._id || req.user.id;
    } else if (query.salesmanId) {
      filter.salesman = query.salesmanId;
    }

    const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
    const history = await BeatCheckIn.find(filter)
      .populate('retailer', 'shopName ownerName address')
      .populate('salesman', 'username role')
      .sort({ checkInAt: -1 })
      .limit(limit)
      .lean();

    res.json({ success: true, data: history });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
