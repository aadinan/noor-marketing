const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');
const {
    requestLimitIncrease,
    approveCreditRequest,
    getPendingCreditRequests,
    rejectCreditRequest,
    getCreditAgingReport,
    sendCreditReminders
} = require('../controllers/creditController');

const whatsappReminderRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: Number(process.env.WHATSAPP_RATE_LIMIT_MAX) || 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: 'Too many WhatsApp reminder requests. Please try again later.' },
});

router.use(protect);

router.post('/request', authorize('Salesman', 'Manager', 'Boss', 'Admin'), requestLimitIncrease);
router.get('/pending', authorize('Admin', 'Boss', 'Manager'), getPendingCreditRequests);
router.get('/aging-report', authorize('Admin', 'Boss', 'Manager'), getCreditAgingReport);
router.post('/send-reminders', whatsappReminderRateLimiter, authorize('Admin', 'Boss', 'Manager'), sendCreditReminders);
router.put('/:id/approve', authorize('Admin', 'Boss', 'Manager'), approveCreditRequest);
router.put('/:id/reject', authorize('Admin', 'Boss', 'Manager'), rejectCreditRequest);

module.exports = router;
