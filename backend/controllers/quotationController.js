const Quotation = require('../models/Quotation');
const Product = require('../models/Product');
const AuditLog = require('../models/AuditLog');
const { createOrderAtomic } = require('../services/orderService');
const { withSession } = require('../utils/transaction');
const { getPaginationParams } = require('../utils/sanitizeQuery');

// CONFIG: Minimum Profit Margin % (e.g., 10%)
const MIN_MARGIN_PERCENT = 10;

// 1. Create Quotation with Margin Check
exports.createQuotation = async (req, res) => {
  try {
    const { retailerId, customerInfo, items, validDays = 7 } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ message: 'At least one quotation item is required.' });
    }

    const quotationNumber = `QT-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const validUntil = new Date();
    validUntil.setDate(validUntil.getDate() + validDays);

    // Batch-fetch all products in a single query to eliminate N+1 reads
    const uniqueProductIds = [...new Set(items.map((item) => String(item.product)))];
    const products = await Product.find({ _id: { $in: uniqueProductIds } })
      .select('basePrice name sku')
      .lean();
    const productMap = new Map(products.map((p) => [String(p._id), p]));

    let grandTotal = 0;
    let isLowMargin = false;
    const processedItems = [];

    // PROCESS ITEMS & CHECK MARGIN
    for (const item of items) {
      const product = productMap.get(String(item.product));
      if (!product) {
        return res.status(404).json({ message: `Product ${item.product} not found` });
      }

      // Calculate Margin: ((Selling - Base) / Base) * 100
      const basePrice = Number(product.basePrice) || 0;
      const margin = basePrice > 0 ? ((item.quotedPrice - basePrice) / basePrice) * 100 : 100;

      if (margin < MIN_MARGIN_PERCENT) {
        isLowMargin = true; // FLOWCHART: Low -> Request Approval
      }

      const subTotal = item.quantity * item.quotedPrice;
      grandTotal += subTotal;

      processedItems.push({
        product: product._id,
        quantity: item.quantity,
        quotedPrice: item.quotedPrice,
        basePrice, // Save this for audit
        subTotal,
      });
    }

    // DETERMINE STATUS
    // If low margin, it goes to 'PENDING_APPROVAL'. If good, it goes to 'APPROVED' (ready to send)
    const initialStatus = isLowMargin ? 'PENDING_APPROVAL' : 'APPROVED';
    const marginStatus = isLowMargin ? 'Low_Margin' : 'Healthy';

    const quote = await Quotation.create({
      quotationNumber,
      retailer: retailerId || null,
      customerInfo: customerInfo || {}, // If direct customer
      salesman: req.user._id,
      items: processedItems,
      totalAmount: grandTotal,
      grandTotal: grandTotal,
      validUntil,
      status: initialStatus,
      marginStatus: marginStatus
    });

    res.status(201).json({
      success: true,
      message: isLowMargin ? "Quote requires Manager Approval (Low Margin)." : "Quote Created Successfully.",
      quote
    });

  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// 2. Manager Approval (For Low Margin Quotes)
exports.approveQuotation = async (req, res) => {
  try {
    const quote = await Quotation.findById(req.params.id);
    if (!quote) return res.status(404).json({ message: "Quote not found" });

    quote.status = 'APPROVED'; // Manager overrides the low margin warning
    await quote.save();

    // SPOT DISCOUNT AUDIT TRAIL
    if (quote.marginStatus === 'Low_Margin') {
      await AuditLog.create({
        action: 'APPROVED_LOW_MARGIN_QUOTATION',
        performedBy: req.user._id,
        targetId: quote._id.toString(),
        details: { message: "Manager approved a spot discount quotation", requestedBy: quote.salesman },
        ipAddress: req.ip
      });
    }

    res.json({ success: true, message: "Quote Approved. Salesman can now send it." });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// 3. THE CONVERSION ENGINE (Quote -> Order) routed through orderService.js
exports.convertQuoteToOrder = async (req, res) => {
  const { id } = req.params;

  try {
    const quote = await Quotation.findById(id);
    if (!quote) return res.status(404).json({ message: 'Quotation not found' });

    if (req.user?.role === 'Salesman' && String(quote.salesman) !== String(req.user._id || req.user.id)) {
      return res.status(403).json({ message: 'Not authorized to convert this quotation' });
    }

    if (quote.status === 'CONVERTED') return res.status(400).json({ message: 'Already converted!' });
    if (quote.status !== 'ACCEPTED' && quote.status !== 'APPROVED') {
      return res.status(400).json({ message: 'Quote must be Accepted or Approved first.' });
    }
    if (quote.validUntil && new Date() > quote.validUntil) {
      return res.status(400).json({ message: 'Quotation Expired!' });
    }
    if (!quote.retailer) {
      return res.status(400).json({ message: 'Retailer is required to convert quotation to an order.' });
    }

    const conversionItems = quote.items.map((item) => ({
      product: item.product,
      quantity: item.quantity,
      unitPrice: item.quotedPrice,
    }));

    const { order, isOverLimit } = await createOrderAtomic({
      retailerId: quote.retailer,
      salesmanId: quote.salesman,
      actorId: req.user._id || req.user.id,
      items: conversionItems,
      deliveryInfo: quote.deliveryInfo,
      paymentTerms: req.body?.paymentTerms || 'Credit',
      discountOverride: 0,
      ipAddress: req.ip,
      sourceReason: `Converted from Quotation ${quote.quotationNumber}`,
      beforeCommit: async ({ session, order: createdOrder, registerCompensation }) => {
        const updatedQuote = await Quotation.findOneAndUpdate(
          { _id: quote._id, status: { $in: ['ACCEPTED', 'APPROVED'] } },
          { $set: { status: 'CONVERTED', convertedOrderId: createdOrder._id } },
          withSession(session, { new: true })
        );
        if (!updatedQuote) {
          const err = new Error('Quotation was already converted concurrently.');
          err.statusCode = 409;
          throw err;
        }
        registerCompensation(async () => {
          await Quotation.findByIdAndUpdate(quote._id, {
            $set: { status: quote.status },
            $unset: { convertedOrderId: 1 },
          });
        });
      },
    });

    res.json({
      success: true,
      requiresCreditApproval: isOverLimit,
      message: isOverLimit
        ? 'Quotation converted to Pending order (held for Credit Approval).'
        : 'Quotation successfully converted to Order!',
      orderId: order._id,
      order,
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ message: err.message });
  }
};

// 4. GET All Quotations
exports.getQuotations = async (req, res) => {
  try {
    const { limit, skip } = getPaginationParams(req, 100, 200);
    let query = {};
    if (req.user.role === 'Salesman') {
      query.salesman = req.user._id;
    }
    const quotes = await Quotation.find(query)
      .populate('retailer', 'shopName')
      .populate('salesman', 'username')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();
    res.json(quotes);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// 5. GET single quote
exports.getQuotationById = async (req, res) => {
  try {
    const quote = await Quotation.findById(req.params.id)
      .populate('retailer', 'shopName address')
      .populate('items.product', 'name sku productCode');
    if (!quote) return res.status(404).json({ message: 'Quote not found' });
    if (req.user?.role === 'Salesman' && String(quote.salesman) !== String(req.user._id || req.user.id)) {
      return res.status(403).json({ message: 'Not authorized to view this quotation' });
    }
    res.json(quote);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// 6. REJECT quote
exports.rejectQuotation = async (req, res) => {
  try {
    const quote = await Quotation.findById(req.params.id);
    if (!quote) return res.status(404).json({ message: "Quote not found" });

    quote.status = 'REJECTED';
    await quote.save();

    res.json({ success: true, message: "Quote Rejected." });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};