const express = require('express');
const { protect, authorize } = require('../middleware/authMiddleware');
const {
  listSchemes,
  getActiveSchemes,
  evaluateCartSchemes,
  createScheme,
  updateScheme,
  deactivateScheme,
} = require('../controllers/tradeSchemeController');

const router = express.Router();

// Static routes before /:id
router.get('/active', protect, authorize('Salesman', 'Manager', 'Boss', 'Admin'), getActiveSchemes);
router.post('/evaluate', protect, authorize('Salesman', 'Manager', 'Boss', 'Admin'), evaluateCartSchemes);

router.get('/', protect, authorize('Admin', 'Boss', 'Manager'), listSchemes);
router.post('/', protect, authorize('Admin', 'Boss', 'Manager'), createScheme);
router.put('/:id', protect, authorize('Admin', 'Boss', 'Manager'), updateScheme);
router.delete('/:id', protect, authorize('Admin', 'Boss', 'Manager'), deactivateScheme);

module.exports = router;
