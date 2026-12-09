const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');

const whatsappRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.WHATSAPP_RATE_LIMIT_MAX) || 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many WhatsApp dispatch requests. Please try again later.' },
});

const { 
  createOrder, 
  createQuickPosOrder,
  approveCreditOrder,
  getOrders, 
  updateOrderStatus, 
  getOrderById, 
  cancelOrder,
  getOrderInvoice,
  sendOrderInvoiceWhatsApp
} = require('../controllers/orderController');

router.use(protect); // All routes require login

router.post('/quick-pos', authorize('Salesman', 'Manager', 'Boss', 'Admin'), createQuickPosOrder);
router.post('/', authorize('Salesman', 'Manager', 'Boss', 'Admin'), createOrder);
router.put('/:id/approve-credit', authorize('Manager', 'Boss', 'Admin'), approveCreditOrder);
router.get('/', authorize('Salesman', 'Warehouse', 'Manager', 'Boss', 'Admin'), getOrders);
router.get('/:id/invoice', authorize('Salesman', 'Warehouse', 'Manager', 'Boss', 'Admin'), getOrderInvoice);
router.post('/:id/send-whatsapp', whatsappRateLimiter, authorize('Salesman', 'Manager', 'Boss', 'Admin'), sendOrderInvoiceWhatsApp);
router.get('/:id', authorize('Salesman', 'Warehouse', 'Manager', 'Boss', 'Admin'), getOrderById);
router.patch('/:id/status', authorize('Salesman', 'Warehouse', 'Manager', 'Boss', 'Admin'), updateOrderStatus);
router.post('/:id/cancel', authorize('Manager', 'Boss', 'Admin'), cancelOrder);

module.exports = router;