const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const { computeAuditDiff } = require('../utils/auditDiff');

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
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();
    res.json(users);
  } catch (err) {
    res.status(500).json({ message: "Server Error" });
  }
};

// @desc    Create New Staff Member
// @route   POST /api/users
exports.createUser = async (req, res) => {
  try {
    const { username, password, role } = req.body;

    // 1. Check if user exists
    const userExists = await User.findOne({ username });
    if (userExists) return res.status(400).json({ message: "Username already taken" });

    // 2. Create User (Password hashing happens in Model pre-save)
    const newUser = await User.create({ username, password, role });

    // 3. AUDIT LOG: Record who hired this person
    await logAction(
      'USER_CREATED', 
      req.user.id, 
      newUser._id, 
      { role: newUser.role, username: newUser.username },
      req.ip
    );

    const safeUser = {
      _id: newUser._id,
      username: newUser.username,
      role: newUser.role,
      isActive: newUser.isActive,
      createdAt: newUser.createdAt,
    };

    res.status(201).json({ message: "User created successfully", user: safeUser });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// @desc    Update User Role or Password
// @route   PUT /api/users/:id
exports.updateUser = async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: "User not found" });

    const { role, password, isActive } = req.body;
    const oldRole = user.role;

    // Update Fields
    if (role) user.role = role;
    if (password) user.password = password; // Will be re-hashed by Model
    if (typeof isActive === 'boolean') user.isActive = isActive;

    // Revoke existing JWTs whenever role, password, or active status changes
    if (role || password || typeof isActive === 'boolean') {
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