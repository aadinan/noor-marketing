const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');
const {
  getGstr1Export,
  getGstr3bExport,
  getEwayBillExport,
} = require('../controllers/gstController');

router.use(protect);
router.use(authorize('Admin', 'Boss', 'Manager'));

router.get('/gstr1', getGstr1Export);
router.get('/gstr3b', getGstr3bExport);
router.get('/eway-bill', getEwayBillExport);

module.exports = router;
