const Estimate = require('../models/Estimate');
const Product = require('../models/Product');
const { createOrderAtomic } = require('../services/orderService');
const { withSession } = require('../utils/transaction');

exports.createEstimate = async (req, res) => {
  try {
    const { retailerId, customerInfo, items, discountPercent, notes } = req.body;
    
    // Auto-generate estimateNumber
    const year = new Date().getFullYear();
    const count = await Estimate.countDocuments() + 1;
    const estimateNumber = `EST-${year}-${count.toString().padStart(4, '0')}`;
    
    let totalAmount = 0;
    const estimateItems = [];
    
    const productIds = items.map(item => item.product);
    const products = await Product.find({ _id: { $in: productIds } });
    
    for (const item of items) {
      const product = products.find(p => p._id.toString() === item.product);
      if (!product) return res.status(400).json({ message: `Product ${item.product} not found` });
      
      const price = product.mrp;
      const subTotal = price * item.quantity;
      totalAmount += subTotal;
      
      estimateItems.push({
        product: product._id,
        quantity: item.quantity,
        price,
        subTotal
      });
    }
    
    const dPercent = discountPercent || 0;
    const discountAmount = (totalAmount * dPercent) / 100;
    const finalAmount = totalAmount - discountAmount;
    
    const status = dPercent > 10 ? 'PENDING_APPROVAL' : 'APPROVED';
    
    const estimate = await Estimate.create({
      estimateNumber,
      retailer: retailerId || null,
      customerInfo: customerInfo || undefined,
      salesman: req.user._id,
      items: estimateItems,
      totalAmount,
      discountPercent: dPercent,
      discountAmount,
      finalAmount,
      status,
      notes
    });
    
    res.status(201).json({ success: true, data: estimate });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

const { getPaginationParams } = require('../utils/sanitizeQuery');

exports.getEstimates = async (req, res) => {
  try {
    const { limit, skip } = getPaginationParams(req, 100, 200);
    let query = {};
    if (req.user.role === 'Salesman') {
      query.salesman = req.user._id;
    }

    const estimates = await Estimate.find(query)
      .populate('retailer', 'shopName')
      .populate('salesman', 'username')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    res.json({ success: true, data: estimates });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.getEstimateById = async (req, res) => {
  try {
    const estimate = await Estimate.findById(req.params.id)
      .populate('retailer', 'shopName ownerName phoneNumber address')
      .populate('salesman', 'username')
      .populate('items.product', 'name sku brand basePrice mrp')
      .populate('convertedSalesOrderId');
      
    if (!estimate) return res.status(404).json({ message: 'Estimate not found' });
    const ownerId = estimate.salesman?._id ? String(estimate.salesman._id) : String(estimate.salesman || '');
    if (req.user?.role === 'Salesman' && ownerId !== String(req.user._id || req.user.id)) {
      return res.status(403).json({ message: 'Not authorized to view this estimate' });
    }
    res.json({ success: true, data: estimate });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.approveEstimate = async (req, res) => {
  try {
    const estimate = await Estimate.findById(req.params.id);
    if (!estimate) return res.status(404).json({ message: 'Estimate not found' });
    if (req.user?.role === 'Salesman' && String(estimate.salesman) !== String(req.user._id || req.user.id)) {
      return res.status(403).json({ message: 'Not authorized to convert this estimate' });
    }
    
    estimate.status = 'APPROVED';
    await estimate.save();
    
    res.json({ success: true, message: 'Estimate approved', data: estimate });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.rejectEstimate = async (req, res) => {
  try {
    const estimate = await Estimate.findById(req.params.id);
    if (!estimate) return res.status(404).json({ message: 'Estimate not found' });
    if (req.user?.role === 'Salesman' && String(estimate.salesman) !== String(req.user._id || req.user.id)) {
      return res.status(403).json({ message: 'Not authorized to convert this estimate' });
    }
    
    estimate.status = 'REJECTED';
    await estimate.save();
    
    res.json({ success: true, message: 'Estimate rejected', data: estimate });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.convertEstimateToOrder = async (req, res) => {
  try {
    const estimate = await Estimate.findById(req.params.id);
    if (!estimate) return res.status(404).json({ message: 'Estimate not found' });
    if (req.user?.role === 'Salesman' && String(estimate.salesman) !== String(req.user._id || req.user.id)) {
      return res.status(403).json({ message: 'Not authorized to convert this estimate' });
    }
    if (estimate.status !== 'APPROVED') {
      return res.status(400).json({ message: 'Only APPROVED estimates can be converted' });
    }
    if (!estimate.retailer) {
      return res.status(400).json({ message: 'Retailer is required to convert to order' });
    }

    const conversionItems = estimate.items.map((item) => ({
      product: item.product,
      quantity: item.quantity,
      unitPrice: item.price,
    }));

    let updatedEstimate = null;
    const { order, isOverLimit } = await createOrderAtomic({
      retailerId: estimate.retailer,
      salesmanId: estimate.salesman,
      actorId: req.user._id || req.user.id,
      items: conversionItems,
      paymentTerms: req.body?.paymentTerms || 'Credit',
      discountOverride: Number(estimate.discountAmount || 0),
      ipAddress: req.ip,
      sourceReason: `Converted from Estimate ${estimate.estimateNumber}`,
      beforeCommit: async ({ session, order: createdOrder, registerCompensation }) => {
        updatedEstimate = await Estimate.findOneAndUpdate(
          { _id: estimate._id, status: 'APPROVED' },
          { $set: { status: 'CONVERTED', convertedSalesOrderId: createdOrder._id } },
          withSession(session, { new: true })
        );
        if (!updatedEstimate) {
          const err = new Error('Estimate was already converted concurrently.');
          err.statusCode = 409;
          throw err;
        }
        registerCompensation(async () => {
          await Estimate.findByIdAndUpdate(estimate._id, {
            $set: { status: 'APPROVED' },
            $unset: { convertedSalesOrderId: 1 },
          });
        });
      },
    });

    res.json({
      success: true,
      requiresCreditApproval: isOverLimit,
      message: isOverLimit
        ? 'Estimate converted to Pending order (held for Credit Approval)'
        : 'Estimate converted to order successfully',
      order,
      estimate: updatedEstimate,
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ message: err.message });
  }
};
