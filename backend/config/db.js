const mongoose = require('mongoose');

mongoose.set('bufferCommands', false);

const connectDB = async () => {
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!uri) {
    console.warn('[AI Studio] MONGO_URI not set — MongoDB not connected, running in offline fallback mode');
    return;
  }
  try {
    const conn = await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 2000,
    });
    console.log(`🛡️ MongoDB Protected Connection: ${conn.connection.host}`);
  } catch (error) {
    console.warn(`[AI Studio] MongoDB not connected — running in offline fallback mode (${error.message})`);
  }
};

module.exports = connectDB;