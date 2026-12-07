const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');
const {
  getTodayBeat,
  checkInAtRetailer,
  getBeatHistory,
} = require('../controllers/beatController');

router.use(protect);

router.get('/today', authorize('Salesman', 'Manager', 'Boss', 'Admin'), getTodayBeat);
router.post('/check-in', authorize('Salesman', 'Manager', 'Boss', 'Admin'), checkInAtRetailer);
router.get('/history', authorize('Salesman', 'Manager', 'Boss', 'Admin'), getBeatHistory);

module.exports = router;
