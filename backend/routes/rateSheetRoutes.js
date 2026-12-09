const express = require('express');
const { protect, authorize } = require('../middleware/authMiddleware');
const {
  listRateSheets,
  resolvePrice,
  createRateSheet,
  updateRateSheet,
  deactivateRateSheet,
} = require('../controllers/rateSheetController');

const router = express.Router();

// Static /resolve route must come before /:id
router.get('/resolve', protect, authorize('Salesman', 'Warehouse', 'Manager', 'Boss', 'Admin'), resolvePrice);
router.get('/', protect, authorize('Salesman', 'Warehouse', 'Manager', 'Boss', 'Admin'), listRateSheets);
router.post('/', protect, authorize('Admin', 'Boss', 'Manager'), createRateSheet);
router.put('/:id', protect, authorize('Admin', 'Boss', 'Manager'), updateRateSheet);
router.delete('/:id', protect, authorize('Admin', 'Boss', 'Manager'), deactivateRateSheet);

module.exports = router;
