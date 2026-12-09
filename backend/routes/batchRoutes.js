const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');
const {
  listBatches,
  getNearExpiryBatches,
  previewFEFOAllocation,
  inwardBatch,
  updateBatchStatus,
} = require('../controllers/batchController');

router.use(protect);

router.get('/', authorize('Warehouse', 'Manager', 'Boss', 'Admin'), listBatches);
router.get('/near-expiry', authorize('Warehouse', 'Manager', 'Boss', 'Admin'), getNearExpiryBatches);
router.post('/fefo-preview', authorize('Warehouse', 'Manager', 'Boss', 'Admin'), previewFEFOAllocation);
router.post('/', authorize('Warehouse', 'Manager', 'Boss', 'Admin'), inwardBatch);
router.patch('/:id/status', authorize('Warehouse', 'Manager', 'Boss', 'Admin'), updateBatchStatus);

module.exports = router;
