const Delivery = require('../models/Delivery');
const { completeDeliveryAtomic } = require('../services/orderService');
const { getPaginationParams } = require('../utils/sanitizeQuery');

exports.getDeliveryList = async (req, res) => {
  try {
    const { limit, skip } = getPaginationParams(req, 100, 200);
    const deliveries = await Delivery.find({
      salesman: req.user._id,
      status: { $in: ['PENDING', 'OUT_FOR_DELIVERY'] }
    })
      .populate('order')
      .populate('retailer', 'shopName ownerName phoneNumber address')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();
    res.json({ success: true, data: deliveries });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.markDelivered = async (req, res) => {
  try {
    const { paymentCollected, paymentMode, driverNotes, proofDescription } = req.body || {};
    const delivery = await completeDeliveryAtomic({
      deliveryId: req.params.id,
      actorId: req.user._id || req.user.id,
      actorRole: req.user?.role,
      paymentCollected,
      paymentMode,
      driverNotes,
      proofDescription,
      ipAddress: req.ip,
    });

    res.json({ success: true, message: 'Delivery marked as completed', data: delivery });
  } catch (err) {
    res.status(err.statusCode || 500).json({ message: err.message });
  }
};

exports.getDeliveryHistory = async (req, res) => {
  try {
    const { limit, skip } = getPaginationParams(req, 100, 200);
    const deliveries = await Delivery.find({
      salesman: req.user._id,
      status: 'DELIVERED'
    })
      .populate('order')
      .populate('retailer', 'shopName ownerName phoneNumber address')
      .sort({ deliveredAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();
    res.json({ success: true, data: deliveries });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.getAllDeliveries = async (req, res) => {
  try {
    const { limit, skip } = getPaginationParams(req, 100, 200);
    const deliveries = await Delivery.find()
      .populate('order')
      .populate('retailer', 'shopName ownerName phoneNumber address')
      .populate('salesman', 'username')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();
    res.json({ success: true, data: deliveries });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
