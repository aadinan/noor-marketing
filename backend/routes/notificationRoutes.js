const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');
const ctrl = require('../controllers/notificationController');

const ALL_STAFF_ROLES = ['Salesman', 'Warehouse', 'Manager', 'Boss', 'Admin'];

router.use(protect);

router.get('/', authorize(...ALL_STAFF_ROLES), ctrl.getNotifications);
router.get('/unread-count', authorize(...ALL_STAFF_ROLES), ctrl.getUnreadCount);
router.patch('/:id/read', authorize(...ALL_STAFF_ROLES), ctrl.markRead);
router.patch('/mark-all-read', authorize(...ALL_STAFF_ROLES), ctrl.markAllRead);

module.exports = router;
