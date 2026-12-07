const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');
const {
  createPurchaseOrder,
  getPurchaseOrders,
  getPurchaseOrderById,
  updatePurchaseOrderStatus,
  receivePurchaseOrder,
  receiveStockBatch,
} = require('../controllers/purchaseOrderController');

router.use(protect);

router.post('/', authorize('Admin', 'Boss', 'Manager', 'Warehouse'), createPurchaseOrder);
router.get('/', authorize('Admin', 'Boss', 'Manager', 'Warehouse'), getPurchaseOrders);
router.post('/receive', authorize('Admin', 'Boss', 'Manager', 'Warehouse'), receiveStockBatch);
router.get('/:id', authorize('Admin', 'Boss', 'Manager', 'Warehouse'), getPurchaseOrderById);
router.put('/:id/status', authorize('Admin', 'Boss', 'Manager', 'Warehouse'), updatePurchaseOrderStatus);
router.put('/:id/receive', authorize('Admin', 'Boss', 'Manager', 'Warehouse'), receivePurchaseOrder);

module.exports = router;
