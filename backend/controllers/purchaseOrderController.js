const PurchaseOrder = require('../models/PurchaseOrder');
const Product = require('../models/Product');
const InventoryTransaction = require('../models/InventoryTransaction');
const AuditLog = require('../models/AuditLog');
const { runInTransaction, withSession } = require('../utils/transaction');

const ALLOWED_PO_STATUSES = ['DRAFT', 'ORDERED', 'PARTIALLY_RECEIVED', 'COMPLETED', 'CANCELLED'];

const PO_TRANSITIONS = Object.freeze({
  DRAFT: Object.freeze(['ORDERED', 'PARTIALLY_RECEIVED', 'COMPLETED', 'CANCELLED']),
  ORDERED: Object.freeze(['PARTIALLY_RECEIVED', 'COMPLETED', 'CANCELLED']),
  PARTIALLY_RECEIVED: Object.freeze(['PARTIALLY_RECEIVED', 'COMPLETED', 'CANCELLED']),
  COMPLETED: Object.freeze([]),
  CANCELLED: Object.freeze([]),
});

function assertValidPoTransition(currentStatus, nextStatus) {
  if (!ALLOWED_PO_STATUSES.includes(nextStatus)) {
    const err = new Error(`Invalid PO status: ${nextStatus}`);
    err.statusCode = 400;
    throw err;
  }
  const allowed = PO_TRANSITIONS[currentStatus];
  if (!allowed || !allowed.includes(nextStatus)) {
    const err = new Error(`Invalid PO status transition: ${currentStatus} -> ${nextStatus}`);
    err.statusCode = 400;
    throw err;
  }
  return true;
}

exports.ALLOWED_PO_STATUSES = ALLOWED_PO_STATUSES;
exports.PO_TRANSITIONS = PO_TRANSITIONS;
exports.assertValidPoTransition = assertValidPoTransition;

// @desc    Create a new Purchase Order (supports both { product, orderedQty } and { productId, qty, cost })
// @route   POST /api/purchase-orders (and /api/suppliers/purchase-orders)
exports.createPurchaseOrder = async (req, res) => {
  try {
    const { supplierId, items, expectedDelivery } = req.body || {};
    if (!supplierId || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, message: 'supplierId and non-empty items array are required.' });
    }

    const normalizedItems = items.map((item) => ({
      productId: item.product || item.productId,
      qty: Number(item.orderedQty ?? item.qty),
      overrideCost: item.cost !== undefined ? Number(item.cost) : null,
    }));

    if (normalizedItems.some((i) => !i.productId || !Number.isFinite(i.qty) || i.qty <= 0)) {
      return res.status(400).json({ success: false, message: 'Each PO item requires a valid product and positive quantity.' });
    }

    // Single batched query instead of N+1 Product.findById loop
    const uniqueIds = [...new Set(normalizedItems.map((i) => String(i.productId)))];
    const products = await Product.find({ _id: { $in: uniqueIds } }).lean();
    const productMap = new Map(products.map((p) => [String(p._id), p]));

    let totalAmount = 0;
    const processedItems = [];

    for (const item of normalizedItems) {
      const product = productMap.get(String(item.productId));
      if (!product) {
        return res.status(404).json({ success: false, message: `Product ${item.productId} not found.` });
      }
      const unitCost = item.overrideCost !== null && Number.isFinite(item.overrideCost)
        ? item.overrideCost
        : product.basePrice;
      const totalCost = unitCost * item.qty;
      totalAmount += totalCost;

      processedItems.push({
        product: product._id,
        orderedQty: item.qty,
        unitCost,
        totalCost,
      });
    }

    const poNumber = `PO-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;

    const newPO = await PurchaseOrder.create({
      poNumber,
      supplier: supplierId,
      createdBy: req.user._id || req.user.id,
      items: processedItems,
      totalAmount,
      status: 'DRAFT',
      expectedDelivery,
    });

    res.status(201).json({
      success: true,
      message: 'Purchase Order Draft Created',
      data: newPO,
      po: newPO,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const { getPaginationParams } = require('../utils/sanitizeQuery');

// @desc    Get all POs
// @route   GET /api/purchase-orders
exports.getPurchaseOrders = async (req, res) => {
  try {
    const { limit, skip } = getPaginationParams(req, 100, 200);
    const pos = await PurchaseOrder.find()
      .populate('supplier', 'name email contactPerson')
      .populate('createdBy', 'username')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();
    res.json(pos);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get single PO by ID
// @route   GET /api/purchase-orders/:id
exports.getPurchaseOrderById = async (req, res) => {
  try {
    const po = await PurchaseOrder.findById(req.params.id)
      .populate('supplier', 'name contactPerson email phone')
      .populate('items.product', 'name sku productCode')
      .lean();
    if (!po) return res.status(404).json({ success: false, message: 'PO not found' });
    res.json(po);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// @desc    Update PO status (enforces PO FSM)
// @route   PUT /api/purchase-orders/:id/status
exports.updatePurchaseOrderStatus = async (req, res) => {
  try {
    const { status } = req.body || {};
    const existing = await PurchaseOrder.findById(req.params.id);
    if (!existing) return res.status(404).json({ success: false, message: 'PO not found' });

    assertValidPoTransition(existing.status, status);

    const po = await PurchaseOrder.findOneAndUpdate(
      { _id: existing._id, status: existing.status },
      { $set: { status } },
      { new: true, runValidators: true }
    );
    if (!po) return res.status(409).json({ success: false, message: 'PO status modified concurrently; please retry.' });
    res.json({ success: true, po });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// @desc    Receive full Purchase Order atomically (bulkWrite + InventoryTransaction.insertMany)
// @route   PUT /api/purchase-orders/:id/receive
exports.receivePurchaseOrder = async (req, res) => {
  try {
    const result = await runInTransaction(async (session, { registerCompensation }) => {
      const po = await PurchaseOrder.findById(req.params.id).session(session || null);
      if (!po) {
        const err = new Error('PO not found');
        err.statusCode = 404;
        throw err;
      }
      if (po.status === 'COMPLETED' || po.status === 'CANCELLED') {
        const err = new Error(`Cannot receive PO in terminal status ${po.status}`);
        err.statusCode = 400;
        throw err;
      }
      assertValidPoTransition(po.status, 'COMPLETED');

      const updatedPo = await PurchaseOrder.findOneAndUpdate(
        { _id: po._id, status: { $nin: ['COMPLETED', 'CANCELLED'] } },
        { $set: { status: 'COMPLETED', receivedDate: new Date() } },
        withSession(session, { new: true })
      );
      if (!updatedPo) {
        const err = new Error('PO was already received or cancelled concurrently.');
        err.statusCode = 409;
        throw err;
      }
      registerCompensation(async () => {
        await PurchaseOrder.findByIdAndUpdate(po._id, {
          $set: { status: po.status },
          $unset: { receivedDate: 1 },
        });
      });

      const productBulkOps = po.items.map((item) => ({
        updateOne: {
          filter: { _id: item.product },
          update: { $inc: { 'inventory.stockCount': item.orderedQty } },
        },
      }));

      if (productBulkOps.length > 0) {
        await Product.bulkWrite(productBulkOps, withSession(session));
        registerCompensation(async () => {
          const revertOps = po.items.map((item) => ({
            updateOne: {
              filter: { _id: item.product },
              update: { $inc: { 'inventory.stockCount': -item.orderedQty } },
            },
          }));
          await Product.bulkWrite(revertOps);
        });
      }

      const txDocs = po.items.map((item) => ({
        productId: item.product,
        user: req.user._id || req.user.id,
        type: 'INWARD',
        quantity: item.orderedQty,
        reason: `Received PO: ${po.poNumber}`,
        referenceId: po._id.toString(),
      }));

      if (txDocs.length > 0) {
        await InventoryTransaction.insertMany(txDocs, withSession(session));
      }

      await AuditLog.create(
        [
          {
            action: 'PO_RECEIVED',
            performedBy: req.user._id || req.user.id,
            targetId: po._id.toString(),
            details: { poNumber: po.poNumber, itemCount: po.items.length, totalAmount: po.totalAmount },
            ipAddress: req.ip,
          },
        ],
        withSession(session)
      );

      return updatedPo;
    });

    res.json({ success: true, message: 'Purchase Order received and stock updated', data: result });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// @desc    Receive itemized stock inward batch with optional cost/MRP price updates
// @route   POST /api/purchase-orders/receive (and /api/suppliers/purchase-orders/receive)
exports.receiveStockBatch = async (req, res) => {
  const { poId, receivedItems, partial = false } = req.body || {};
  if (!poId || !Array.isArray(receivedItems) || receivedItems.length === 0) {
    return res.status(400).json({ success: false, message: 'poId and non-empty receivedItems are required.' });
  }

  try {
    await runInTransaction(async (session, { registerCompensation }) => {
      const po = await PurchaseOrder.findById(poId).session(session || null);
      if (!po) {
        const err = new Error('PO Not Found');
        err.statusCode = 404;
        throw err;
      }
      if (po.status === 'COMPLETED' || po.status === 'CANCELLED') {
        const err = new Error(`Cannot receive stock for PO in terminal status ${po.status}`);
        err.statusCode = 400;
        throw err;
      }

      const targetStatus = partial ? 'PARTIALLY_RECEIVED' : 'COMPLETED';
      assertValidPoTransition(po.status, targetStatus);

      const updatedPo = await PurchaseOrder.findOneAndUpdate(
        { _id: po._id, status: { $nin: ['COMPLETED', 'CANCELLED'] } },
        { $set: { status: targetStatus, receivedDate: new Date() } },
        withSession(session, { new: true })
      );
      if (!updatedPo) {
        const err = new Error('PO was already completed or cancelled concurrently.');
        err.statusCode = 409;
        throw err;
      }
      registerCompensation(async () => {
        await PurchaseOrder.findByIdAndUpdate(po._id, { $set: { status: po.status } });
      });

      const productBulkOps = [];
      const revertBulkOps = [];
      const txDocs = [];

      for (const item of receivedItems) {
        const qty = Number(item.qty);
        if (!item.productId || !Number.isFinite(qty) || qty <= 0) continue;

        const update = { $inc: { 'inventory.stockCount': qty } };
        const setFields = {};
        if (item.newCost !== undefined && Number.isFinite(Number(item.newCost))) {
          setFields.basePrice = Number(item.newCost);
        }
        if (item.newSellingPrice !== undefined && Number.isFinite(Number(item.newSellingPrice))) {
          setFields.mrp = Number(item.newSellingPrice);
        }
        if (Object.keys(setFields).length > 0) {
          update.$set = setFields;
        }

        productBulkOps.push({
          updateOne: { filter: { _id: item.productId }, update },
        });
        revertBulkOps.push({
          updateOne: {
            filter: { _id: item.productId },
            update: { $inc: { 'inventory.stockCount': -qty } },
          },
        });

        txDocs.push({
          productId: item.productId,
          user: req.user._id || req.user.id,
          type: 'INWARD',
          quantity: qty,
          reason: `PO Received: ${po.poNumber}`,
          referenceId: po._id.toString(),
        });
      }

      if (productBulkOps.length > 0) {
        await Product.bulkWrite(productBulkOps, withSession(session));
        registerCompensation(async () => {
          await Product.bulkWrite(revertBulkOps);
        });
      }
      if (txDocs.length > 0) {
        await InventoryTransaction.insertMany(txDocs, withSession(session));
      }
    });

    res.json({ success: true, message: 'Stock Inward Successful. Prices Updated.' });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};
