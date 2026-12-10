const fs = require('fs');
const path = require('path');

/**
 * Persistent local JSON retry queue with exponential backoff and dead-letter quarantine.
 * Designed for intermittent shop-floor internet connections on Windows billing PCs.
 */
class PersistentRetryQueue {
  constructor(stateFilePath, options = {}) {
    this.stateFilePath = stateFilePath;
    this.baseDelayMs = Number(options.baseDelayMs) || 30_000;
    this.maxDelayMs = Number(options.maxDelayMs) || 30 * 60_000;
    this.maxAttempts = Number(options.maxAttempts) || 10;
    this.state = { pending: [], deadLetter: [] };
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.stateFilePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.stateFilePath, 'utf8'));
        this.state = {
          pending: Array.isArray(parsed.pending) ? parsed.pending : [],
          deadLetter: Array.isArray(parsed.deadLetter) ? parsed.deadLetter : [],
        };
      }
    } catch {
      this.state = { pending: [], deadLetter: [] };
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.stateFilePath), { recursive: true });
    const tmpPath = `${this.stateFilePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.stateFilePath);
  }

  enqueue({ filePath, fileName, contentHash, errorMessage = '' }, now = Date.now()) {
    const existing = this.state.pending.find((item) => item.contentHash === contentHash);
    if (existing) {
      existing.attempts += 1;
      existing.lastError = errorMessage;
      existing.updatedAt = new Date(now).toISOString();
      if (existing.attempts >= this.maxAttempts) {
        this.state.pending = this.state.pending.filter((i) => i.contentHash !== contentHash);
        this.state.deadLetter.push({
          ...existing,
          deadLetteredAt: new Date(now).toISOString(),
        });
      } else {
        const delay = Math.min(this.maxDelayMs, this.baseDelayMs * Math.pow(2, existing.attempts - 1));
        existing.nextRetryAt = now + delay;
      }
      this.save();
      return existing;
    }

    const entry = {
      filePath,
      fileName,
      contentHash,
      attempts: 1,
      lastError: errorMessage,
      nextRetryAt: now + this.baseDelayMs,
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
    };
    this.state.pending.push(entry);
    this.save();
    return entry;
  }

  getDueItems(now = Date.now()) {
    return this.state.pending.filter((item) => item.nextRetryAt <= now);
  }

  markSucceeded(contentHash) {
    const before = this.state.pending.length;
    this.state.pending = this.state.pending.filter((item) => item.contentHash !== contentHash);
    if (this.state.pending.length !== before) {
      this.save();
    }
  }

  size() {
    return this.state.pending.length;
  }

  deadLetterCount() {
    return this.state.deadLetter.length;
  }
}

module.exports = { PersistentRetryQueue };
