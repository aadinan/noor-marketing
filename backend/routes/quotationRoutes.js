const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');
const {
  createQuotation,
  approveQuotation,
  convertQuoteToOrder,
  getQuotations,
  getQuotationById,
  rejectQuotation
} = require('../controllers/quotationController');

router.use(protect);

router.post('/', authorize('Salesman', 'Manager', 'Boss', 'Admin'), createQuotation);
router.get('/', authorize('Salesman', 'Manager', 'Boss', 'Admin'), getQuotations);
router.get('/:id', authorize('Salesman', 'Manager', 'Boss', 'Admin'), getQuotationById);
router.put('/:id/approve', authorize('Admin', 'Boss', 'Manager'), approveQuotation);
router.put('/:id/reject', authorize('Admin', 'Boss', 'Manager'), rejectQuotation);
router.post('/:id/convert', authorize('Salesman', 'Manager', 'Boss', 'Admin'), convertQuoteToOrder);

module.exports = router;