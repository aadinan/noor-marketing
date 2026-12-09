const Order = require('../models/Order');
const AuditLog = require('../models/AuditLog');
const { getSafeStringParam, getPaginationParams } = require('../utils/sanitizeQuery');
const {
  aggregateOrderItems,
  createOrderAtomic,
  createQuickPosOrderAtomic,
  approveCreditOrderAtomic,
  updateOrderStatusAtomic,
  cancelOrderAtomic,
} = require('../services/orderService');
const {
  buildInvoiceData,
  formatThermalReceipt,
  formatWhatsAppInvoiceText,
} = require('../utils/invoiceGenerator');
const {
  buildWhatsAppDeepLink,
  sendWhatsAppTextMessage,
} = require('../utils/whatsappClient');

function extractClientSyncId(req) {
  const raw = req.body?.clientSyncId || req.headers?.['idempotency-key'];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 128) : null;
}

/**
 * @desc    Approve High-Debt Order (Accessible by Boss, Manager, Admin)
 * @route   PUT /api/orders/:id/approve-credit
 */
exports.approveCreditOrder = async (req, res) => {
  try {
    const updatedOrder = await approveCreditOrderAtomic({
      orderId: req.params.id,
      actorId: req.user._id || req.user.id,
      actorRole: req.user?.role,
      ipAddress: req.ip,
    });

    res.json({
      success: true,
      message: `Order approved by ${req.user.role}. Stock decremented. Sent to Warehouse.`,
      order: updatedOrder,
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

/**
 * @desc    Create Order with Credit Check, Atomic Stock Reservation & clientSyncId Idempotency
 * @route   POST /api/orders
 */
exports.createOrder = async (req, res) => {
  const clientSyncId = extractClientSyncId(req);

  try {
    const { retailerId, items, deliveryInfo, paymentTerms, gpsCoordinates, promoCode } = req.body || {};
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, message: 'Order items are required.' });
    }

    // Fast-path idempotency check before acquiring locks/sessions
    if (clientSyncId) {
      const existingOrder = await Order.findOne({ clientSyncId }).lean();
      if (existingOrder) {
        return res.status(200).json({
          success: true,
          duplicate: true,
          requiresCreditApproval: existingOrder.status === 'Pending',
          message: 'Order already synced (idempotent replay).',
          order: existingOrder,
        });
      }
    }

    const { order, isOverLimit, warnings = [] } = await createOrderAtomic({
      retailerId,
      salesmanId: req.user._id || req.user.id,
      actorId: req.user._id || req.user.id,
      items,
      deliveryInfo,
      paymentTerms,
      gpsCoordinates,
      promoCode,
      clientSyncId,
      ipAddress: req.ip,
    });

    res.status(201).json({
      success: true,
      duplicate: false,
      requiresCreditApproval: isOverLimit,
      message: isOverLimit
        ? 'Order held for Manager Approval due to Credit Limit.'
        : 'Order placed and reserved.',
      warnings,
      order,
    });
  } catch (error) {
    // Handle concurrent duplicate-key race on clientSyncId gracefully
    if (error && error.code === 11000 && clientSyncId) {
      const existingOrder = await Order.findOne({ clientSyncId }).lean();
      if (existingOrder) {
        return res.status(200).json({
          success: true,
          duplicate: true,
          requiresCreditApproval: existingOrder.status === 'Pending',
          message: 'Order already synced (idempotent replay).',
          order: existingOrder,
        });
      }
    }
    res.status(error.statusCode || 400).json({ success: false, message: error.message });
  }
};

/**
 * @desc    Quick Counter POS Invoice (B2C Walk-In or B2B Counter, instant Delivered + UPI QR invoice)
 * @route   POST /api/orders/quick-pos
 */
exports.createQuickPosOrder = async (req, res) => {
  const clientSyncId = extractClientSyncId(req);

  try {
    const {
      retailerId,
      invoiceType,
      walkInCustomer,
      placeOfSupplyStateCode,
      paymentMode,
      referenceNumber,
      items,
      promoCode,
      ewayBillMeta,
    } = req.body || {};

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, message: 'At least one POS item is required.' });
    }

    if (clientSyncId) {
      const existingOrder = await Order.findOne({ clientSyncId })
        .populate('retailer', 'shopName ownerName phoneNumber gstNumber address tagName')
        .populate('salesman', 'username')
        .populate('items.product', 'name sku brand hsnCode')
        .lean();
      if (existingOrder) {
        const invoice = buildInvoiceData(existingOrder);
        return res.status(200).json({
          success: true,
          duplicate: true,
          message: 'Quick POS invoice already synced (idempotent replay).',
          order: existingOrder,
          invoice,
          thermalReceipt: formatThermalReceipt(invoice),
          whatsappMessage: formatWhatsAppInvoiceText(invoice),
        });
      }
    }

    const result = await createQuickPosOrderAtomic({
      retailerId: retailerId || null,
      invoiceType: invoiceType || (retailerId ? 'B2B' : 'B2C'),
      walkInCustomer: walkInCustomer && typeof walkInCustomer === 'object' ? walkInCustomer : {},
      placeOfSupplyStateCode: placeOfSupplyStateCode || '',
      paymentMode: paymentMode || 'Cash',
      referenceNumber: referenceNumber || '',
      items,
      promoCode: promoCode || '',
      ewayBillMeta: ewayBillMeta && typeof ewayBillMeta === 'object' ? ewayBillMeta : {},
      actorId: req.user._id || req.user.id,
      actorRole: req.user?.role,
      clientSyncId,
      ipAddress: req.ip,
    });

    res.status(201).json({
      success: true,
      duplicate: false,
      message: 'Quick POS invoice generated and settled.',
      order: result.order,
      collection: result.collection,
      invoice: result.invoice,
      thermalReceipt: result.thermalReceipt,
      whatsappMessage: result.whatsappMessage,
      warnings: result.warnings,
    });
  } catch (error) {
    if (error && error.code === 11000 && clientSyncId) {
      const existingOrder = await Order.findOne({ clientSyncId })
        .populate('retailer', 'shopName ownerName phoneNumber gstNumber address tagName')
        .populate('salesman', 'username')
        .populate('items.product', 'name sku brand hsnCode')
        .lean();
      if (existingOrder) {
        const invoice = buildInvoiceData(existingOrder);
        return res.status(200).json({
          success: true,
          duplicate: true,
          message: 'Quick POS invoice already synced (idempotent replay).',
          order: existingOrder,
          invoice,
          thermalReceipt: formatThermalReceipt(invoice),
          whatsappMessage: formatWhatsAppInvoiceText(invoice),
        });
      }
    }
    res.status(error.statusCode || 400).json({ success: false, message: error.message });
  }
};

// Helper: check if a Salesman owns a document's salesman reference
function isSalesmanOwner(docSalesman, user) {
  if (!docSalesman || !user) return false;
  const ownerId = docSalesman._id ? String(docSalesman._id) : String(docSalesman);
  const userId = String(user._id || user.id || '');
  return Boolean(ownerId && userId && ownerId === userId);
}

// @desc    Get All Orders (With Filter)
// @route   GET /api/orders?status=Pending
exports.getOrders = async (req, res) => {
  try {
    const status = getSafeStringParam(req, 'status');
    const retailer = getSafeStringParam(req, 'retailer');
    const query = {};

    if (req.user?.role === 'Salesman') {
      query.salesman = req.user._id || req.user.id;
    }
    if (status) {
      query.status = status;
    }
    if (retailer) {
      query.retailer = retailer;
    }

    const { limit, skip } = getPaginationParams(req, 100, 200);
    const orders = await Order.find(query)
      .populate('retailer', 'shopName')
      .populate('items.product', 'name sku')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    res.json(orders);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// @desc    Update Order Status via FSM (e.g., Processing -> Packed, Out for Delivery -> Delivery Failed)
// @route   PATCH /api/orders/:id/status
exports.updateOrderStatus = async (req, res) => {
  try {
    const { status, reason, failureReason } = req.body || {};
    const order = await updateOrderStatusAtomic({
      orderId: req.params.id,
      nextStatus: status,
      actorId: req.user._id || req.user.id,
      actorRole: req.user?.role,
      failureReason: failureReason || reason || '',
      ipAddress: req.ip,
    });

    res.json({ success: true, order });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// @desc    Get Single Order by ID
// @route   GET /api/orders/:id
exports.getOrderById = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id)
      .populate('retailer', 'shopName ownerName phoneNumber creditLimit outstandingBalance address')
      .populate('salesman', 'username')
      .populate('items.product', 'name sku brand basePrice')
      .populate('approvedBy', 'username')
      .lean();
    if (!order) return res.status(404).json({ message: 'Order not found' });
    if (req.user?.role === 'Salesman' && !isSalesmanOwner(order.salesman, req.user)) {
      return res.status(403).json({ success: false, message: 'Not authorized to view this order' });
    }
    res.json({ success: true, data: order });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// @desc    Cancel Order Atomically (restores stock + balance for reserved orders)
// @route   POST /api/orders/:id/cancel
exports.cancelOrder = async (req, res) => {
  try {
    const { reason } = req.body || {};
    const cancelledOrder = await cancelOrderAtomic({
      orderId: req.params.id,
      reason,
      actorId: req.user._id || req.user.id,
      actorRole: req.user?.role,
      ipAddress: req.ip,
    });

    res.json({ success: true, message: 'Order cancelled', data: cancelledOrder });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// @desc    Generate GST Invoice + 80mm Thermal Receipt payload for an order
// @route   GET /api/orders/:id/invoice
// @access  Private
exports.getOrderInvoice = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id)
      .populate('retailer', 'shopName ownerName phoneNumber gstNumber address tagName')
      .populate('salesman', 'username role')
      .populate('items.product', 'name sku brand hsnCode')
      .lean();

    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    if (req.user?.role === 'Salesman' && !isSalesmanOwner(order.salesman, req.user)) {
      return res.status(403).json({ success: false, message: 'Not authorized to view this invoice' });
    }

    const invoice = buildInvoiceData(order);
    const thermalReceipt = formatThermalReceipt(invoice);
    const whatsappMessage = formatWhatsAppInvoiceText(invoice);
    const whatsappUrl = buildWhatsAppDeepLink(invoice.customer.phoneNumber, whatsappMessage);

    res.json({
      success: true,
      invoice,
      thermalReceipt,
      whatsappMessage,
      whatsappUrl,
      whatsappSent: Boolean(order.whatsappSent),
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// @desc    Deliver order invoice via WhatsApp Cloud API (with wa.me fallback)
// @route   POST /api/orders/:id/send-whatsapp
// @access  Private (Salesman, Manager, Boss, Admin)
exports.sendOrderInvoiceWhatsApp = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id)
      .populate('retailer', 'shopName ownerName phoneNumber gstNumber address tagName')
      .populate('salesman', 'username role')
      .populate('items.product', 'name sku brand hsnCode');

    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    if (req.user?.role === 'Salesman' && !isSalesmanOwner(order.salesman, req.user)) {
      return res.status(403).json({ success: false, message: 'Not authorized to send invoice for this order' });
    }

    const invoice = buildInvoiceData(order.toObject ? order.toObject() : order);
    const message = formatWhatsAppInvoiceText(invoice);
    const isPrivileged = ['Admin', 'Boss', 'Manager'].includes(req.user?.role);
    const requestedPhone = typeof req.body?.phoneNumber === 'string' ? req.body.phoneNumber.trim() : '';
    const registeredPhone = String(invoice.customer.phoneNumber || '').trim();

    if (requestedPhone && !isPrivileged) {
      const normReq = requestedPhone.replace(/\D/g, '');
      const normReg = registeredPhone.replace(/\D/g, '');
      if (!normReg || normReq !== normReg) {
        return res.status(403).json({
          success: false,
          message: 'Only privileged roles may override the registered retailer phone number',
        });
      }
    }

    const recipientPhone = requestedPhone || registeredPhone;

    const delivery = await sendWhatsAppTextMessage({
      to: recipientPhone,
      message,
    });

    if (delivery.sent) {
      order.whatsappSent = true;
      await order.save();
    }

    AuditLog.create({
      action: 'INVOICE_WHATSAPP_SENT',
      performedBy: req.user._id || req.user.id,
      targetId: String(order._id),
      details: {
        invoiceNumber: invoice.invoiceNumber,
        shopName: invoice.customer.shopName,
        sentViaCloudApi: delivery.sent,
        provider: delivery.provider,
      },
      ipAddress: req.ip,
    }).catch(() => {});

    res.json({
      success: true,
      invoiceNumber: invoice.invoiceNumber,
      delivery,
      whatsappUrl: delivery.fallbackUrl,
      whatsappSent: Boolean(order.whatsappSent || delivery.sent),
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

exports.aggregateOrderItems = aggregateOrderItems;