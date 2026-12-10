const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');
const {
  getPortalDashboard,
  getPortalCatalog,
  getPortalSchemes,
  getPortalOrders,
  createPortalOrder,
  getPortalOrderInvoice,
  getPortalLedger,
} = require('../controllers/portalController');

router.use(protect);
router.use(authorize('Retailer'));

router.get('/dashboard', getPortalDashboard);
router.get('/catalog', getPortalCatalog);
router.get('/schemes', getPortalSchemes);
router.get('/orders', getPortalOrders);
router.post('/orders', createPortalOrder);
router.get('/orders/:id/invoice', getPortalOrderInvoice);
router.get('/ledger', getPortalLedger);

module.exports = router;
