const mongoose = require('mongoose');

/**
 * Checks whether an error indicates that the connected MongoDB topology
 * does not support multi-document transactions (e.g., standalone dev instance).
 */
function isStandaloneTransactionUnsupported(err) {
  if (!err) return false;
  const msg = String(err.message || '');
  return (
    err.code === 20 ||
    err.codeName === 'IllegalOperation' ||
    msg.includes('Transaction numbers are only allowed on a replica set member or mongos') ||
    msg.includes('replica set')
  );
}

/**
 * Executes `workFn(session)` inside a MongoDB ACID transaction when supported.
 * Falls back cleanly to `workFn(null)` on standalone dev MongoDB instances
 * while preserving error propagation for all domain/validation failures.
 */
async function runInTransaction(workFn) {
  let session = null;
  try {
    session = await mongoose.startSession();
    let result;
    await session.withTransaction(async () => {
      result = await workFn(session);
    });
    return result;
  } catch (err) {
    if (isStandaloneTransactionUnsupported(err)) {
      return await workFn(null);
    }
    throw err;
  } finally {
    if (session) {
      await session.endSession();
    }
  }
}

/**
 * Helper to attach `{ session }` to Mongoose query/create options only when a session is active.
 */
function withSession(session, extraOptions = {}) {
  return session ? { ...extraOptions, session } : { ...extraOptions };
}

module.exports = {
  runInTransaction,
  withSession,
  isStandaloneTransactionUnsupported,
};
