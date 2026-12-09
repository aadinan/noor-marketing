const express = require('express');
const router = express.Router();
const {
  createCollection,
  getCollections,
  approveDiscount,
  getEodReport,
  getTodaysCollections
} = require('../controllers/collectionController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect); // All collection routes require login

// EOD Report - must be before /:id routes
router.get('/today', authorize('Salesman', 'Manager', 'Boss', 'Admin'), getTodaysCollections);
router.get('/eod-report', authorize('Salesman', 'Warehouse', 'Manager', 'Boss', 'Admin'), getEodReport);

// Approve spot discount
router.put('/:id/approve-discount', authorize('Manager', 'Boss', 'Admin'), approveDiscount);

// Standard CRUD
router.post('/', authorize('Salesman', 'Manager', 'Boss', 'Admin'), createCollection);
router.get('/', authorize('Salesman', 'Manager', 'Boss', 'Admin'), getCollections);

module.exports = router;