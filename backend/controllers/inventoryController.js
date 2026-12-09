const InventoryTransaction = require('../models/InventoryTransaction');
const Product = require('../models/Product');
const StockException = require('../models/StockException');
const { runInventoryAnalysis } = require('../utils/inventoryEngine');
const { getPaginationParams } = require('../utils/sanitizeQuery');

// @desc    Get Transaction History for a single product
// @route   GET /api/inventory/history/:productId
// @access  Private
exports.getTransactionHistory = async (req, res) => {
    try {
        const { limit, skip } = getPaginationParams(req, 100, 200);
        const history = await InventoryTransaction.find({ productId: req.params.productId })
            .populate('user', 'username')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean();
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
        const { limit, skip } = getPaginationParams(req, 100, 200);
        const products = await Product.find({
            isActive: { $ne: false },
            $expr: { $lte: ["$inventory.stockCount", "$metrics.reorderPoint"] },
            "metrics.classification": { $ne: "Dead" }
        })
            .select('name sku inventory metrics')
            .skip(skip)
            .limit(limit)
            .lean();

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

        const result = await runInTransaction(async (session, { registerCompensation }) => {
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

            const previousStock = Number(product.inventory?.stockCount ?? 0);
            let newStock = previousStock;
            let appliedDelta = 0;

            const targetStatus = action === 'approve' ? 'APPROVED_ADJUSTMENT' : 'REJECTED';
            const updatedException = await StockException.findOneAndUpdate(
                { _id: exception._id, status: 'PENDING_REVIEW' },
                {
                    $set: {
                        status: targetStatus,
                        reviewedBy: reviewerId,
                        reviewedAt: new Date(),
                        resolutionNotes: String(resolutionNotes || '').slice(0, 500),
                    },
                },
                withSession(session, { new: true })
            );
            if (!updatedException) {
                const err = new Error('Stock exception was already resolved concurrently.');
                err.statusCode = 409;
                throw err;
            }
            registerCompensation(async () => {
                await StockException.findByIdAndUpdate(exception._id, {
                    $set: { status: 'PENDING_REVIEW' },
                    $unset: { reviewedBy: 1, reviewedAt: 1 },
                });
            });

            if (action === 'approve') {
                // F-18: Apply relative discrepancy ($inc) with >= 0 guard instead of overwriting with stale actualCount
                const discrepancy = Number(exception.discrepancy);
                if (!Number.isFinite(discrepancy)) {
                    const err = new Error('Invalid stock discrepancy value');
                    err.statusCode = 400;
                    throw err;
                }
                appliedDelta = discrepancy;

                const filter = { _id: product._id };
                if (discrepancy < 0) {
                    filter['inventory.stockCount'] = { $gte: Math.abs(discrepancy) };
                }

                const updatedProduct = await Product.findOneAndUpdate(
                    filter,
                    { $inc: { 'inventory.stockCount': discrepancy } },
                    withSession(session, { new: true })
                );
                if (!updatedProduct) {
                    const err = new Error('Reconciliation would result in negative stock; please recount before approving.');
                    err.statusCode = 400;
                    throw err;
                }
                registerCompensation(async () => {
                    await Product.findByIdAndUpdate(product._id, {
                        $inc: { 'inventory.stockCount': -discrepancy },
                    });
                });

                newStock = Number(updatedProduct.inventory?.stockCount ?? 0);

                await InventoryTransaction.create(
                    [{
                        productId: product._id,
                        user: reviewerId,
                        type: 'ADJUSTMENT',
                        quantity: discrepancy,
                        reason: resolutionNotes || exception.notes || 'Stock Exception Reconciliation',
                        referenceId: String(exception._id),
                    }],
                    withSession(session)
                );
            }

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
                            status: updatedException.status,
                            stockCount: newStock,
                        },
                        discrepancy: appliedDelta,
                        resolutionNotes: updatedException.resolutionNotes,
                    },
                    ipAddress: req.ip,
                }],
                withSession(session)
            );

            return { exception: updatedException, previousStock, newStock };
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
