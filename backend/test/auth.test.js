const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-unit-suite';

const app = require('../server');
const { getJwtSecret } = require('../utils/jwtSecret');

let server;
let baseUrl;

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

describe('Authentication, Bootstrap Lock & Production Offline Gate', () => {
  it('blocks unauthenticated access to /api/auth/profile with 401', async () => {
    const res = await fetch(`${baseUrl}/api/auth/profile`);
    assert.equal(res.status, 401);
  });

  it('rejects missing credentials on /api/auth/login with 400 and includes rate-limit headers', async () => {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: '', password: '' }),
    });
    assert.equal(res.status, 400);
    assert.ok(res.headers.get('ratelimit-limit'), 'Expected standard RateLimit-Limit header');
    assert.ok(res.headers.get('ratelimit-remaining'), 'Expected standard RateLimit-Remaining header');
  });

  it('allows non-production offline fallback login for seeded accounts and returns valid JWT', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    try {
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'Boss Ish', password: 'pass123' }),
      });
      assert.equal(loginRes.status, 200);
      const data = await loginRes.json();
      assert.equal(data.role, 'Boss');
      assert.ok(typeof data.token === 'string' && data.token.length > 20);

      const profileRes = await fetch(`${baseUrl}/api/auth/profile`, {
        headers: { Authorization: `Bearer ${data.token}` },
      });
      assert.equal(profileRes.status, 200);
      const profile = await profileRes.json();
      assert.equal(profile.username, 'Boss Ish');
      assert.equal(profile.role, 'Boss');
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  it('blocks offline fallback auth and protected routes in production (returns 503 when DB offline)', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'Boss Ish', password: 'pass123' }),
      });
      assert.equal(loginRes.status, 503);

      const validToken = jwt.sign(
        { id: '000000000000000000000001', role: 'Boss', username: 'Boss Ish' },
        getJwtSecret(),
        { expiresIn: '1h' }
      );
      const profileRes = await fetch(`${baseUrl}/api/auth/profile`, {
        headers: { Authorization: `Bearer ${validToken}` },
      });
      assert.equal(profileRes.status, 503);

      const productsRes = await fetch(`${baseUrl}/api/products`);
      assert.equal(productsRes.status, 503);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  it('blocks /api/auth/register-admin when SETUP_SECRET_TOKEN is unset or mismatched', async () => {
    const prevSecret = process.env.SETUP_SECRET_TOKEN;
    try {
      delete process.env.SETUP_SECRET_TOKEN;
      const resNoConfig = await fetch(`${baseUrl}/api/auth/register-admin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'hacker', password: 'password123' }),
      });
      assert.equal(resNoConfig.status, 403);

      process.env.SETUP_SECRET_TOKEN = 'super-secret-bootstrap-token';
      const resWrongSecret = await fetch(`${baseUrl}/api/auth/register-admin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-setup-secret': 'wrong-secret',
        },
        body: JSON.stringify({ username: 'hacker', password: 'password123' }),
      });
      assert.equal(resWrongSecret.status, 403);
    } finally {
      if (prevSecret === undefined) {
        delete process.env.SETUP_SECRET_TOKEN;
      } else {
        process.env.SETUP_SECRET_TOKEN = prevSecret;
      }
    }
  });

  it('throws from getJwtSecret() when NODE_ENV=production and JWT_SECRET is missing', () => {
    const prevEnv = process.env.NODE_ENV;
    const prevSecret = process.env.JWT_SECRET;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.JWT_SECRET;
      assert.throws(() => getJwtSecret(), /JWT_SECRET/);
    } finally {
      process.env.NODE_ENV = prevEnv;
      process.env.JWT_SECRET = prevSecret;
    }
  });
});
