const User = require('../models/User');
const Retailer = require('../models/Retailer');
const AuditLog = require('../models/AuditLog');
const { computeAuditDiff } = require('../utils/auditDiff');

const ALLOWED_ROLES = ['Boss', 'Admin', 'Manager', 'Warehouse', 'Salesman', 'Retailer'];

// --- HELPER: Internal Audit Logger ---
// We use this internally so we don't repeat code
const logAction = async (action, actorId, targetId, details, ip) => {
  await AuditLog.create({
    action,
    performedBy: actorId,
    targetId,
    details,
    ipAddress: ip
  });
};

const { getPaginationParams } = require('../utils/sanitizeQuery');

// @desc    Get All Users (Admin Only)
// @route   GET /api/users
exports.getAllUsers = async (req, res) => {
  try {
    const { limit, skip } = getPaginationParams(req, 100, 200);
    // Hide passwords from the result
    const users = await User.find()
      .select('-password')
      .populate('retailerId', 'shopName phoneNumber')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();
    res.json(users);
  } catch (err) {
    res.status(500).json({ message: "Server Error" });
  }
};

// @desc    Create New Staff / Portal Retailer Member
// @route   POST /api/users
exports.createUser = async (req, res) => {
  try {
    const { username, password, role, retailerId } = req.body || {};

    if (!username || !password) {
      return res.status(400).json({ message: 'Username and password are required' });
    }
    const targetRole = role || 'Salesman';
    if (!ALLOWED_ROLES.includes(targetRole)) {
      return res.status(400).json({ message: `Invalid role '${targetRole}'` });
    }

    let resolvedRetailerId = null;
    if (targetRole === 'Retailer') {
      if (!retailerId) {
        return res.status(400).json({ message: 'retailerId is required when creating a Retailer portal user' });
      }
      const retailerExists = await Retailer.findById(retailerId).select('_id').lean();
      if (!retailerExists) {
        return res.status(404).json({ message: 'Linked Retailer account not found' });
      }
      resolvedRetailerId = retailerExists._id;
    }

    // 1. Check if user exists
    const userExists = await User.findOne({ username: String(username).trim() });
    if (userExists) return res.status(400).json({ message: "Username already taken" });

    // 2. Create User (Password hashing happens in Model pre-save)
    const newUser = await User.create({
      username: String(username).trim(),
      password,
      role: targetRole,
      retailerId: resolvedRetailerId,
    });

    // 3. AUDIT LOG: Record who provisioned this account
    await logAction(
      'USER_CREATED',
      req.user.id,
      newUser._id,
      { role: newUser.role, username: newUser.username, retailerId: resolvedRetailerId },
      req.ip
    );

    const safeUser = {
      _id: newUser._id,
      username: newUser.username,
      role: newUser.role,
      retailerId: newUser.retailerId || null,
      isActive: newUser.isActive,
      createdAt: newUser.createdAt,
    };

    res.status(201).json({ message: "User created successfully", user: safeUser });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// @desc    Update User Role, Retailer link, or Password
// @route   PUT /api/users/:id
exports.updateUser = async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: "User not found" });

    const { role, password, isActive, retailerId } = req.body || {};
    const oldRole = user.role;

    if (role && !ALLOWED_ROLES.includes(role)) {
      return res.status(400).json({ message: `Invalid role '${role}'` });
    }

    const nextRole = role || user.role;
    if (nextRole === 'Retailer') {
      const candidateRetailerId = retailerId !== undefined ? retailerId : user.retailerId;
      if (!candidateRetailerId) {
        return res.status(400).json({ message: 'retailerId is required for Retailer role' });
      }
      if (retailerId !== undefined) {
        const exists = await Retailer.findById(retailerId).select('_id').lean();
        if (!exists) {
          return res.status(404).json({ message: 'Linked Retailer account not found' });
        }
        user.retailerId = exists._id;
      }
    } else if (role && role !== 'Retailer') {
      user.retailerId = null;
    }

    // Update Fields
    if (role) user.role = role;
    if (password) user.password = password; // Will be re-hashed by Model
    if (typeof isActive === 'boolean') user.isActive = isActive;

    // Revoke existing JWTs whenever role, password, retailer link, or active status changes
    if (role || password || typeof isActive === 'boolean' || retailerId !== undefined) {
      user.tokenVersion = (user.tokenVersion || 0) + 1;
    }

    await user.save();

    // 4. AUDIT LOG: Record structured before/after diff
    await logAction(
      'USER_UPDATED',
      req.user._id || req.user.id,
      user._id,
      {
        username: user.username,
        before: { role: oldRole },
        after: { role: user.role, passwordChanged: Boolean(password) },
        change: `Role changed from ${oldRole} to ${role || oldRole}`
      },
      req.ip
    );

    res.json({ message: "User updated successfully" });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// @desc    Soft-Delete (Deactivate) User & revoke all active JWTs
// @route   DELETE /api/users/:id
exports.deleteUser = async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: "User not found" });

    // Prevent deleting yourself
    if (user._id.toString() === String(req.user._id || req.user.id)) {
      return res.status(400).json({ message: "You cannot deactivate yourself!" });
    }

    user.isActive = false;
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    await user.save();

    // 5. AUDIT LOG: Critical Action
    await logAction(
      'USER_DEACTIVATED',
      req.user._id || req.user.id,
      user._id,
      { deactivatedUsername: user.username, role: user.role },
      req.ip
    );

    res.json({ success: true, softDeleted: true, message: "User deactivated and sessions revoked" });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// @desc    Get Audit Logs with computed field-level diffs (For Admin Dashboard)
// @route   GET /api/users/audit-logs
exports.getAuditLogs = async (req, res) => {
  try {
    const query = req.sanitizedQuery || req.query || {};
    const filter = {};
    if (query.action && typeof query.action === 'string' && query.action !== 'ALL') {
      filter.action = query.action.trim();
    }

    const limit = Math.min(200, Math.max(1, Number(query.limit) || 100));
    const logs = await AuditLog.find(filter)
      .populate('performedBy', 'username role')
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();

    const enriched = logs.map((log) => ({
      ...log,
      fieldDiffs: computeAuditDiff(log.details),
    }));

    res.json(enriched);
  } catch {
    res.status(500).json({ message: "Failed to fetch logs" });
  }
};