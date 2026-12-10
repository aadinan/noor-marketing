const path = require('path');
const fs = require('fs');
const express = require('express');
const dotenv = require('dotenv');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const mongoose = require('mongoose');
const connectDB = require('./config/db');
const runCreditEngine = require('./utils/creditEngine');

// Load env vars (root .env and fallback to backend/.env)
dotenv.config();
dotenv.config({ path: path.join(__dirname, '.env') });

const app = express();

// Trust first reverse-proxy hop (Render / Railway / Nginx / ALB) so req.ip and rate limits reflect real clients
app.set('trust proxy', 1);

// Environment-aware Security Headers: strict CSP + frameguard in production, relaxed in dev/preview
const prodHelmet = helmet({
  frameguard: { action: 'sameorigin' },
});
const devHelmet = helmet({
  contentSecurityPolicy: false,
  frameguard: false,
});
app.use((req, res, next) => {
  if (process.env.NODE_ENV === 'production') {
    return prodHelmet(req, res, next);
  }
  return devHelmet(req, res, next);
});

// Environment-aware CORS: mandatory explicit CORS_ORIGIN in production (deny cross-origin if unset)
app.use((req, res, next) => {
  const allowedOrigins = process.env.CORS_ORIGIN
    ? process.env.CORS_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean)
    : [];

  if (allowedOrigins.length > 0) {
    return cors({ origin: allowedOrigins, credentials: true })(req, res, next);
  }
  if (process.env.NODE_ENV === 'production') {
    return cors({ origin: false })(req, res, next);
  }
  return cors()(req, res, next);
});

const { requestLogger, getMetricsSnapshot } = require('./middleware/requestLogger');
const { protect, authorize } = require('./middleware/authMiddleware');

app.use(requestLogger);
// Global JSON parser (exempts /api/connectors/vyapar/sync which uses its own 15mb limit)
const defaultJsonParser = express.json({
  verify: (req, _res, buf) => {
    req.rawBody = buf;
  },
});
app.use((req, res, next) => {
  if (req.path === '/api/connectors/vyapar/sync') {
    return next();
  }
  return defaultJsonParser(req, res, next);
});
app.use(require('./middleware/sanitize'));

// Public Liveness & MongoDB Readiness Health Endpoint (exempt from RBAC & rate limiting)
app.get('/api/health', (_req, res) => {
  const readyState = mongoose.connection.readyState;
  const connected = readyState === 1;
  return res.status(connected ? 200 : 503).json({
    status: connected ? 'ok' : 'degraded',
    liveness: 'ok',
    db: {
      connected,
      readyState,
    },
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

// Operational Metrics Endpoint (Admin / Boss only)
app.get('/api/metrics', protect, authorize('Admin', 'Boss'), (_req, res) => {
  const readyState = mongoose.connection.readyState;
  res.json({
    success: true,
    db: { connected: readyState === 1, readyState },
    metrics: getMetricsSnapshot(),
    timestamp: new Date().toISOString(),
  });
});

// Global API Rate Limiter (protects against abuse/DoS while allowing normal ERP traffic)
const globalApiRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.API_RATE_LIMIT_MAX) || 300,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.path === '/health',
  message: { success: false, message: 'Too many API requests. Please try again shortly.' },
});
app.use('/api', globalApiRateLimiter);

// Graceful offline fallback for non-auth, non-integration API routes in non-production preview
app.use('/api', (req, res, next) => {
  const isExempt =
    req.path.startsWith('/auth') ||
    req.path.startsWith('/integration') ||
    req.path.startsWith('/connectors') ||
    req.path === '/health' ||
    req.path === '/metrics';
  if (mongoose.connection.readyState !== 1 && !isExempt) {
    if (process.env.NODE_ENV === 'production') {
      return res.status(503).json({
        success: false,
        message: 'Service temporarily unavailable (database offline)',
      });
    }
    if (req.method === 'GET') {
      const cleanPath = req.path.replace(/\/+$/, '');
      return res.json(cleanPath.endsWith('s') ? [] : {});
    }
    // Let RBAC middleware run on mutating routes before returning offline 503
  }
  next();
});

// Import Routes
const authRoutes = require('./routes/authRoutes');
const productRoutes = require('./routes/productRoutes');
const retailerRoutes = require('./routes/retailerRoutes');
const orderRoutes = require('./routes/orderRoutes');
const collectionRoutes = require('./routes/collectionRoutes');
const managerRoutes = require('./routes/managerRoutes');
const dashboardRoutes = require('./routes/dashboardRoutes');
const quotationRoutes = require('./routes/quotationRoutes');
const paymentRoutes = require('./routes/paymentRoutes');
const creditRoutes = require('./routes/creditRoutes');
const supplierRoutes = require('./routes/supplierRoutes');
const inventoryRoutes = require('./routes/inventoryRoutes');
const userRoutes = require('./routes/userRoutes');
const purchaseOrderRoutes = require('./routes/purchaseOrderRoutes');
const analyticsRoutes = require('./routes/analyticsRoutes');
const integrationRoutes = require('./routes/integrationRoutes');
const estimateRoutes = require('./routes/estimateRoutes');
const projectOrderRoutes = require('./routes/projectOrderRoutes');
const deliveryRoutes = require('./routes/deliveryRoutes');
const incentiveRoutes = require('./routes/incentiveRoutes');
const notificationRoutes = require('./routes/notificationRoutes');
const beatRoutes = require('./routes/beatRoutes');
const vyaparRoutes = require('./routes/vyaparRoutes');
const rateSheetRoutes = require('./routes/rateSheetRoutes');
const tradeSchemeRoutes = require('./routes/tradeSchemeRoutes');
const warehouseRoutes = require('./routes/warehouseRoutes');
const batchRoutes = require('./routes/batchRoutes');
const transferRoutes = require('./routes/transferRoutes');
const returnRoutes = require('./routes/returnRoutes');
const gstRoutes = require('./routes/gstRoutes');
const portalRoutes = require('./routes/portalRoutes');
const claimRoutes = require('./routes/claimRoutes');
const loyaltyRoutes = require('./routes/loyaltyRoutes');

// Import Error Handler
const { errorHandler } = require('./middleware/errorHandler');

// Mount Routes
app.use('/api/auth', authRoutes);
app.use('/api/products', productRoutes);
app.use('/api/retailers', retailerRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/collections', collectionRoutes);
app.use('/api/manager', managerRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/quotations', quotationRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/credit', creditRoutes);
app.use('/api/suppliers', supplierRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/users', userRoutes);
app.use('/api/purchase-orders', purchaseOrderRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/integration', integrationRoutes);
app.use('/api/estimates', estimateRoutes);
app.use('/api/project-orders', projectOrderRoutes);
app.use('/api/deliveries', deliveryRoutes);
app.use('/api/incentives', incentiveRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/beats', beatRoutes);
app.use('/api/connectors/vyapar', vyaparRoutes);
app.use('/api/rate-sheets', rateSheetRoutes);
app.use('/api/schemes', tradeSchemeRoutes);
app.use('/api/warehouses', warehouseRoutes);
app.use('/api/batches', batchRoutes);
app.use('/api/transfers', transferRoutes);
app.use('/api/returns', returnRoutes);
app.use('/api/gst', gstRoutes);
app.use('/api/portal', portalRoutes);
app.use('/api/claims', claimRoutes);
app.use('/api/loyalty', loyaltyRoutes);

// Serve built frontend static assets & SPA fallback (Express 5 compatible)
const frontendDistPath = path.join(__dirname, '../frontend/dist');
if (fs.existsSync(frontendDistPath)) {
  app.use(express.static(frontendDistPath));
  app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api')) {
      return res.sendFile(path.join(frontendDistPath, 'index.html'));
    }
    next();
  });
}

// Mount Error Handler (Must be after routes)
app.use(errorHandler);

const PORT = process.env.PORT || 3000;

function validateProductionEnv() {
  if (process.env.NODE_ENV !== 'production') return;
  const missing = [];
  if (!process.env.MONGO_URI && !process.env.MONGODB_URI) missing.push('MONGO_URI');
  if (!process.env.JWT_SECRET) missing.push('JWT_SECRET');
  if (!process.env.CORS_ORIGIN) missing.push('CORS_ORIGIN');
  if (!process.env.COMPANY_GSTIN) missing.push('COMPANY_GSTIN');
  if (missing.length > 0) {
    throw new Error(`Missing required production environment variables: ${missing.join(', ')}`);
  }
}

async function startServer() {
  validateProductionEnv();
  await connectDB();
  const creditCronTask = runCreditEngine();
  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 Server running on http://0.0.0.0:${PORT}`);
  });

  let shuttingDown = false;
  const gracefulShutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}. Starting graceful shutdown...`);

    const forceTimer = setTimeout(() => {
      console.error('Graceful shutdown timed out; forcing exit.');
      process.exit(1);
    }, 10000);
    forceTimer.unref();

    try {
      if (creditCronTask && typeof creditCronTask.stop === 'function') {
        creditCronTask.stop();
      }
      await new Promise((resolve) => httpServer.close(resolve));
      if (mongoose.connection.readyState !== 0) {
        await mongoose.connection.close(false);
      }
      clearTimeout(forceTimer);
      process.exit(0);
    } catch (err) {
      console.error('Error during graceful shutdown:', err.message);
      process.exit(1);
    }
  };

  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.once('SIGINT', () => gracefulShutdown('SIGINT'));

  return httpServer;
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error(`Fatal startup error: ${err.message}`);
    process.exit(1);
  });
}

app.validateProductionEnv = validateProductionEnv;
module.exports = app;