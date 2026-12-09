const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');

const {
    recordPayment,
    getEODReport,
    getPayments,
    updatePaymentStatus
} = require('../controllers/paymentController');

router.use(protect);

router.post('/', authorize('Salesman', 'Manager', 'Boss', 'Admin'), recordPayment);
router.get('/', authorize('Salesman', 'Manager', 'Boss', 'Admin'), getPayments);
router.get('/eod-report', authorize('Salesman', 'Warehouse', 'Manager', 'Boss', 'Admin'), getEODReport);
router.patch('/:id/status', authorize('Admin', 'Boss', 'Manager'), updatePaymentStatus);

module.exports = router;
