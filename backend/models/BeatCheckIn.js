const mongoose = require('mongoose');

const BeatCheckInSchema = new mongoose.Schema({
  salesman: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  retailer: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Retailer',
    required: true,
    index: true,
  },
  coordinates: {
    lat: { type: Number, required: true },
    lng: { type: Number, required: true },
  },
  distanceMeters: { type: Number, default: null },
  geofenceVerified: { type: Boolean, default: false },
  visitOutcome: {
    type: String,
    enum: ['ORDER_BOOKED', 'PAYMENT_COLLECTED', 'FOLLOW_UP', 'SHOP_CLOSED', 'CHECK_IN'],
    default: 'CHECK_IN',
  },
  notes: { type: String, trim: true, default: '' },
  checkInAt: { type: Date, default: Date.now, index: true },
}, { timestamps: true });

BeatCheckInSchema.index({ salesman: 1, checkInAt: -1 });
BeatCheckInSchema.index({ retailer: 1, checkInAt: -1 });

module.exports = mongoose.model('BeatCheckIn', BeatCheckInSchema);
