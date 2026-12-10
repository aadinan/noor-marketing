const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');
const {
  getMyLoyalty,
  getLoyaltyLedger,
  adjustLoyaltyPoints,
  redeemLoyaltyPoints,
} = require('../controllers/loyaltyController');

router.use(protect);

router.get('/me', authorize('Retailer'), getMyLoyalty);
router.get('/ledger', authorize('Admin', 'Boss', 'Manager'), getLoyaltyLedger);
router.post('/adjust', authorize('Admin', 'Boss', 'Manager'), adjustLoyaltyPoints);
router.post('/redeem', authorize('Admin', 'Boss', 'Manager'), redeemLoyaltyPoints);

module.exports = router;
