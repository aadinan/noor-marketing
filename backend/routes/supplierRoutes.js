const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');
const {
  createSupplier,
  getSuppliers,
  getSupplierById,
} = require('../controllers/supplierController');
const {
  createPurchaseOrder,
  getPurchaseOrders,
  getPurchaseOrderById,
  updatePurchaseOrderStatus,
  receivePurchaseOrder,
  receiveStockBatch,
} = require('../controllers/purchaseOrderController');

router.use(protect);

// Purchase Order aliases MUST come before /:id so Express does not treat "purchase-orders" as a supplier ObjectId
router.post('/purchase-orders', authorize('Admin', 'Boss', 'Manager', 'Warehouse'), createPurchaseOrder);
router.get('/purchase-orders', authorize('Admin', 'Boss', 'Manager', 'Warehouse'), getPurchaseOrders);
router.post('/purchase-orders/receive', authorize('Admin', 'Boss', 'Manager', 'Warehouse'), receiveStockBatch);
router.get('/purchase-orders/:id', authorize('Admin', 'Boss', 'Manager', 'Warehouse'), getPurchaseOrderById);
router.put('/purchase-orders/:id/status', authorize('Admin', 'Boss', 'Manager', 'Warehouse'), updatePurchaseOrderStatus);
router.put('/purchase-orders/:id/receive', authorize('Admin', 'Boss', 'Manager', 'Warehouse'), receivePurchaseOrder);

// Supplier CRUD
router.post('/', authorize('Admin', 'Boss', 'Manager'), createSupplier);
router.get('/', authorize('Warehouse', 'Manager', 'Boss', 'Admin'), getSuppliers);
router.get('/:id', authorize('Warehouse', 'Manager', 'Boss', 'Admin'), getSupplierById);

module.exports = router;
