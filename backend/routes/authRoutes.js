const crypto = require('crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const mongoose = require('mongoose');
const router = express.Router();
const { login } = require('../controllers/authController');
const { protect, authorize } = require('../middleware/authMiddleware');
const User = require('../models/User');
const { createUser } = require('../controllers/userController');

const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: Number(process.env.AUTH_RATE_LIMIT_MAX) || 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many authentication attempts. Please try again later.' },
});

function timingSafeMatch(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * @route   POST /api/auth/login
 * @desc    Authenticate user & get JWT token
 */
router.post('/login', authRateLimiter, login);

/**
 * @route   POST /api/auth/register
 * @desc    Create a new user (Admin only)
 * @access  Private
 */
router.post('/register', protect, authorize('Admin'), createUser);

/**
 * @route   POST /api/auth/register-admin
 * @desc    One-time initial Admin bootstrap (locked once any Admin/Boss exists)
 * @access  Protected by SETUP_SECRET_TOKEN + bootstrap count === 0
 */
router.post('/register-admin', authRateLimiter, async (req, res) => {
  const expectedSecret = process.env.SETUP_SECRET_TOKEN;
  const providedSecret = req.headers['x-setup-secret'];

  if (!expectedSecret || !timingSafeMatch(providedSecret, expectedSecret)) {
    return res.status(403).json({
      success: false,
      message: 'Admin bootstrap is disabled or setup secret is invalid',
    });
  }

  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({
      success: false,
      message: 'Service temporarily unavailable (database offline)',
    });
  }

  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || password.length < 6) {
    return res.status(400).json({
      success: false,
      message: 'Valid username and password (min 6 chars) are required',
    });
  }

  try {
    // 1. One-time bootstrap check: deny once any Admin or Boss already exists
    const existingAdminCount = await User.countDocuments({ role: { $in: ['Admin', 'Boss'] } });
    if (existingAdminCount > 0) {
      return res.status(403).json({
        success: false,
        message: 'Initial admin bootstrap is already completed',
      });
    }

    // 2. Check if username already exists
    const userExists = await User.findOne({ username: username.trim() });
    if (userExists) {
      return res.status(400).json({ success: false, message: 'Error: User already exists' });
    }

    // 3. Create Admin user (triggers .pre('save') bcrypt hook in User.js)
    const user = await User.create({
      username: username.trim(),
      password,
      role: 'Admin',
    });

    return res.status(201).json({
      success: true,
      _id: user._id,
      username: user.username,
      role: user.role,
      message: 'Admin account secured and created successfully',
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});

/**
 * @route   GET /api/auth/profile
 * @desc    Test protected route
 * @access  Private (Requires valid JWT)
 */
router.get('/profile', protect, (req, res) => {
  res.json({
    id: req.user._id,
    username: req.user.username,
    role: req.user.role,
    message: 'Security Verified: You have accessed a protected route!',
  });
});

module.exports = router;