const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');
const {
  listWarehouses,
  createWarehouse,
  updateWarehouse,
  deleteWarehouse,
} = require('../controllers/warehouseController');

router.use(protect);

router.get('/', authorize('Salesman', 'Warehouse', 'Manager', 'Boss', 'Admin'), listWarehouses);
router.post('/', authorize('Admin', 'Boss', 'Manager'), createWarehouse);
router.put('/:id', authorize('Admin', 'Boss', 'Manager'), updateWarehouse);
router.delete('/:id', authorize('Admin', 'Boss', 'Manager'), deleteWarehouse);

module.exports = router;
