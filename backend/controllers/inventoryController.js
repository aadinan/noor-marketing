const InventoryTransaction = require('../models/InventoryTransaction');
const Product = require('../models/Product');
const StockException = require('../models/StockException');
const { runInventoryAnalysis } = require('../utils/inventoryEngine');

// @desc    Get Transaction History for a single product
// @route   GET /api/inventory/history/:productId
// @access  Private
exports.getTransactionHistory = async (req, res) => {
    try {
        const history = await InventoryTransaction.find({ productId: req.params.productId })
            .populate('user', 'username')
            .sort({ createdAt: -1 });
        res.json(history);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// @desc    Trigger Scientific Inventory Analysis manually
// @route   POST /api/inventory/run-analysis
// @access  Private (Admin / Warehouse)
exports.triggerInventoryAnalysis = async (req, res) => {
    try {
        const alerts = await runInventoryAnalysis();
        res.json({ success: true, message: "Analysis complete", alerts });
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// @desc    Get Low Stock Alerts mapped by the ABC analysis 
// @route   GET /api/inventory/alerts
// @access  Private
exports.getLowStockAlerts = async (req, res) => {
    try {
        const products = await Product.find({
            $expr: { $lte: ["$inventory.stockCount", "$metrics.reorderPoint"] },
            "metrics.classification": { $ne: "Dead" }
        }).select('name sku inventory metrics');

        res.json(products);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// @desc    Report a stock count discrepancy
// @route   POST /api/inventory/exceptions
// @access  Private
exports.reportStockException = async (req, res) => {
    try {
        const { productId, actualCount, notes, photoProofUrl } = req.body;

        const product = await Product.findById(productId);
        if (!product) return res.status(404).json({ message: "Product not found" });

        const systemCount = product.inventory.stockCount;
        const parsedActual = Number(actualCount);
        if (!Number.isFinite(parsedActual) || parsedActual < 0) {
            return res.status(400).json({ message: "actualCount must be a non-negative number" });
        }
        const discrepancy = parsedActual - systemCount;

        const exception = await StockException.create({
            product: productId,
            reportedBy: req.user._id || req.user.id,
            systemCount,
            actualCount: parsedActual,
            discrepancy,
            photoProofUrl,
            notes
        });

        res.status(201).json({ success: true, message: "Exception reported for Manager review.", data: exception });
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// @desc    List stock count exceptions (filterable by status)
// @route   GET /api/inventory/exceptions
// @access  Private (Warehouse, Manager, Boss, Admin)
exports.getStockExceptions = async (req, res) => {
    try {
        const query = req.sanitizedQuery || req.query || {};
        const filter = {};
        if (query.status && ['PENDING_REVIEW', 'APPROVED_ADJUSTMENT', 'REJECTED'].includes(query.status)) {
            filter.status = query.status;
        }

        const exceptions = await StockException.find(filter)
            .populate('product', 'name sku brand inventory')
            .populate('reportedBy', 'username role')
            .populate('reviewedBy', 'username role')
            .sort({ createdAt: -1 })
            .limit(100)
            .lean();

        res.json({ success: true, data: exceptions });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// @desc    Reconcile (approve adjustment or reject) a StockException atomically
// @route   PUT /api/inventory/exceptions/:id/reconcile
// @access  Private (Manager, Boss, Admin)
exports.reconcileStockException = async (req, res) => {
    try {
        const AuditLog = require('../models/AuditLog');
        const { runInTransaction, withSession } = require('../utils/transaction');

        const { action, resolutionNotes = '' } = req.body || {};
        if (!['approve', 'reject'].includes(action)) {
            return res.status(400).json({ success: false, message: "action must be 'approve' or 'reject'" });
        }

        const reviewerId = req.user._id || req.user.id;

        const result = await runInTransaction(async (session) => {
            const exception = await StockException.findById(req.params.id).session(session || null);
            if (!exception) {
                const err = new Error('Stock exception not found');
                err.statusCode = 404;
                throw err;
            }
            if (exception.status !== 'PENDING_REVIEW') {
                const err = new Error(`Exception already resolved with status ${exception.status}`);
                err.statusCode = 400;
                throw err;
            }

            const product = await Product.findById(exception.product).session(session || null);
            if (!product) {
                const err = new Error('Associated product not found');
                err.statusCode = 404;
                throw err;
            }

            const previousStock = Number(product.inventory?.stockCount) || 0;
            let newStock = previousStock;

            if (action === 'approve') {
                if (exception.actualCount < 0) {
                    const err = new Error('Reconciled stock count cannot be negative');
                    err.statusCode = 400;
                    throw err;
                }
                newStock = exception.actualCount;
                const delta = newStock - previousStock;

                await Product.findByIdAndUpdate(
                    product._id,
                    { $set: { 'inventory.stockCount': newStock } },
                    withSession(session)
                );

                await InventoryTransaction.create(
                    [{
                        productId: product._id,
                        user: reviewerId,
                        type: 'ADJUSTMENT',
                        quantity: delta,
                        reason: resolutionNotes || exception.notes || 'Stock Exception Reconciliation',
                        referenceId: String(exception._id),
                    }],
                    withSession(session)
                );

                exception.status = 'APPROVED_ADJUSTMENT';
            } else {
                exception.status = 'REJECTED';
            }

            exception.reviewedBy = reviewerId;
            exception.reviewedAt = new Date();
            exception.resolutionNotes = String(resolutionNotes || '').slice(0, 500);
            await exception.save(withSession(session));

            await AuditLog.create(
                [{
                    action: action === 'approve' ? 'STOCK_EXCEPTION_RECONCILED' : 'STOCK_EXCEPTION_REJECTED',
                    performedBy: reviewerId,
                    targetId: String(exception._id),
                    details: {
                        productName: product.name,
                        sku: product.sku,
                        before: {
                            status: 'PENDING_REVIEW',
                            stockCount: previousStock,
                        },
                        after: {
                            status: exception.status,
                            stockCount: newStock,
                        },
                        discrepancy: newStock - previousStock,
                        resolutionNotes: exception.resolutionNotes,
                    },
                    ipAddress: req.ip,
                }],
                withSession(session)
            );

            return { exception, previousStock, newStock };
        });

        res.json({
            success: true,
            message: action === 'approve'
                ? `Stock reconciled from ${result.previousStock} to ${result.newStock}.`
                : 'Stock exception rejected.',
            data: result.exception,
        });
    } catch (error) {
        res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};
