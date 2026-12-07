const path = require('path');
const fs = require('fs');
const express = require('express');
const dotenv = require('dotenv');
const cors = require('cors');
const helmet = require('helmet');
const mongoose = require('mongoose');
const connectDB = require('./config/db');
const runCreditEngine = require('./utils/creditEngine');

// Load env vars (root .env and fallback to backend/.env)
dotenv.config();
dotenv.config({ path: path.join(__dirname, '.env') });

const app = express();

// Security Headers (frameguard/CSP relaxed for SPA & iframe preview compatibility)
app.use(helmet({
  contentSecurityPolicy: false,
  frameguard: false,
}));

// Middleware
const allowedOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean)
  : null;
app.use(cors(allowedOrigins ? { origin: allowedOrigins, credentials: true } : {}));
app.use(express.json({
  verify: (req, _res, buf) => {
    req.rawBody = buf;
  },
}));
app.use(require('./middleware/sanitize'));

// Graceful offline fallback for non-auth, non-integration API routes in non-production preview
app.use('/api', (req, res, next) => {
  const isExempt = req.path.startsWith('/auth') || req.path.startsWith('/integration');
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

if (require.main === module) {
  connectDB();
  runCreditEngine();
  app.listen(PORT, '0.0.0.0', () => console.log(`🚀 Server running on http://0.0.0.0:${PORT}`));
}

module.exports = app;