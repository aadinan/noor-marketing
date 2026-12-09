const Product = require('../models/Product');
const { getSafeStringParam, getSafeNumberParam, escapeRegex } = require('../utils/sanitizeQuery');

const STANDARD_PRODUCT_FIELDS = ['sku', 'productCode', 'hsnCode', 'barcode', 'name', 'brand', 'category', 'specifications', 'trackingMode', 'minShelfLifeDays', 'valuationMethod'];
const PRIVILEGED_PRODUCT_FIELDS = ['basePrice', 'mrp', 'isActive'];
const ALLOWED_INVENTORY_FIELDS = ['stockCount', 'packagingQty', 'location', 'alertLevel', 'maxCapacity'];

function pickProductInventory(rawInventory, { allowStockCount = false } = {}) {
  if (!rawInventory || typeof rawInventory !== 'object') return undefined;
  const inv = {};
  for (const key of ALLOWED_INVENTORY_FIELDS) {
    if (key === 'stockCount' && !allowStockCount) continue;
    if (Object.prototype.hasOwnProperty.call(rawInventory, key)) {
      inv[key] = rawInventory[key];
    }
  }
  return Object.keys(inv).length > 0 ? inv : undefined;
}

// @desc    Add a new product to inventory
// @route   POST /api/products
// @access  Private (Warehouse, Manager, Boss, Admin)
exports.createProduct = async (req, res) => {
  try {
    const body = req.body || {};
    const payload = {};
    for (const key of [...STANDARD_PRODUCT_FIELDS, ...PRIVILEGED_PRODUCT_FIELDS]) {
      if (Object.prototype.hasOwnProperty.call(body, key)) {
        payload[key] = body[key];
      }
    }
    const safeInventory = pickProductInventory(body.inventory, { allowStockCount: true });
    if (safeInventory) {
      payload.inventory = safeInventory;
    }

    const product = await Product.create(payload);

    res.status(201).json({
      success: true,
      data: product
    });
  } catch (error) {
    // This catches duplicate SKU errors or missing required fields
    res.status(400).json({
      success: false,
      message: error.message
    });
  }
};

// @desc    Quick Add Product (Minimal payload)
// @route   POST /api/products/quick-add
// @access  Private (Admin, Warehouse, Manager, Boss)
exports.createProductQuick = async (req, res) => {
  try {
    const { name, sku, brand, price, category } = req.body;
    if (!name || !sku) return res.status(400).json({ success: false, message: "Name and SKU are required." });

    const newProduct = await Product.create({
      name,
      sku: sku.toUpperCase(),
      brand: brand || "General",
      category: category || "General",
      productCode: sku.toUpperCase(),
      basePrice: Number(price) || 0,
      mrp: Number(price) || 0,
      inventory: { 
        stockCount: 0,
        location: { zone: 'A', rack: 'General', shelf: 'Floor' }
      }
    });

    res.status(201).json({ success: true, data: newProduct });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Get all products (with Search & Filter)
// @route   GET /api/products?keyword=wipro
// @access  Private
exports.getProducts = async (req, res) => {
  try {
    // 1. Build Search Logic from sanitized Express 5 query
    const rawKeyword = getSafeStringParam(req, 'keyword');
    const safePattern = rawKeyword ? escapeRegex(rawKeyword) : '';
    const keyword = safePattern ? {
      $or: [
        { name: { $regex: safePattern, $options: 'i' } },
        { brand: { $regex: safePattern, $options: 'i' } },
        { sku: { $regex: safePattern, $options: 'i' } },
        { productCode: { $regex: safePattern, $options: 'i' } }
      ]
    } : {};

    // 2. Pagination Logic
    const page = Math.max(1, Math.floor(getSafeNumberParam(req, 'page', 1)));
    const limit = Math.min(200, Math.max(1, Math.floor(getSafeNumberParam(req, 'limit', 50))));
    const skip = (page - 1) * limit;

    // 3. Fetch from DB
    const products = await Product.find({ ...keyword }).limit(limit).skip(skip);
    const total = await Product.countDocuments({ ...keyword });

    res.json({
      success: true,
      count: products.length,
      total,
      page,
      pages: Math.ceil(total / limit),
      products
    });
  } catch (error) {
    res.status(500).json({ message: "Server Error" });
  }
};

// @desc    Lookup single product by barcode, SKU, or productCode (F-13)
// @route   GET /api/products/barcode/:barcode
// @access  Private
exports.getProductByBarcode = async (req, res) => {
  try {
    const rawCode = String(req.params.barcode || '').trim();
    if (!rawCode) {
      return res.status(400).json({ success: false, message: 'Barcode or SKU is required.' });
    }

    const upperCode = rawCode.toUpperCase();
    const product = await Product.findOne({
      $or: [
        { sku: upperCode },
        { productCode: upperCode },
        { sku: rawCode },
        { productCode: rawCode },
      ],
    }).lean();

    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    res.json({
      ...product,
      success: true,
      data: product,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// @desc    Update product stock or details
// @route   PUT /api/products/:id
// @access  Private (Admin, Manager, Warehouse)
exports.updateProduct = async (req, res) => {
  try {
    const body = req.body || {};
    const isPrivileged = req.user && ['Admin', 'Boss', 'Manager'].includes(req.user.role);
    const allowedTopLevel = isPrivileged
      ? [...STANDARD_PRODUCT_FIELDS, ...PRIVILEGED_PRODUCT_FIELDS]
      : STANDARD_PRODUCT_FIELDS;

    const updates = {};
    for (const key of allowedTopLevel) {
      if (Object.prototype.hasOwnProperty.call(body, key)) {
        updates[key] = body[key];
      }
    }

    const safeInventory = pickProductInventory(body.inventory, { allowStockCount: true });
    if (safeInventory) {
      for (const [k, v] of Object.entries(safeInventory)) {
        updates[`inventory.${k}`] = v;
      }
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No permitted fields provided for product update',
      });
    }

    const product = await Product.findByIdAndUpdate(
      req.params.id,
      { $set: updates },
      { new: true, runValidators: true }
    );

    if (!product) {
      return res.status(404).json({ message: 'Product not found' });
    }

    res.json({
      success: true,
      message: "Stock updated successfully",
      data: product
    });
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
};

const InventoryTransaction = require('../models/InventoryTransaction');

// @desc    Update stock and record movement
// @route   PATCH /api/products/:id/stock
exports.updateStock = async (req, res) => {
  const { quantity, type, reason, newLocation } = req.body;

  try {
    const product = await Product.findById(req.params.id);
    if (!product) return res.status(404).json({ message: "Product Not Found" });

    const oldStock = product.inventory.stockCount;
    const oldPath = product.inventory.physicalPath;

    // 1. Update Product Data
    product.inventory.stockCount += Number(quantity);

    // 2. If location is changing, update it
    if (newLocation) {
      product.inventory.location = { ...product.inventory.location, ...newLocation };
    }

    await product.save(); // Middleware handles the physicalPath and status auto-updates

    // 3. Create History Log
    await InventoryTransaction.create({
      productId: product._id,
      user: req.user._id,
      type,
      quantity,
      fromLocation: oldPath,
      toLocation: product.inventory.physicalPath,
      reason
    });

    res.json({ success: true, product });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Get Scientific Reorder List
// @route   GET /api/products/reorder-report
exports.getReorderReport = async (req, res) => {
  try {
    // 1. Find all products where Stock <= ReorderPoint
    // 2. Sort by Classification (A first, then B) so we buy Fast items first
    const reorderList = await Product.find({
      $expr: { $lte: ["$inventory.stockCount", "$metrics.reorderPoint"] },
      "metrics.classification": { $ne: "Dead" } // Ignore dead stock
    }).sort({ "metrics.classification": 1 }); // Sort A -> B -> C

    // Format for Frontend Table
    const report = reorderList.map(p => ({
      sku: p.sku,
      name: p.name,
      stock: p.inventory.stockCount,
      reorderPoint: p.metrics.reorderPoint,
      dailyUsage: p.metrics.averageDailySales,
      type: p.metrics.classification, // 'A' (High Priority) or 'B'
      suggestedOrder: Math.ceil(p.metrics.reorderPoint * 2) - p.inventory.stockCount // Suggest buying enough for 2 cycles
    }));

    res.json(report);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};