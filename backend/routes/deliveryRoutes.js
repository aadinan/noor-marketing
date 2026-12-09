const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');
const ctrl = require('../controllers/deliveryController');

router.use(protect);

router.get('/', authorize('Salesman', 'Warehouse', 'Manager', 'Boss', 'Admin'), ctrl.getDeliveryList);
router.get('/all', authorize('Manager', 'Boss', 'Admin'), ctrl.getAllDeliveries);
router.get('/history', authorize('Salesman', 'Warehouse', 'Manager', 'Boss', 'Admin'), ctrl.getDeliveryHistory);
router.patch('/:id/deliver', authorize('Salesman', 'Manager', 'Boss', 'Admin'), ctrl.markDelivered);

module.exports = router;
