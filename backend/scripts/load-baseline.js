#!/usr/bin/env node
/**
 * Baseline HTTP Load & Latency Benchmark Harness (M4 / F-35).
 *
 * Spins up the Express app on an ephemeral loopback port (or targets TARGET_URL)
 * and measures throughput (req/s), p50/p95/p99 latency, and error rate under
 * configurable concurrency.
 *
 * Usage:
 *   node backend/scripts/load-baseline.js
 *   CONCURRENCY=20 REQUESTS=200 node backend/scripts/load-baseline.js
 */

const http = require('node:http');
const { performance } = require('node:perf_hooks');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'benchmark-ephemeral-secret';
process.env.API_RATE_LIMIT_MAX = process.env.API_RATE_LIMIT_MAX || '100000';

const app = require('../server');

const CONCURRENCY = Math.max(1, Number(process.env.CONCURRENCY) || 20);
const TOTAL_REQUESTS = Math.max(10, Number(process.env.REQUESTS) || 200);
const PATH = process.env.BENCH_PATH || '/api/health';

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

async function runBenchmark() {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}${PATH}`;

  const latencies = [];
  let completed = 0;
  let errors = 0;
  let status2xx = 0;
  let status5xx = 0;

  const startedAt = performance.now();

  async function worker() {
    while (true) {
      const current = completed++;
      if (current >= TOTAL_REQUESTS) break;
      const t0 = performance.now();
      try {
        const res = await fetch(url);
        await res.text();
        const elapsed = performance.now() - t0;
        latencies.push(elapsed);
        if (res.status >= 200 && res.status < 300) status2xx++;
        else if (res.status >= 500) status5xx++;
      } catch {
        errors++;
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  const totalMs = performance.now() - startedAt;

  await new Promise((resolve) => server.close(resolve));

  latencies.sort((a, b) => a - b);
  const rps = (TOTAL_REQUESTS / (totalMs / 1000)).toFixed(1);
  const report = {
    endpoint: PATH,
    concurrency: CONCURRENCY,
    totalRequests: TOTAL_REQUESTS,
    durationMs: Number(totalMs.toFixed(1)),
    requestsPerSec: Number(rps),
    status2xx,
    status5xx,
    networkErrors: errors,
    latencyMs: {
      min: Number((latencies[0] || 0).toFixed(2)),
      p50: Number(percentile(latencies, 50).toFixed(2)),
      p95: Number(percentile(latencies, 95).toFixed(2)),
      p99: Number(percentile(latencies, 99).toFixed(2)),
      max: Number((latencies[latencies.length - 1] || 0).toFixed(2)),
    },
  };

  console.log(JSON.stringify(report, null, 2));
}

runBenchmark().catch((err) => {
  console.error('Benchmark failed:', err);
  process.exit(1);
});
