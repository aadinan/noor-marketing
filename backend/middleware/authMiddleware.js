const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
const { getJwtSecret } = require('../utils/jwtSecret');

const protect = async (req, res, next) => {
  let token;

  // 1. Check if the header has "Bearer <token>"
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
    try {
      // 2. Extract the token
      token = req.headers.authorization.split(' ')[1];

      // 3. Verify the token using your Secret Key
      const decoded = jwt.verify(token, getJwtSecret());

      if (mongoose.connection.readyState !== 1) {
        if (process.env.NODE_ENV === 'production') {
          return res.status(503).json({ message: 'Service temporarily unavailable (database offline)' });
        }
        req.user = {
          _id: decoded.id,
          id: decoded.id,
          role: decoded.role,
          username: decoded.username || 'Demo User',
          retailerId: decoded.retailerId || null,
        };
        return next();
      }

      // 4. Find the user and attach it to the request object (excluding password)
      req.user = await User.findById(decoded.id).select('-password');

      if (!req.user) {
        return res.status(401).json({ message: 'Not authorized, user not found' });
      }

      if (req.user.isActive === false) {
        return res.status(401).json({ message: 'Not authorized, account deactivated' });
      }

      if (
        typeof decoded.tokenVersion === 'number' &&
        typeof req.user.tokenVersion === 'number' &&
        decoded.tokenVersion !== req.user.tokenVersion
      ) {
        return res.status(401).json({ message: 'Not authorized, token revoked' });
      }

      return next(); // Pass control to the next function (the controller)
    } catch (error) {
      return res.status(401).json({ message: 'Not authorized, token failed' });
    }
  }

  if (!token) {
    return res.status(401).json({ message: 'Not authorized, no token' });
  }
};

// RBAC: Middleware to grant access to specific roles
const authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user || !req.user.role) {
      return res.status(401).json({ message: 'Not authorized' });
    }
    if (!roles.map(r => r.toLowerCase()).includes(req.user.role.toLowerCase())) {
      return res.status(403).json({ 
        message: `User role '${req.user.role}' is not authorized to access this route` 
      });
    }
    next();
  };
};

module.exports = { protect, authorize };