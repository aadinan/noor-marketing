const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');
const ctrl = require('../controllers/estimateController');

router.use(protect);

router.post('/', authorize('Salesman', 'Manager', 'Boss', 'Admin'), ctrl.createEstimate);
router.get('/', authorize('Salesman', 'Manager', 'Boss', 'Admin'), ctrl.getEstimates);
router.get('/:id', authorize('Salesman', 'Manager', 'Boss', 'Admin'), ctrl.getEstimateById);
router.put('/:id/approve', authorize('Manager', 'Boss', 'Admin'), ctrl.approveEstimate);
router.put('/:id/reject', authorize('Manager', 'Boss', 'Admin'), ctrl.rejectEstimate);
router.post('/:id/convert', authorize('Salesman', 'Manager', 'Boss', 'Admin'), ctrl.convertEstimateToOrder);

module.exports = router;
