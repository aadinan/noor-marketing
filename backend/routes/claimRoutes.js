const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');
const {
  listClaims,
  previewClaim,
  createClaim,
  settleClaim,
  rejectClaim,
} = require('../controllers/claimController');

router.use(protect);
router.use(authorize('Admin', 'Boss', 'Manager'));

router.get('/', listClaims);
router.post('/preview', previewClaim);
router.post('/', createClaim);
router.post('/:id/settle', settleClaim);
router.post('/:id/reject', rejectClaim);

module.exports = router;
