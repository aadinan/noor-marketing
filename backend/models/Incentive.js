const mongoose = require('mongoose');
const IncentiveSchema = new mongoose.Schema({
  salesman: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order' },
  amount: { type: Number, required: true, min: 0 },
  percentage: { type: Number, min: 0 },
  type: { type: String, enum: ['Order Commission', 'Monthly Target', 'Bonus'], default: 'Order Commission' },
  paidStatus: { type: String, enum: ['Unpaid', 'Paid'], default: 'Unpaid' },
  month: { type: Number },
  year: { type: Number },
  notes: { type: String }
}, { timestamps: true });

IncentiveSchema.index({ salesman: 1, paidStatus: 1, createdAt: -1 });
IncentiveSchema.index({ order: 1 });

module.exports = mongoose.model('Incentive', IncentiveSchema);
