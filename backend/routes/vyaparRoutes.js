const express = require('express');
const rateLimit = require('express-rate-limit');
const { protect, authorize } = require('../middleware/authMiddleware');
const { authenticateVyaparConnector } = require('../middleware/vyaparAuthMiddleware');
const sanitizeMiddleware = require('../middleware/sanitize');
const {
  syncVyaparData,
  recordHeartbeat,
  downloadInboxTemplate,
  listSyncLogs,
  replayLog,
  resolveConflict,
  listMappings,
  upsertMapping,
  deleteMapping,
  getMappingSuggestions,
  listConnectorKeys,
  createConnectorKey,
  revokeConnectorKey,
} = require('../controllers/vyaparController');

const router = express.Router();

const vyaparSyncRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.VYAPAR_SYNC_RATE_LIMIT_MAX) || 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many Vyapar sync requests. Please retry shortly.' },
});

// Scoped larger JSON payload limit (15 MB) only for Vyapar file upload sync
const largePayloadJson = express.json({ limit: '15mb' });

// --- Dual Auth Endpoints (Windows Agent X-Connector-Key OR Admin/Boss/Manager JWT) ---
router.post('/sync', vyaparSyncRateLimiter, largePayloadJson, sanitizeMiddleware, authenticateVyaparConnector, syncVyaparData);
router.post('/heartbeat', vyaparSyncRateLimiter, authenticateVyaparConnector, recordHeartbeat);
router.get('/inbox-template', vyaparSyncRateLimiter, authenticateVyaparConnector, downloadInboxTemplate);

// --- Admin / Boss / Manager Console Endpoints (JWT RBAC) ---
router.get('/logs', protect, authorize('Admin', 'Boss', 'Manager'), listSyncLogs);
router.post('/logs/:id/replay', protect, authorize('Admin', 'Boss', 'Manager'), replayLog);
router.post('/logs/:id/resolve-conflict', protect, authorize('Admin', 'Boss', 'Manager'), resolveConflict);

router.get('/mappings/suggestions', protect, authorize('Admin', 'Boss', 'Manager'), getMappingSuggestions);
router.get('/mappings', protect, authorize('Admin', 'Boss', 'Manager'), listMappings);
router.post('/mappings', protect, authorize('Admin', 'Boss', 'Manager'), upsertMapping);
router.delete('/mappings/:id', protect, authorize('Admin', 'Boss', 'Manager'), deleteMapping);

// --- Connector API Key Management (Admin / Boss Only) ---
router.get('/keys', protect, authorize('Admin', 'Boss'), listConnectorKeys);
router.post('/keys', protect, authorize('Admin', 'Boss'), createConnectorKey);
router.delete('/keys/:id', protect, authorize('Admin', 'Boss'), revokeConnectorKey);

module.exports = router;
