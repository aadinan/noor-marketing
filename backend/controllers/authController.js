const mongoose = require('mongoose');
const User = require('../models/User');
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../utils/jwtSecret');

// Offline fallback users matching README.md seeded accounts (non-production only when MongoDB is disconnected)
const OFFLINE_DEMO_USERS = [
  { _id: '000000000000000000000001', username: 'Boss Ish', role: 'Boss' },
  { _id: '000000000000000000000002', username: 'Admin Tech', role: 'Admin' },
  { _id: '000000000000000000000003', username: 'Manager Khan', role: 'Manager' },
  { _id: '000000000000000000000004', username: 'sale', role: 'Salesman' },
  { _id: '000000000000000000000005', username: 'Salesman B', role: 'Salesman' },
  { _id: '000000000000000000000006', username: 'wh', role: 'Warehouse' },
];

exports.login = async (req, res) => {
  const { username, password } = req.body || {};

  if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
    return res.status(400).json({ message: 'Username and password are required' });
  }

  if (mongoose.connection.readyState !== 1) {
    if (process.env.NODE_ENV === 'production') {
      return res.status(503).json({ message: 'Service temporarily unavailable (database offline)' });
    }
    const demoUser = OFFLINE_DEMO_USERS.find((u) => u.username === username);
    if (demoUser && password === 'pass123') {
      const token = jwt.sign(
        { id: demoUser._id, role: demoUser.role, username: demoUser.username },
        getJwtSecret(),
        { expiresIn: '30d' }
      );
      return res.json({
        _id: demoUser._id,
        username: demoUser.username,
        role: demoUser.role,
        token,
      });
    }
    return res.status(401).json({ message: 'Invalid credentials' });
  }

  try {
    const user = await User.findOne({ username: username.trim() }).select('+password');

    if (!user) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    if (user.isActive === false) {
      return res.status(401).json({ message: 'Account is deactivated' });
    }

    const isMatch = await user.matchPassword(password);

    if (isMatch) {
      const tokenPayload = {
        id: user._id,
        role: user.role,
        tokenVersion: user.tokenVersion || 0,
      };
      if (user.retailerId) {
        tokenPayload.retailerId = user.retailerId;
      }
      const token = jwt.sign(tokenPayload, getJwtSecret(), { expiresIn: '30d' });

      return res.json({
        _id: user._id,
        username: user.username,
        role: user.role,
        retailerId: user.retailerId || null,
        token: token,
      });
    } else {
      return res.status(401).json({ message: 'Invalid credentials' });
    }
  } catch (error) {
    res.status(500).json({ message: 'Server Error' });
  }
};

exports.getProfile = async (req, res) => {
  if (mongoose.connection.readyState !== 1) {
    if (process.env.NODE_ENV === 'production') {
      return res.status(503).json({ message: 'Service temporarily unavailable (database offline)' });
    }
    return res.json(req.user || {});
  }
  try {
    const user = await User.findById(req.user.id).select('-password');
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json(user);
  } catch (error) {
    res.status(500).json({ message: 'Server Error' });
  }
};