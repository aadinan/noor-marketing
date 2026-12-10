const fs = require('fs');

/**
 * Ensures files being written by Vyapar (XML/Excel exports) are completely flushed
 * to disk before the connector agent reads and uploads them.
 */
class FileStabilityTracker {
  constructor(stabilityMs = 2000) {
    this.stabilityMs = Math.max(0, Number(stabilityMs) || 0);
    this.observations = new Map();
  }

  isStable(filePath, now = Date.now()) {
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      this.observations.delete(filePath);
      return false;
    }
    if (!stat.isFile() || stat.size === 0) return false;
    if (this.stabilityMs === 0) return true;

    const prev = this.observations.get(filePath);
    if (!prev || prev.size !== stat.size || prev.mtimeMs !== stat.mtimeMs) {
      this.observations.set(filePath, {
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        firstStableAt: now,
      });
      return false;
    }

    return now - prev.firstStableAt >= this.stabilityMs;
  }

  forget(filePath) {
    this.observations.delete(filePath);
  }
}

module.exports = { FileStabilityTracker };
