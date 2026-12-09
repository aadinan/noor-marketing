const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');
const {
  listTransfers,
  createTransfer,
  dispatchTransfer,
  receiveTransfer,
  cancelTransfer,
} = require('../controllers/transferController');

router.use(protect);

router.get('/', authorize('Warehouse', 'Manager', 'Boss', 'Admin'), listTransfers);
router.post('/', authorize('Warehouse', 'Manager', 'Boss', 'Admin'), createTransfer);
router.post('/:id/dispatch', authorize('Warehouse', 'Manager', 'Boss', 'Admin'), dispatchTransfer);
router.post('/:id/receive', authorize('Warehouse', 'Manager', 'Boss', 'Admin'), receiveTransfer);
router.post('/:id/cancel', authorize('Warehouse', 'Manager', 'Boss', 'Admin'), cancelTransfer);

module.exports = router;
