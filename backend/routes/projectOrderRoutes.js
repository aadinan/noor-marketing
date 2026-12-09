const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');
const ctrl = require('../controllers/projectOrderController');

router.use(protect);

router.post('/', authorize('Salesman', 'Manager', 'Boss', 'Admin'), ctrl.createProjectQuotation);
router.get('/', authorize('Salesman', 'Manager', 'Boss', 'Admin'), ctrl.getProjectOrders);
router.get('/:id', authorize('Salesman', 'Manager', 'Boss', 'Admin'), ctrl.getProjectOrderById);
router.put('/:id/approve', authorize('Manager', 'Boss', 'Admin'), ctrl.approveProjectOrder);
router.put('/:id/reject', authorize('Manager', 'Boss', 'Admin'), ctrl.rejectProjectOrder);
router.post('/:id/convert', authorize('Salesman', 'Manager', 'Boss', 'Admin'), ctrl.convertProjectToActiveOrder);

module.exports = router;
