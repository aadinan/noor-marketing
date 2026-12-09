const os = require('os');
const mongoose = require('mongoose');
const SystemLease = require('../models/SystemLease');

const MAX_MEMORY_KEYS = 2000;
const memoryFallback = new Map();
const INSTANCE_OWNER = `${os.hostname()}:${process.pid}`;

function pruneMemoryFallback(nowMs = Date.now()) {
  for (const [k, exp] of memoryFallback.entries()) {
    if (exp <= nowMs) memoryFallback.delete(k);
  }
  while (memoryFallback.size >= MAX_MEMORY_KEYS) {
    const oldest = memoryFallback.keys().next().value;
    memoryFallback.delete(oldest);
  }
}

/**
 * Atomically claims an idempotency key across replicas using MongoDB TTL collection,
 * falling back to a bounded in-memory TTL Map when the DB is disconnected.
 *
 * @returns {Promise<boolean>} true if this key was ALREADY processed (duplicate), false if newly claimed.
 */
async function claimIdempotencyKey(key, ttlSeconds = 86400) {
  if (!key) return false;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);

  if (mongoose.connection.readyState === 1) {
    try {
      await SystemLease.create({
        key,
        kind: 'idempotency',
        owner: INSTANCE_OWNER,
        expiresAt,
      });
      return false; // Newly claimed
    } catch (err) {
      if (err && err.code === 11000) {
        // Check if existing record is already expired (TTL monitor runs every ~60s)
        const renewed = await SystemLease.findOneAndUpdate(
          { key, expiresAt: { $lte: now } },
          { $set: { owner: INSTANCE_OWNER, expiresAt } },
          { new: true }
        );
        return !renewed; // true = duplicate, false = expired key reclaimed
      }
      throw err;
    }
  }

  // Offline / unit-test fallback
  const nowMs = now.getTime();
  pruneMemoryFallback(nowMs);
  const existingExp = memoryFallback.get(key);
  if (existingExp && existingExp > nowMs) {
    return true;
  }
  memoryFallback.set(key, expiresAt.getTime());
  return false;
}

/**
 * Acquires a named distributed lock for scheduled jobs (e.g., weekly credit engine).
 *
 * @returns {Promise<boolean>} true if this replica acquired the lock, false if another replica holds it.
 */
async function acquireDistributedLock(lockName, ttlSeconds = 3600) {
  const key = `lock:${lockName}`;
  const isDuplicate = await claimIdempotencyKey(key, ttlSeconds);
  return !isDuplicate;
}

function clearMemoryFallback() {
  memoryFallback.clear();
}

module.exports = {
  claimIdempotencyKey,
  acquireDistributedLock,
  clearMemoryFallback,
};
