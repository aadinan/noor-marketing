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
 * Runs workFn(null, { registerCompensation }) on standalone MongoDB, executing
 * registered compensating rollbacks in LIFO order if any step fails.
 */
async function runWithCompensatingRollback(workFn) {
  const compensations = [];
  const helpers = {
    registerCompensation(fn) {
      if (typeof fn === 'function') {
        compensations.push(fn);
      }
    },
  };

  try {
    return await workFn(null, helpers);
  } catch (workErr) {
    for (let i = compensations.length - 1; i >= 0; i -= 1) {
      try {
        await compensations[i]();
      } catch (compErr) {
        console.error('Compensating rollback step failed:', compErr.message);
      }
    }
    throw workErr;
  }
}

/**
 * Executes `workFn(session, helpers)` inside a MongoDB ACID transaction when supported.
 *
 * Production safety (F-09):
 * - In NODE_ENV === 'production', standalone MongoDB (no replica set) fails fast
 *   with HTTP 503 unless ALLOW_STANDALONE_MONGO_IN_PROD === 'true' is explicitly set.
 * - In non-production (or explicit opt-in), falls back to compensating rollback mode.
 */
async function runInTransaction(workFn) {
  let session = null;
  const noopHelpers = { registerCompensation: () => {} };

  try {
    session = await mongoose.startSession();
    let result;
    await session.withTransaction(async () => {
      result = await workFn(session, noopHelpers);
    });
    return result;
  } catch (err) {
    if (isStandaloneTransactionUnsupported(err)) {
      const isProd = process.env.NODE_ENV === 'production';
      const allowStandaloneInProd = process.env.ALLOW_STANDALONE_MONGO_IN_PROD === 'true';

      if (isProd && !allowStandaloneInProd) {
        const prodErr = new Error(
          'Multi-document ACID transactions require a MongoDB replica set in production. ' +
          'Configure a replica set or set ALLOW_STANDALONE_MONGO_IN_PROD=true to opt into compensating rollback.'
        );
        prodErr.statusCode = 503;
        throw prodErr;
      }

      return await runWithCompensatingRollback(workFn);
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
  runWithCompensatingRollback,
  withSession,
  isStandaloneTransactionUnsupported,
};
