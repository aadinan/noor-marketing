const ProjectOrder = require('../models/ProjectOrder');
const Delivery = require('../models/Delivery');
const { createOrderAtomic } = require('../services/orderService');
const { withSession } = require('../utils/transaction');
const crypto = require('crypto');

exports.createProjectQuotation = async (req, res) => {
  try {
    const { projectName, clientName, clientType, siteAddress, estimatedValue, retailer, items, discountPercent, requiresSiteDelivery, staggeredDelivery, milestones, notes } = req.body;
    
    let totalAmount = 0;
    const projectItems = [];
    
    for (const item of items) {
      const subTotal = item.price * item.quantity;
      totalAmount += subTotal;
      projectItems.push({
        productName: item.productName,
        product: item.product || undefined,
        quantity: item.quantity,
        unit: item.unit,
        price: item.price,
        subTotal
      });
    }
    
    const dPercent = discountPercent || 0;
    const discountAmount = (totalAmount * dPercent) / 100;
    const finalAmount = totalAmount - discountAmount;
    
    const status = (estimatedValue > 100000 || dPercent > 10) ? 'PENDING_REVIEW' : 'APPROVED';
    const siteToken = crypto.randomBytes(4).toString('hex').toUpperCase();
    
    const project = await ProjectOrder.create({
      projectName,
      clientName,
      clientType,
      siteAddress,
      estimatedValue,
      salesman: req.user._id,
      retailer,
      items: projectItems,
      discountPercent: dPercent,
      totalAmount: finalAmount,
      requiresSiteDelivery,
      staggeredDelivery,
      milestones,
      quotationStatus: status,
      siteToken,
      notes
    });
    
    res.status(201).json({ success: true, data: project });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

const { getPaginationParams } = require('../utils/sanitizeQuery');

exports.getProjectOrders = async (req, res) => {
  try {
    const { limit, skip } = getPaginationParams(req, 100, 200);
    let query = {};
    if (req.user.role === 'Salesman') {
      query.salesman = req.user._id;
    }
    const projects = await ProjectOrder.find(query)
      .populate('salesman', 'username')
      .populate('retailer', 'shopName')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();
    res.json({ success: true, data: projects });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.getProjectOrderById = async (req, res) => {
  try {
    const project = await ProjectOrder.findById(req.params.id)
      .populate('salesman', 'username')
      .populate('retailer', 'shopName ownerName phoneNumber address')
      .populate('items.product', 'name sku brand')
      .populate('approvedBy', 'username')
      .populate('rejectedBy', 'username');
    if (!project) return res.status(404).json({ message: 'Project Order not found' });
    const ownerId = project.salesman?._id ? String(project.salesman._id) : String(project.salesman || '');
    if (req.user?.role === 'Salesman' && ownerId !== String(req.user._id || req.user.id)) {
      return res.status(403).json({ message: 'Not authorized to view this project order' });
    }
    res.json({ success: true, data: project });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.approveProjectOrder = async (req, res) => {
  try {
    const project = await ProjectOrder.findById(req.params.id);
    if (!project) return res.status(404).json({ message: 'Project Order not found' });
    if (req.user?.role === 'Salesman' && String(project.salesman) !== String(req.user._id || req.user.id)) {
      return res.status(403).json({ message: 'Not authorized to convert this project order' });
    }
    
    project.quotationStatus = 'APPROVED';
    project.approvedBy = req.user._id;
    await project.save();
    
    res.json({ success: true, message: 'Project Order approved', data: project });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.rejectProjectOrder = async (req, res) => {
  try {
    const { reason } = req.body;
    const project = await ProjectOrder.findById(req.params.id);
    if (!project) return res.status(404).json({ message: 'Project Order not found' });
    if (req.user?.role === 'Salesman' && String(project.salesman) !== String(req.user._id || req.user.id)) {
      return res.status(403).json({ message: 'Not authorized to convert this project order' });
    }
    
    project.quotationStatus = 'REJECTED';
    project.rejectedBy = req.user._id;
    project.rejectionReason = reason;
    await project.save();
    
    res.json({ success: true, message: 'Project Order rejected', data: project });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.convertProjectToActiveOrder = async (req, res) => {
  try {
    const project = await ProjectOrder.findById(req.params.id);
    if (!project) return res.status(404).json({ message: 'Project Order not found' });
    if (req.user?.role === 'Salesman' && String(project.salesman) !== String(req.user._id || req.user.id)) {
      return res.status(403).json({ message: 'Not authorized to convert this project order' });
    }
    if (project.quotationStatus !== 'APPROVED') {
      return res.status(400).json({ message: 'Only APPROVED quotations can be converted to active orders' });
    }
    if (project.orderStatus === 'ACTIVE') {
      return res.status(400).json({ message: 'Project Order is already active/converted' });
    }

    const catalogItems = (project.items || [])
      .filter((i) => i.product)
      .map((i) => ({
        product: i.product,
        quantity: i.quantity,
        unitPrice: i.price,
      }));

    if (project.retailer && catalogItems.length > 0) {
      const grossItems = catalogItems.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0);
      const discountAmt = Math.max(0, grossItems - Number(project.totalAmount || grossItems));
      let updatedProject = null;

      const { order, isOverLimit } = await createOrderAtomic({
        retailerId: project.retailer,
        salesmanId: project.salesman,
        actorId: req.user._id || req.user.id,
        items: catalogItems,
        paymentTerms: req.body?.paymentTerms || 'Credit',
        discountOverride: discountAmt,
        ipAddress: req.ip,
        sourceReason: `Converted from Project Order ${project.projectName}`,
        beforeCommit: async ({ session, order: createdOrder, registerCompensation }) => {
          updatedProject = await ProjectOrder.findOneAndUpdate(
            { _id: project._id, quotationStatus: 'APPROVED', orderStatus: { $ne: 'ACTIVE' } },
            { $set: { orderStatus: 'ACTIVE' } },
            withSession(session, { new: true })
          );
          if (!updatedProject) {
            const err = new Error('Project Order was already converted concurrently.');
            err.statusCode = 409;
            throw err;
          }
          registerCompensation(async () => {
            await ProjectOrder.findByIdAndUpdate(project._id, {
              $set: { orderStatus: project.orderStatus },
            });
          });

          const [createdDelivery] = await Delivery.create(
            [
              {
                order: createdOrder._id,
                salesman: project.salesman,
                retailer: project.retailer,
                status: 'PENDING',
              },
            ],
            withSession(session)
          );
          registerCompensation(async () => {
            await Delivery.deleteOne({ _id: createdDelivery._id });
          });
        },
      });

      return res.json({
        success: true,
        requiresCreditApproval: isOverLimit,
        message: isOverLimit
          ? 'Project converted to Pending order (held for Credit Approval)'
          : 'Project converted to active order',
        data: updatedProject,
        order,
      });
    }

    const updatedProject = await ProjectOrder.findOneAndUpdate(
      { _id: project._id, quotationStatus: 'APPROVED', orderStatus: { $ne: 'ACTIVE' } },
      { $set: { orderStatus: 'ACTIVE' } },
      { new: true }
    );
    if (!updatedProject) {
      return res.status(409).json({ message: 'Project Order was already converted concurrently.' });
    }

    res.json({ success: true, message: 'Project converted to active order', data: updatedProject });
  } catch (err) {
    res.status(err.statusCode || 500).json({ message: err.message });
  }
};
