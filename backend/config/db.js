const mongoose = require('mongoose');

mongoose.set('bufferCommands', false);

const connectDB = async () => {
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  const isProd = process.env.NODE_ENV === 'production';

  if (!uri) {
    if (isProd) {
      throw new Error('MONGO_URI (or MONGODB_URI) is required when NODE_ENV=production');
    }
    console.warn('[AI Studio] MONGO_URI not set — MongoDB not connected, running in offline fallback mode');
    return null;
  }
  try {
    const conn = await mongoose.connect(uri, {
      serverSelectionTimeoutMS: isProd ? 10000 : 2000,
    });
    console.log(`🛡️ MongoDB Protected Connection: ${conn.connection.host}`);
    return conn;
  } catch (error) {
    if (isProd) {
      throw new Error(`MongoDB connection failed in production: ${error.message}`);
    }
    console.warn(`[AI Studio] MongoDB not connected — running in offline fallback mode (${error.message})`);
    return null;
  }
};

module.exports = connectDB;