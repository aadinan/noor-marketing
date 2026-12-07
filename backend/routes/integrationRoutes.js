const crypto = require('crypto');
const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/authMiddleware');

// Bounded in-memory idempotency cache (prevents duplicate webhook/sync replay processing)
const processedKeys = new Map();
const MAX_IDEMPOTENCY_KEYS = 2000;

function recordIdempotencyKey(key) {
  if (!key) return false;
  if (processedKeys.has(key)) return true;
  if (processedKeys.size >= MAX_IDEMPOTENCY_KEYS) {
    const oldest = processedKeys.keys().next().value;
    processedKeys.delete(oldest);
  }
  processedKeys.set(key, Date.now());
  return false;
}

function verifyWhatsAppSignature(req, res, next) {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret) {
    return res.status(503).json({
      success: false,
      message: 'WhatsApp webhook secret is not configured',
    });
  }

  const signatureHeader = req.headers['x-hub-signature-256'];
  if (typeof signatureHeader !== 'string' || !signatureHeader.startsWith('sha256=')) {
    return res.status(401).json({
      success: false,
      message: 'Missing or malformed webhook signature',
    });
  }

  const rawPayload = Buffer.isBuffer(req.rawBody)
    ? req.rawBody
    : Buffer.from(JSON.stringify(req.body || {}), 'utf8');

  const expectedSignature = 'sha256=' + crypto
    .createHmac('sha256', secret)
    .update(rawPayload)
    .digest('hex');

  const providedBuf = Buffer.from(signatureHeader, 'utf8');
  const expectedBuf = Buffer.from(expectedSignature, 'utf8');

  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return res.status(401).json({
      success: false,
      message: 'Invalid webhook signature',
    });
  }

  return next();
}

const syncTallyERP9 = async (req, res) => {
  const idempotencyKey = req.headers['idempotency-key'] || req.body?.batchId;
  if (idempotencyKey && recordIdempotencyKey(`tally:${idempotencyKey}`)) {
    return res.status(200).json({
      success: true,
      duplicate: true,
      message: 'Tally ERP 9 sync batch already acknowledged.',
    });
  }
  return res.status(202).json({
    success: true,
    duplicate: false,
    message: 'Tally ERP 9 Sync Initiated.',
  });
};

const syncWhatsAppWebhook = async (req, res) => {
  const messageId =
    req.headers['idempotency-key'] ||
    req.body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0]?.id ||
    req.body?.messageId;

  if (messageId && recordIdempotencyKey(`wa:${messageId}`)) {
    return res.status(200).json({
      success: true,
      duplicate: true,
      message: 'Webhook event already processed.',
    });
  }

  return res.status(200).json({
    success: true,
    duplicate: false,
    message: 'Webhook verified and acknowledged.',
  });
};

// Routes
router.post('/tally-sync', protect, authorize('Admin', 'Boss'), syncTallyERP9);
router.post('/whatsapp-webhook', verifyWhatsAppSignature, syncWhatsAppWebhook);

module.exports = router;
