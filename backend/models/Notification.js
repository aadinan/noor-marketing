const mongoose = require('mongoose');
const NotificationSchema = new mongoose.Schema({
  recipientRole: { type: String, enum: ['Boss', 'Manager', 'Admin', 'Salesman', 'Warehouse'] },
  recipientId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  type: { type: String, required: true },
  title: { type: String, required: true },
  message: { type: String, required: true },
  relatedId: { type: String },
  relatedModel: { type: String },
  isRead: { type: Boolean, default: false, index: true }
}, { timestamps: true });

NotificationSchema.index({ recipientId: 1, isRead: 1, createdAt: -1 });
NotificationSchema.index({ recipientRole: 1, isRead: 1, createdAt: -1 });

module.exports = mongoose.model('Notification', NotificationSchema);
