const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-unit-suite';

const app = require('../server');
const { getJwtSecret } = require('../utils/jwtSecret');
const { assertValidOrderTransition } = require('../utils/orderStateMachine');
const sanitizeMiddleware = require('../middleware/sanitize');
const {
  getSanitizedQuery,
  getSafeStringParam,
  getSafeNumberParam,
  escapeRegex,
} = require('../utils/sanitizeQuery');

let server;
let baseUrl;

function signRoleToken(role, username = `${role}User`) {
  return jwt.sign(
    { id: '000000000000000000000099', role, username },
    getJwtSecret(),
    { expiresIn: '1h' }
  );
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
  await new Promise((resolve) => server.close(resolve));
});

describe('Order Finite State Machine (assertValidOrderTransition)', () => {
  it('allows canonical lifecycle transitions with authorized Title Case roles', () => {
    assert.equal(assertValidOrderTransition('Pending', 'Processing', 'Manager'), true);
    assert.equal(assertValidOrderTransition('Processing', 'Packed', 'Warehouse'), true);
    assert.equal(assertValidOrderTransition('Packed', 'Out for Delivery', 'Warehouse'), true);
    assert.equal(assertValidOrderTransition('Out for Delivery', 'Delivered', 'Salesman'), true);
    assert.equal(assertValidOrderTransition('Pending', 'Cancelled', 'Boss'), true);
    assert.equal(assertValidOrderTransition('Packed', 'Cancelled', 'Admin'), true);
  });

  it('rejects invalid state jumps and terminal-state mutations with statusCode 400', () => {
    assert.throws(
      () => assertValidOrderTransition('Pending', 'Delivered', 'Admin'),
      (err) => err.statusCode === 400
    );
    assert.throws(
      () => assertValidOrderTransition('Delivered', 'Cancelled', 'Admin'),
      (err) => err.statusCode === 400
    );
    assert.throws(
      () => assertValidOrderTransition('Cancelled', 'Processing', 'Boss'),
      (err) => err.statusCode === 400
    );
  });

  it('rejects unauthorized roles on otherwise valid transitions with statusCode 403', () => {
    assert.throws(
      () => assertValidOrderTransition('Pending', 'Processing', 'Salesman'),
      (err) => err.statusCode === 403
    );
    assert.throws(
      () => assertValidOrderTransition('Processing', 'Packed', 'Salesman'),
      (err) => err.statusCode === 403
    );
    assert.throws(
      () => assertValidOrderTransition('Pending', 'Cancelled', 'Warehouse'),
      (err) => err.statusCode === 403
    );
  });
});

describe('Express 5 Query Sanitization & Regex Escaping', () => {
  it('populates req.sanitizedQuery without mutating read-only req.query', () => {
    const req = {
      body: { $where: '1==1', nested: { 'a.b': 'ok' } },
      params: { id: '123' },
    };
    Object.defineProperty(req, 'query', {
      get() {
        return { search: 'acme.*', $ne: 'bad', limit: '50', invalidObj: { $gt: 0 } };
      },
      enumerable: true,
    });

    let nextCalled = false;
    sanitizeMiddleware(req, {}, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, true);
    assert.equal(req.body._where, '1==1');
    assert.equal(req.body.nested.a_b, 'ok');

    const sq = getSanitizedQuery(req);
    assert.equal(sq._ne, 'bad');
    assert.equal(getSafeStringParam(req, 'search'), 'acme.*');
    assert.equal(getSafeStringParam(req, 'invalidObj'), '');
    assert.equal(getSafeNumberParam(req, 'limit', 20), 50);
    assert.equal(getSafeNumberParam(req, 'missing', 20), 20);
    assert.equal(escapeRegex('a+b*(c)?[d]'), 'a\\+b\\*\\(c\\)\\?\\[d\\]');
  });
});

describe('RBAC Lockdown, Helmet Headers & Webhook HMAC', () => {
  it('sets Helmet security headers (x-content-type-options: nosniff)', async () => {
    const res = await fetch(`${baseUrl}/api/auth/profile`);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  });

  it('denies Salesman from deleting/freezing retailers or triggering Tally sync with 403', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    const salesmanToken = signRoleToken('Salesman', 'sale');
    const sampleId = '507f1f77bcf86cd799439011';

    try {
      const delRes = await fetch(`${baseUrl}/api/retailers/${sampleId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${salesmanToken}` },
      });
      assert.equal(delRes.status, 403);

      const freezeRes = await fetch(`${baseUrl}/api/retailers/${sampleId}/freeze`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${salesmanToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ creditFrozen: true }),
      });
      assert.equal(freezeRes.status, 403);

      const tallyRes = await fetch(`${baseUrl}/api/integration/tally-sync`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${salesmanToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ batchId: 'salesman-attempt' }),
      });
      assert.equal(tallyRes.status, 403);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  it('accepts Admin Tally sync and deduplicates replay with Idempotency-Key', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    const adminToken = signRoleToken('Admin', 'Admin Tech');
    const idemKey = `batch-${Date.now()}`;

    try {
      const first = await fetch(`${baseUrl}/api/integration/tally-sync`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idemKey,
        },
        body: JSON.stringify({ batchId: idemKey }),
      });
      assert.equal(first.status, 202);
      const firstBody = await first.json();
      assert.equal(firstBody.duplicate, false);

      const replay = await fetch(`${baseUrl}/api/integration/tally-sync`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idemKey,
        },
        body: JSON.stringify({ batchId: idemKey }),
      });
      assert.equal(replay.status, 200);
      const replayBody = await replay.json();
      assert.equal(replayBody.duplicate, true);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  it('enforces HMAC-SHA256 signature and idempotency on /api/integration/whatsapp-webhook', async () => {
    const prevSecret = process.env.WHATSAPP_APP_SECRET;
    try {
      delete process.env.WHATSAPP_APP_SECRET;
      const unconfigured = await fetch(`${baseUrl}/api/integration/whatsapp-webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messageId: 'wa-0' }),
      });
      assert.equal(unconfigured.status, 503);

      const secret = 'test-whatsapp-hmac-secret';
      process.env.WHATSAPP_APP_SECRET = secret;
      const payload = JSON.stringify({ messageId: `wa-${Date.now()}`, text: 'Order confirmed' });

      const missingSig = await fetch(`${baseUrl}/api/integration/whatsapp-webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
      });
      assert.equal(missingSig.status, 401);

      const badSig = await fetch(`${baseUrl}/api/integration/whatsapp-webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-hub-signature-256': 'sha256=' + '0'.repeat(64),
        },
        body: payload,
      });
      assert.equal(badSig.status, 401);

      const validSig = 'sha256=' + crypto.createHmac('sha256', secret).update(payload).digest('hex');
      const ok = await fetch(`${baseUrl}/api/integration/whatsapp-webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-hub-signature-256': validSig,
        },
        body: payload,
      });
      assert.equal(ok.status, 200);
      const okBody = await ok.json();
      assert.equal(okBody.duplicate, false);

      const dup = await fetch(`${baseUrl}/api/integration/whatsapp-webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-hub-signature-256': validSig,
        },
        body: payload,
      });
      assert.equal(dup.status, 200);
      const dupBody = await dup.json();
      assert.equal(dupBody.duplicate, true);
    } finally {
      if (prevSecret === undefined) {
        delete process.env.WHATSAPP_APP_SECRET;
      } else {
        process.env.WHATSAPP_APP_SECRET = prevSecret;
      }
    }
  });
});
