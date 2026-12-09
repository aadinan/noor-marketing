const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');
const {
  listReturns,
  createReturn,
  inspectReturn,
  approveReturn,
  rejectReturn,
} = require('../controllers/returnController');

router.use(protect);

router.get('/', authorize('Salesman', 'Warehouse', 'Manager', 'Boss', 'Admin'), listReturns);
router.post('/', authorize('Salesman', 'Manager', 'Boss', 'Admin'), createReturn);
router.put('/:id/inspect', authorize('Warehouse', 'Manager', 'Boss', 'Admin'), inspectReturn);
router.post('/:id/approve', authorize('Manager', 'Boss', 'Admin'), approveReturn);
router.post('/:id/reject', authorize('Manager', 'Boss', 'Admin'), rejectReturn);

module.exports = router;
