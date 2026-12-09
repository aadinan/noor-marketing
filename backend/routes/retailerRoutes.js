const express = require('express');
const router = express.Router();

const { createRetailer, getRetailers, getRetailerById, updateRetailer, deleteRetailer, freezeCredit, getDormantRetailers } = require('../controllers/retailerController');
const { protect, authorize } = require('../middleware/authMiddleware');

// Protect all routes below this line
router.use(protect);

router.post('/', authorize('Salesman', 'Manager', 'Boss', 'Admin'), createRetailer);       // Add Shop
router.post('/quick-add', authorize('Salesman', 'Manager', 'Boss', 'Admin'), require('../controllers/retailerController').createRetailerQuick); // Minimal quick add
router.get('/dormant', authorize('Salesman', 'Manager', 'Boss', 'Admin'), getDormantRetailers); // Dormant Shops
router.get('/', authorize('Salesman', 'Warehouse', 'Manager', 'Boss', 'Admin'), getRetailers);          // List Shops
router.get('/:id', authorize('Salesman', 'Warehouse', 'Manager', 'Boss', 'Admin'), getRetailerById);    // Get Single Shop
router.put('/:id', authorize('Salesman', 'Manager', 'Boss', 'Admin'), updateRetailer);     // Update Shop
router.delete('/:id', authorize('Admin', 'Boss', 'Manager'), deleteRetailer);  // Delete Shop
router.put('/:id/freeze', authorize('Admin', 'Boss', 'Manager'), freezeCredit); // Freeze/Unfreeze Credit

module.exports = router;
