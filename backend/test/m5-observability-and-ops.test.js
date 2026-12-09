const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-unit-suite';

const app = require('../server');
const { getJwtSecret } = require('../utils/jwtSecret');
const { formatEntry } = require('../utils/logger');

let server;
let baseUrl;

function signRole(role) {
  return jwt.sign({ id: '507f1f77bcf86cd799439011', role, username: `m5_${role.toLowerCase()}` }, getJwtSecret(), {
    expiresIn: '1h',
  });
}

before(async () => {
  await new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

describe('M5: Structured Logging, X-Request-Id & /api/metrics (F-29)', () => {
  it('redacts sensitive fields in structured JSON log entries', () => {
    const raw = formatEntry('info', 'login_attempt', {
      requestId: 'req-123',
      password: 'super-secret-password',
      authorization: 'Bearer abc.def.ghi',
      nested: { jwt: 'secret-token', username: 'admin' },
    });
    const parsed = JSON.parse(raw);
    assert.equal(parsed.service, 'noor-marketing-erp');
    assert.equal(parsed.requestId, 'req-123');
    assert.equal(parsed.password, '[REDACTED]');
    assert.equal(parsed.authorization, '[REDACTED]');
    assert.equal(parsed.nested.jwt, '[REDACTED]');
    assert.equal(parsed.nested.username, 'admin');
  });

  it('propagates incoming X-Request-Id header and generates UUID when absent', async () => {
    const customRes = await fetch(`${baseUrl}/api/health`, {
      headers: { 'X-Request-Id': 'trace-m5-001' },
    });
    assert.equal(customRes.headers.get('x-request-id'), 'trace-m5-001');

    const autoRes = await fetch(`${baseUrl}/api/health`);
    const generated = autoRes.headers.get('x-request-id');
    assert.ok(generated && generated.length >= 16, 'Must generate correlation X-Request-Id');
  });

  it('enforces Admin/Boss RBAC on GET /api/metrics and returns telemetry snapshot', async () => {
    const unauth = await fetch(`${baseUrl}/api/metrics`);
    assert.equal(unauth.status, 401);

    const salesmanRes = await fetch(`${baseUrl}/api/metrics`, {
      headers: { Authorization: `Bearer ${signRole('Salesman')}` },
    });
    assert.equal(salesmanRes.status, 403);

    const adminRes = await fetch(`${baseUrl}/api/metrics`, {
      headers: { Authorization: `Bearer ${signRole('Admin')}` },
    });
    assert.equal(adminRes.status, 200);
    const body = await adminRes.json();
    assert.equal(body.success, true);
    assert.ok(typeof body.metrics.totalRequests === 'number');
    assert.ok(typeof body.metrics.memoryMb.rss === 'number');
    assert.ok(typeof body.metrics.latencyMs.p95 === 'number');
  });

  it('verifies containerization, backup/restore scripts, and operations runbook exist without legacy binaries', () => {
    const root = path.resolve(__dirname, '../..');
    assert.ok(fs.existsSync(path.join(root, 'Dockerfile')));
    assert.ok(fs.existsSync(path.join(root, 'docker-compose.yml')));
    assert.ok(fs.existsSync(path.join(root, 'backend/scripts/backup-mongo.sh')));
    assert.ok(fs.existsSync(path.join(root, 'backend/scripts/restore-mongo.sh')));
    assert.ok(fs.existsSync(path.join(root, 'docs/OPERATIONS_RUNBOOK.md')));
    assert.equal(fs.existsSync(path.join(root, 'docs/use case diagram-2025-12-30-123210.png')), false);
    assert.equal(fs.existsSync(path.join(root, 'docs/node-v24.12.0-x64.msi')), false);
  });
});
