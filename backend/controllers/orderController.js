const Order = require('../models/Order');
const Product = require('../models/Product');
const Retailer = require('../models/Retailer');
const InventoryTransaction = require('../models/InventoryTransaction');
const AuditLog = require('../models/AuditLog');
const { assertValidOrderTransition } = require('../utils/orderStateMachine');
const { getSafeStringParam } = require('../utils/sanitizeQuery');
const { runInTransaction, withSession } = require('../utils/transaction');
const { evaluateGeofence, isValidCoordinate } = require('../utils/geofence');
const {
  buildInvoiceData,
  formatThermalReceipt,
  formatWhatsAppInvoiceText,
} = require('../utils/invoiceGenerator');
const {
  buildWhatsAppDeepLink,
  sendWhatsAppTextMessage,
} = require('../utils/whatsappClient');

// CONFIG: Fixed Cash Discount % (e.g., 2% for Ready Cash)
const READY_CASH_DISCOUNT = 2.0;

/**
 * Pure helper: normalizes and aggregates duplicate product lines in an order payload.
 */
function aggregateOrderItems(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return [];
  }
  const byProduct = new Map();
  for (const item of rawItems) {
    const productId = String(item?.product || item?.productId || item?.id || '').trim();
    const quantity = Number(item?.quantity ?? item?.qty);
    if (!productId || !Number.isFinite(quantity) || quantity <= 0) {
      const err = new Error('Each order item must have a valid product ID and positive quantity.');
      err.statusCode = 400;
      throw err;
    }
    byProduct.set(productId, (byProduct.get(productId) || 0) + quantity);
  }
  return Array.from(byProduct.entries()).map(([product, quantity]) => ({ product, quantity }));
}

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
    const updatedOrder = await runInTransaction(async (session) => {
      const order = await Order.findById(req.params.id).session(session || null);
      if (!order) {
        const err = new Error('Order not found');
        err.statusCode = 404;
        throw err;
      }

      if (order.status !== 'Pending') {
        const err = new Error('This order is not waiting for approval.');
        err.statusCode = 400;
        throw err;
      }

      assertValidOrderTransition(order.status, 'Processing', req.user?.role);

      // Atomic conditional stock deduction per product (prevents negative-stock race conditions)
      const txDocs = [];
      for (const item of order.items) {
        const deducted = await Product.findOneAndUpdate(
          {
            _id: item.product,
            'inventory.stockCount': { $gte: item.quantity },
          },
          { $inc: { 'inventory.stockCount': -item.quantity } },
          withSession(session, { new: true })
        );
        if (!deducted) {
          const err = new Error(`Insufficient stock or product missing for item ${item.product}`);
          err.statusCode = 400;
          throw err;
        }
        txDocs.push({
          productId: item.product,
          user: req.user._id || req.user.id,
          type: 'OUTWARD',
          quantity: -item.quantity,
          reason: 'Credit Order Approved',
          referenceId: order._id.toString(),
        });
      }

      order.status = 'Processing';
      order.approvedBy = req.user._id || req.user.id;
      await order.save(withSession(session));

      await Retailer.findByIdAndUpdate(
        order.retailer,
        { $inc: { outstandingBalance: order.netPayable } },
        withSession(session)
      );

      if (txDocs.length > 0) {
        await InventoryTransaction.insertMany(txDocs, withSession(session));
      }

      await AuditLog.create(
        [
          {
            action: 'ORDER_CREDIT_APPROVED',
            performedBy: req.user._id || req.user.id,
            targetId: order._id.toString(),
            details: { retailerId: order.retailer, netPayable: order.netPayable },
            ipAddress: req.ip,
          },
        ],
        withSession(session)
      );

      return order;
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
    const { retailerId, items, deliveryInfo, paymentTerms } = req.body || {};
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

    const normalizedItems = aggregateOrderItems(items);

    const { order, isOverLimit } = await runInTransaction(async (session) => {
      const retailer = await Retailer.findById(retailerId).session(session || null);
      if (!retailer) {
        const err = new Error('Retailer not found.');
        err.statusCode = 404;
        throw err;
      }
      if (retailer.creditFrozen) {
        const err = new Error(
          `Credit is frozen for ${retailer.shopName}${retailer.freezeReason ? `: ${retailer.freezeReason}` : ''}.`
        );
        err.statusCode = 403;
        throw err;
      }

      const productIds = normalizedItems.map((item) => item.product);
      const products = await Product.find({ _id: { $in: productIds } }).session(session || null);
      const productMap = new Map(products.map((p) => [String(p._id), p]));

      if (productMap.size !== normalizedItems.length) {
        const err = new Error('One or more products not found');
        err.statusCode = 400;
        throw err;
      }

      let grossTotal = 0;
      const orderItems = [];

      for (const item of normalizedItems) {
        const product = productMap.get(String(item.product));
        if (product.inventory.stockCount < item.quantity) {
          const err = new Error(`Insufficient stock for ${product.name}`);
          err.statusCode = 400;
          throw err;
        }
        const subTotal = product.basePrice * item.quantity;
        grossTotal += subTotal;
        orderItems.push({
          product: product._id,
          quantity: item.quantity,
          wholesalePriceAtTime: product.basePrice,
          subTotal,
          locationSnap: product.inventory.physicalPath || 'Unassigned',
        });
      }

      const currentDebt = retailer.outstandingBalance || 0;
      const limit = retailer.creditLimit || 50000;
      const overLimit = currentDebt + grossTotal > limit;

      let finalStatus = 'Pending';
      let discountAmt = 0;
      if (paymentTerms === 'Ready Cash') {
        discountAmt = (grossTotal * READY_CASH_DISCOUNT) / 100;
      }
      const netPayable = grossTotal - discountAmt;

      // Reserve stock atomically if order is within credit limit
      if (!overLimit) {
        for (const item of normalizedItems) {
          const updated = await Product.findOneAndUpdate(
            {
              _id: item.product,
              'inventory.stockCount': { $gte: item.quantity },
            },
            { $inc: { 'inventory.stockCount': -item.quantity } },
            withSession(session, { new: true })
          );
          if (!updated) {
            const productName = productMap.get(String(item.product))?.name || item.product;
            const err = new Error(`Insufficient stock for ${productName}`);
            err.statusCode = 400;
            throw err;
          }
        }
        finalStatus = 'Processing';
      }

      const gpsCoordinates = req.body?.gpsCoordinates;
      const geoCheck = isValidCoordinate(gpsCoordinates)
        ? evaluateGeofence(retailer.gpsLocation, gpsCoordinates)
        : { verified: false };

      const orderDoc = {
        salesman: req.user._id || req.user.id,
        retailer: retailerId,
        items: orderItems,
        totalOrderValue: grossTotal,
        discountApplied: discountAmt,
        netPayable,
        staffIncentiveAmount: netPayable * ((retailer.incentivePercentage || 0) / 100),
        status: finalStatus,
        geofenceVerified: Boolean(geoCheck.verified),
        deliveryInfo,
      };
      if (clientSyncId) {
        orderDoc.clientSyncId = clientSyncId;
      }

      const [createdOrder] = await Order.create([orderDoc], withSession(session));

      const retailerUpdate = {
        $set: { lastOrderDate: new Date() },
      };
      if (!overLimit) {
        retailerUpdate.$inc = { outstandingBalance: netPayable };
      }
      await Retailer.findByIdAndUpdate(retailerId, retailerUpdate, withSession(session));

      if (!overLimit) {
        const txDocs = normalizedItems.map((item) => ({
          productId: item.product,
          user: req.user._id || req.user.id,
          type: 'OUTWARD',
          quantity: -item.quantity,
          reason: 'Order Reserved',
          referenceId: createdOrder._id.toString(),
        }));
        await InventoryTransaction.insertMany(txDocs, withSession(session));
      }

      await AuditLog.create(
        [
          {
            action: overLimit ? 'ORDER_CREATED_PENDING_CREDIT' : 'ORDER_CREATED_RESERVED',
            performedBy: req.user._id || req.user.id,
            targetId: createdOrder._id.toString(),
            details: { retailerId, netPayable, status: finalStatus, clientSyncId: clientSyncId || undefined },
            ipAddress: req.ip,
          },
        ],
        withSession(session)
      );

      return { order: createdOrder, isOverLimit: overLimit };
    });

    res.status(201).json({
      success: true,
      duplicate: false,
      requiresCreditApproval: isOverLimit,
      message: isOverLimit
        ? 'Order held for Manager Approval due to Credit Limit.'
        : 'Order placed and reserved.',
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

    const orders = await Order.find(query)
      .populate('retailer', 'shopName')
      .populate('items.product', 'name sku')
      .sort({ createdAt: -1 })
      .lean();

    res.json(orders);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// @desc    Update Order Status via FSM (e.g., Processing -> Packed)
// @route   PATCH /api/orders/:id/status
exports.updateOrderStatus = async (req, res) => {
  try {
    const { status } = req.body || {};
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });

    if (req.user?.role === 'Salesman' && !isSalesmanOwner(order.salesman, req.user)) {
      return res.status(403).json({ success: false, message: 'Not authorized to update this order' });
    }

    const previousStatus = order.status;
    assertValidOrderTransition(previousStatus, status, req.user?.role);

    order.status = status;
    await order.save();

    await AuditLog.create({
      action: 'ORDER_STATUS_UPDATED',
      performedBy: req.user._id || req.user.id,
      targetId: order._id.toString(),
      details: { from: previousStatus, to: status },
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

// @desc    Cancel Order Atomically (restores stock + balance for Processing/Packed orders)
// @route   POST /api/orders/:id/cancel
exports.cancelOrder = async (req, res) => {
  try {
    const { reason } = req.body || {};

    const cancelledOrder = await runInTransaction(async (session) => {
      const order = await Order.findById(req.params.id).session(session || null);
      if (!order) {
        const err = new Error('Order not found');
        err.statusCode = 404;
        throw err;
      }

      const previousStatus = order.status;
      assertValidOrderTransition(previousStatus, 'Cancelled', req.user?.role);

      // Restore stock & retailer balance if inventory was already reserved
      if (previousStatus === 'Processing' || previousStatus === 'Packed') {
        const productBulkOps = order.items.map((item) => ({
          updateOne: {
            filter: { _id: item.product },
            update: { $inc: { 'inventory.stockCount': item.quantity } },
          },
        }));
        if (productBulkOps.length > 0) {
          await Product.bulkWrite(productBulkOps, withSession(session));
        }

        await Retailer.findByIdAndUpdate(
          order.retailer,
          { $inc: { outstandingBalance: -order.netPayable } },
          withSession(session)
        );

        const returnTxDocs = order.items.map((item) => ({
          productId: item.product,
          user: req.user._id || req.user.id,
          type: 'RETURN',
          quantity: item.quantity,
          reason: `Order Cancelled: ${reason || 'Cancelled by user'}`,
          referenceId: order._id.toString(),
        }));
        if (returnTxDocs.length > 0) {
          await InventoryTransaction.insertMany(returnTxDocs, withSession(session));
        }
      }

      order.status = 'Cancelled';
      order.cancelledBy = req.user._id || req.user.id;
      order.cancellationReason = reason || 'Cancelled by user';
      await order.save(withSession(session));

      await AuditLog.create(
        [
          {
            action: 'ORDER_CANCELLED',
            performedBy: req.user._id || req.user.id,
            targetId: order._id.toString(),
            details: {
              from: previousStatus,
              reason: order.cancellationReason,
              restoredStockAndBalance: previousStatus === 'Processing' || previousStatus === 'Packed',
            },
            ipAddress: req.ip,
          },
        ],
        withSession(session)
      );

      return order;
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
      .populate('retailer', 'shopName ownerName phoneNumber gstNumber address')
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
      .populate('retailer', 'shopName ownerName phoneNumber gstNumber address')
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