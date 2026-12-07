const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');
const {
    getTransactionHistory,
    triggerInventoryAnalysis,
    getLowStockAlerts,
    reportStockException,
    getStockExceptions,
    reconcileStockException
} = require('../controllers/inventoryController');

router.use(protect);

router.get('/history/:productId', getTransactionHistory);
router.get('/alerts', getLowStockAlerts);
router.post('/run-analysis', authorize('Admin', 'Boss', 'Manager', 'Warehouse'), triggerInventoryAnalysis);
router.get('/exceptions', authorize('Warehouse', 'Manager', 'Admin', 'Boss'), getStockExceptions);
router.post('/exceptions', authorize('Warehouse', 'Manager', 'Admin', 'Boss'), reportStockException);
router.put('/exceptions/:id/reconcile', authorize('Manager', 'Admin', 'Boss'), reconcileStockException);

module.exports = router;
