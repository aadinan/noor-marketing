const crypto = require('crypto');
const logger = require('../utils/logger');

const MAX_LATENCY_SAMPLES = 500;
const metrics = {
  startedAt: new Date().toISOString(),
  totalRequests: 0,
  byStatusClass: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 },
  latencySamplesMs: [],
};

function percentile(samples, p) {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(2));
}

function getMetricsSnapshot() {
  const mem = process.memoryUsage();
  return {
    startedAt: metrics.startedAt,
    uptimeSeconds: Math.floor(process.uptime()),
    totalRequests: metrics.totalRequests,
    byStatusClass: { ...metrics.byStatusClass },
    latencyMs: {
      sampleCount: metrics.latencySamplesMs.length,
      p50: percentile(metrics.latencySamplesMs, 50),
      p95: percentile(metrics.latencySamplesMs, 95),
      p99: percentile(metrics.latencySamplesMs, 99),
    },
    memoryMb: {
      rss: Number((mem.rss / (1024 * 1024)).toFixed(1)),
      heapUsed: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
      heapTotal: Number((mem.heapTotal / (1024 * 1024)).toFixed(1)),
    },
  };
}

function requestLogger(req, res, next) {
  const incomingId = req.headers['x-request-id'];
  const requestId =
    typeof incomingId === 'string' && incomingId.trim().length > 0
      ? incomingId.trim().slice(0, 128)
      : crypto.randomUUID();

  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  const startedAt = process.hrtime.bigint();

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    metrics.totalRequests += 1;

    const status = res.statusCode || 200;
    if (status >= 500) metrics.byStatusClass['5xx'] += 1;
    else if (status >= 400) metrics.byStatusClass['4xx'] += 1;
    else if (status >= 300) metrics.byStatusClass['3xx'] += 1;
    else metrics.byStatusClass['2xx'] += 1;

    metrics.latencySamplesMs.push(durationMs);
    if (metrics.latencySamplesMs.length > MAX_LATENCY_SAMPLES) {
      metrics.latencySamplesMs.shift();
    }

    const shouldEmit =
      process.env.LOG_HTTP === 'true' ||
      (process.env.NODE_ENV !== 'test' && !process.env.NODE_TEST_CONTEXT);

    if (shouldEmit && req.path !== '/api/health') {
      logger.info('http_request', {
        requestId,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: status,
        durationMs: Number(durationMs.toFixed(2)),
        userRole: req.user?.role || null,
        ip: req.ip,
      });
    }
  });

  next();
}

module.exports = {
  requestLogger,
  getMetricsSnapshot,
};
