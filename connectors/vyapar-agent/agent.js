#!/usr/bin/env node
/**
 * Noor Marketing ERP — Lightweight Windows Vyapar Connector Agent
 *
 * Zero external dependencies (requires Node.js >= 18).
 * - Watches VYAPAR_OUTBOX_DIR (default: C:\ERP_Sync\Vyapar_Outbox) for .xml, .xlsx, .csv files
 * - Uploads files to POST /api/connectors/vyapar/sync with X-Connector-Key + SHA-256 Idempotency-Key
 * - Persists failed/offline uploads in a local JSON retry queue with exponential backoff
 * - Downloads ERP -> Vyapar Excel import templates into VYAPAR_INBOX_DIR (default: C:\ERP_Sync\Vyapar_Inbox)
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { FileStabilityTracker } = require('./lib/fileStability');
const { PersistentRetryQueue } = require('./lib/retryQueue');

const AGENT_VERSION = '1.0.0';
const SUPPORTED_EXTS = new Set(['.xml', '.xlsx', '.csv', '.json']);

function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

function detectFormat(fileName) {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.xml') return 'xml';
  if (ext === '.xlsx') return 'xlsx';
  if (ext === '.csv') return 'csv';
  if (ext === '.json') return 'json';
  return null;
}

class VyaparConnectorAgent {
  constructor(config = {}) {
    this.apiBaseUrl = String(config.apiBaseUrl || process.env.ERP_API_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
    this.connectorKey = String(config.connectorKey || process.env.VYAPAR_CONNECTOR_KEY || '').trim();
    this.outboxDir = config.outboxDir || process.env.VYAPAR_OUTBOX_DIR || 'C:\\ERP_Sync\\Vyapar_Outbox';
    this.inboxDir = config.inboxDir || process.env.VYAPAR_INBOX_DIR || 'C:\\ERP_Sync\\Vyapar_Inbox';
    this.processedDir = config.processedDir || process.env.VYAPAR_PROCESSED_DIR || path.join(this.outboxDir, 'Processed');
    this.stateDir = config.stateDir || process.env.VYAPAR_STATE_DIR || path.join(path.dirname(this.outboxDir), 'State');
    this.pollIntervalMs = Number(config.pollIntervalMs ?? process.env.POLL_INTERVAL_MS ?? 5000);
    this.inboxSyncIntervalMs = Number(config.inboxSyncIntervalMs ?? process.env.INBOX_SYNC_INTERVAL_MS ?? 300000);
    this.heartbeatIntervalMs = Number(config.heartbeatIntervalMs ?? process.env.HEARTBEAT_INTERVAL_MS ?? 60000);
    this.stabilityMs = Number(config.stabilityMs ?? process.env.FILE_STABILITY_MS ?? 2000);
    this.fetchImpl = config.fetchImpl || global.fetch;
    this.logger = config.logger || console;

    this.stability = new FileStabilityTracker(this.stabilityMs);
    this.retryQueue = new PersistentRetryQueue(path.join(this.stateDir, 'queue.json'), {
      baseDelayMs: Number(config.retryBaseDelayMs ?? 30000),
      maxAttempts: Number(config.maxRetryAttempts ?? 10),
    });
  }

  ensureDirectories() {
    fs.mkdirSync(this.outboxDir, { recursive: true });
    fs.mkdirSync(this.inboxDir, { recursive: true });
    fs.mkdirSync(this.processedDir, { recursive: true });
    fs.mkdirSync(this.stateDir, { recursive: true });
  }

  listOutboxFiles() {
    if (!fs.existsSync(this.outboxDir)) return [];
    const entries = fs.readdirSync(this.outboxDir, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && SUPPORTED_EXTS.has(path.extname(e.name).toLowerCase()))
      .map((e) => path.join(this.outboxDir, e.name));
  }

  async uploadFile(filePath) {
    const fileName = path.basename(filePath);
    const format = detectFormat(fileName);
    if (!format) return { skipped: true };

    const bytes = fs.readFileSync(filePath);
    const contentHash = crypto.createHash('sha256').update(bytes).digest('hex');

    const body = { fileName, format };
    if (format === 'xlsx') {
      body.fileContentBase64 = bytes.toString('base64');
    } else {
      body.rawText = bytes.toString('utf8');
    }

    const endpoint = `${this.apiBaseUrl}/api/connectors/vyapar/sync`;
    const res = await this.fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Connector-Key': this.connectorKey,
        'Idempotency-Key': contentHash,
      },
      body: JSON.stringify(body),
    });

    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false) {
      throw new Error(json.message || `HTTP ${res.status} from ERP sync endpoint`);
    }

    // Archive file to Processed/ with timestamp prefix
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const destPath = path.join(this.processedDir, `${stamp}_${fileName}`);
    fs.renameSync(filePath, destPath);
    this.stability.forget(filePath);
    this.retryQueue.markSucceeded(contentHash);

    this.logger.info(
      `[VyaparAgent] Synced ${fileName} -> batch=${json.data?.batchId || 'ok'} committed=${json.data?.committed ?? 0} skipped=${json.data?.duplicateSkipped ?? 0}`
    );
    return { ok: true, contentHash, response: json.data };
  }

  async scanOutboxOnce(now = Date.now()) {
    this.ensureDirectories();
    const files = this.listOutboxFiles();
    const results = [];

    for (const filePath of files) {
      if (!this.stability.isStable(filePath, now)) continue;
      const bytes = fs.readFileSync(filePath);
      const contentHash = crypto.createHash('sha256').update(bytes).digest('hex');

      try {
        const res = await this.uploadFile(filePath);
        results.push({ filePath, status: 'synced', data: res.response });
      } catch (err) {
        this.logger.error(`[VyaparAgent] Failed to upload ${path.basename(filePath)}: ${err.message}`);
        this.retryQueue.enqueue(
          {
            filePath,
            fileName: path.basename(filePath),
            contentHash,
            errorMessage: err.message,
          },
          now
        );
        results.push({ filePath, status: 'queued', error: err.message });
      }
    }

    // Process due retry items whose files still exist on disk
    const due = this.retryQueue.getDueItems(now);
    for (const item of due) {
      if (!fs.existsSync(item.filePath)) {
        this.retryQueue.markSucceeded(item.contentHash);
        continue;
      }
      try {
        const res = await this.uploadFile(item.filePath);
        results.push({ filePath: item.filePath, status: 'retried_ok', data: res.response });
      } catch (err) {
        this.retryQueue.enqueue(
          {
            filePath: item.filePath,
            fileName: item.fileName,
            contentHash: item.contentHash,
            errorMessage: err.message,
          },
          now
        );
        results.push({ filePath: item.filePath, status: 'retry_failed', error: err.message });
      }
    }

    return results;
  }

  async syncInboxTemplates(templates = ['products', 'pending-orders'], format = 'xlsx') {
    this.ensureDirectories();
    const downloaded = [];

    for (const tpl of templates) {
      const url = `${this.apiBaseUrl}/api/connectors/vyapar/inbox-template?template=${encodeURIComponent(tpl)}&format=${encodeURIComponent(format)}`;
      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers: { 'X-Connector-Key': this.connectorKey },
      });
      if (!res.ok) {
        throw new Error(`Inbox template '${tpl}' failed with HTTP ${res.status}`);
      }
      const arrBuf = await res.arrayBuffer();
      const targetPath = path.join(this.inboxDir, `ERP_${tpl}.${format}`);
      const tmpPath = `${targetPath}.tmp`;
      fs.writeFileSync(tmpPath, Buffer.from(arrBuf));
      fs.renameSync(tmpPath, targetPath);
      downloaded.push(targetPath);
    }

    this.logger.info(`[VyaparAgent] Updated Vyapar_Inbox templates: ${downloaded.map((p) => path.basename(p)).join(', ')}`);
    return downloaded;
  }

  async sendHeartbeat() {
    const outboxCount = this.listOutboxFiles().length;
    const res = await this.fetchImpl(`${this.apiBaseUrl}/api/connectors/vyapar/heartbeat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Connector-Key': this.connectorKey,
      },
      body: JSON.stringify({
        hostname: os.hostname(),
        version: AGENT_VERSION,
        outboxCount,
        queueSize: this.retryQueue.size(),
      }),
    });
    return res.ok;
  }

  startDaemon() {
    if (!this.connectorKey) {
      throw new Error('VYAPAR_CONNECTOR_KEY is required. Generate one in ERP -> /vyapar-sync -> Agent Keys.');
    }
    this.ensureDirectories();
    this.logger.info(`[VyaparAgent v${AGENT_VERSION}] Watching ${this.outboxDir} -> ${this.apiBaseUrl}`);

    const runPoll = () => {
      this.scanOutboxOnce().catch((err) => this.logger.error(`[VyaparAgent] Poll error: ${err.message}`));
    };
    const runInbox = () => {
      this.syncInboxTemplates().catch((err) => this.logger.error(`[VyaparAgent] Inbox sync error: ${err.message}`));
    };
    const runHeartbeat = () => {
      this.sendHeartbeat().catch((err) => this.logger.error(`[VyaparAgent] Heartbeat error: ${err.message}`));
    };

    runHeartbeat();
    runPoll();
    runInbox();

    const pollTimer = setInterval(runPoll, this.pollIntervalMs);
    const inboxTimer = setInterval(runInbox, this.inboxSyncIntervalMs);
    const hbTimer = setInterval(runHeartbeat, this.heartbeatIntervalMs);

    const stop = () => {
      clearInterval(pollTimer);
      clearInterval(inboxTimer);
      clearInterval(hbTimer);
      this.logger.info('[VyaparAgent] Stopped cleanly.');
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    return stop;
  }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '.env'));
  const args = new Set(process.argv.slice(2));
  const agent = new VyaparConnectorAgent({
    stabilityMs: args.has('--once') ? 0 : undefined,
  });

  if (args.has('--once')) {
    (async () => {
      await agent.scanOutboxOnce();
      if (args.has('--sync-inbox')) {
        await agent.syncInboxTemplates();
      }
      await agent.sendHeartbeat().catch(() => {});
    })().catch((err) => {
      console.error(`[VyaparAgent] Fatal: ${err.message}`);
      process.exit(1);
    });
  } else {
    agent.startDaemon();
  }
}

module.exports = { VyaparConnectorAgent, loadDotEnv };
