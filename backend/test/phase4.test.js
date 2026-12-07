const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');

const app = require('../server');
const { getJwtSecret } = require('../utils/jwtSecret');
const {
  buildInvoiceData,
  formatThermalReceipt,
  formatWhatsAppInvoiceText,
} = require('../utils/invoiceGenerator');
const {
  normalizePhoneNumber,
  sendWhatsAppTextMessage,
} = require('../utils/whatsappClient');
const {
  haversineDistanceMeters,
  evaluateGeofence,
  optimizeBeatRoute,
} = require('../utils/geofence');
const {
  calculateCreditAging,
  buildPaymentReminderMessage,
} = require('../utils/creditAging');
const { computeAuditDiff } = require('../utils/auditDiff');

function makeToken(role, id = '507f1f77bcf86cd799439011') {
  return jwt.sign({ id, role, username: `test_${role.toLowerCase()}` }, getJwtSecret(), {
    expiresIn: '1h',
  });
}

describe('Phase 4: Invoice Generator & WhatsApp Cloud Client', () => {
  it('computes inclusive GST invoice totals, 80mm thermal receipt, and WhatsApp summary', () => {
    const sampleOrder = {
      _id: '65f1a2b3c4d5e6f7a8b9c0d1',
      createdAt: '2026-05-15T10:30:00.000Z',
      status: 'Processing',
      retailer: {
        shopName: 'Al-Noor Electricals',
        ownerName: 'Imran Shaikh',
        phoneNumber: '9820011223',
        gstNumber: '27ABCDE1234F1Z5',
        address: { line1: 'Station Road', city: 'Mumbai' },
      },
      salesman: { username: 'sales_ali' },
      items: [
        {
          product: { name: 'Finolex 1.5mm Wire', sku: 'FIN-15' },
          quantity: 4,
          wholesalePriceAtTime: 1000,
          subTotal: 4000,
        },
        {
          product: { name: 'Anchor Roma Switch', sku: 'ANC-01' },
          quantity: 10,
          wholesalePriceAtTime: 190,
          subTotal: 1900,
        },
      ],
      totalOrderValue: 5900,
      discountApplied: 0,
      netPayable: 5900,
    };

    const invoice = buildInvoiceData(sampleOrder);
    assert.equal(invoice.invoiceNumber, 'NM-2026-B9C0D1');
    assert.equal(invoice.totals.grandTotal, 5900);
    assert.equal(invoice.totals.taxableValue, 5000);
    assert.equal(invoice.totals.cgst, 450);
    assert.equal(invoice.totals.sgst, 450);
    assert.equal(invoice.totals.taxableValue + invoice.totals.cgst + invoice.totals.sgst, 5900);

    const thermal = formatThermalReceipt(invoice);
    assert.match(thermal, /NOOR MARKETING/);
    assert.match(thermal, /NM-2026-B9C0D1/);
    assert.match(thermal, /NET PAYABLE:.*Rs\.5900\.00/);

    const waText = formatWhatsAppInvoiceText(invoice);
    assert.match(waText, /Al-Noor Electricals/);
    assert.match(waText, /Finolex 1\.5mm Wire x 4/);
  });

  it('normalizes phone numbers, falls back to wa.me when unconfigured, and posts to Graph API when configured', async () => {
    assert.equal(normalizePhoneNumber('98200 11223'), '919820011223');
    assert.equal(normalizePhoneNumber('09820011223'), '919820011223');
    assert.equal(normalizePhoneNumber('+91-98200-11223'), '919820011223');

    const prevToken = process.env.WHATSAPP_ACCESS_TOKEN;
    const prevPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    delete process.env.WHATSAPP_ACCESS_TOKEN;
    delete process.env.WHATSAPP_PHONE_NUMBER_ID;

    try {
      const fallbackRes = await sendWhatsAppTextMessage({
        to: '9820011223',
        message: 'Test invoice',
      });
      assert.equal(fallbackRes.sent, false);
      assert.equal(fallbackRes.configured, false);
      assert.match(fallbackRes.fallbackUrl, /^https:\/\/wa\.me\/919820011223\?text=/);

      process.env.WHATSAPP_ACCESS_TOKEN = 'test-wa-token';
      process.env.WHATSAPP_PHONE_NUMBER_ID = '123456789';

      let capturedUrl = '';
      let capturedHeaders = null;
      const mockFetch = async (url, init) => {
        capturedUrl = url;
        capturedHeaders = init.headers;
        return {
          ok: true,
          status: 200,
          json: async () => ({ messages: [{ id: 'wamid.test123' }] }),
        };
      };

      const cloudRes = await sendWhatsAppTextMessage({
        to: '9820011223',
        message: 'Cloud API test',
        fetchImpl: mockFetch,
      });
      assert.equal(cloudRes.sent, true);
      assert.equal(cloudRes.configured, true);
      assert.equal(cloudRes.messageId, 'wamid.test123');
      assert.match(capturedUrl, /graph\.facebook\.com\/v20\.0\/123456789\/messages/);
      assert.equal(capturedHeaders.Authorization, 'Bearer test-wa-token');
    } finally {
      if (prevToken === undefined) delete process.env.WHATSAPP_ACCESS_TOKEN;
      else process.env.WHATSAPP_ACCESS_TOKEN = prevToken;
      if (prevPhoneId === undefined) delete process.env.WHATSAPP_PHONE_NUMBER_ID;
      else process.env.WHATSAPP_PHONE_NUMBER_ID = prevPhoneId;
    }
  });
});

describe('Phase 4: Geofencing & Daily Beat Route Optimizer', () => {
  it('computes Haversine distances and enforces 200m check-in geofence', () => {
    const shop = { lat: 19.0760, lng: 72.8777 };
    assert.equal(haversineDistanceMeters(shop, shop), 0);

    // ~111m north (inside 200m geofence)
    const nearby = evaluateGeofence(shop, { lat: 19.0770, lng: 72.8777 }, 200);
    assert.equal(nearby.verified, true);
    assert.ok(nearby.distanceMeters > 90 && nearby.distanceMeters < 130);

    // ~1.1km north (outside 200m geofence)
    const far = evaluateGeofence(shop, { lat: 19.0860, lng: 72.8777 }, 200);
    assert.equal(far.verified, false);
    assert.ok(far.distanceMeters > 1000);
  });

  it('orders GPS retailers by greedy Nearest-Neighbor hops and appends non-GPS shops', () => {
    const origin = { lat: 19.0760, lng: 72.8777 };
    const retailers = [
      { _id: 'far', shopName: 'Far Shop', gpsLocation: { lat: 19.2000, lng: 72.9000 }, outstandingBalance: 1000 },
      { _id: 'no-gps', shopName: 'No GPS Shop', outstandingBalance: 9000 },
      { _id: 'near', shopName: 'Near Shop', gpsLocation: { lat: 19.0775, lng: 72.8780 }, outstandingBalance: 500 },
      { _id: 'mid', shopName: 'Mid Shop', gpsLocation: { lat: 19.1100, lng: 72.8850 }, outstandingBalance: 2000 },
    ];

    const route = optimizeBeatRoute(retailers, origin);
    assert.deepEqual(
      route.map((r) => r._id),
      ['near', 'mid', 'far', 'no-gps']
    );
    assert.deepEqual(
      route.map((r) => r.stopNumber),
      [1, 2, 3, 4]
    );
  });
});

describe('Phase 4: Credit Aging & AuditLog Field Diff', () => {
  it('buckets overdue receivables into 0-30, 31-60, 61-90, and 90+ days and composes reminders', () => {
    const now = new Date('2026-06-01T00:00:00.000Z');
    const daysAgo = (d) => new Date(now.getTime() - d * 24 * 60 * 60 * 1000).toISOString();

    const retailers = [
      { _id: 'r1', shopName: 'Current Shop', ownerName: 'A', phoneNumber: '9000000001', outstandingBalance: 5000, metrics: { lastPaymentDate: daysAgo(10), averagePaymentDays: 30 } },
      { _id: 'r2', shopName: 'Watch Shop', ownerName: 'B', phoneNumber: '9000000002', outstandingBalance: 12000, metrics: { lastPaymentDate: daysAgo(45), averagePaymentDays: 30 } },
      { _id: 'r3', shopName: 'High Shop', ownerName: 'C', phoneNumber: '9000000003', outstandingBalance: 25000, metrics: { lastPaymentDate: daysAgo(75), averagePaymentDays: 30 } },
      { _id: 'r4', shopName: 'Critical Shop', ownerName: 'D', phoneNumber: '9000000004', outstandingBalance: 40000, metrics: { lastPaymentDate: daysAgo(110), averagePaymentDays: 30 } },
      { _id: 'r5', shopName: 'Zero Debt Shop', ownerName: 'E', phoneNumber: '9000000005', outstandingBalance: 0, metrics: { lastPaymentDate: daysAgo(100) } },
    ];

    const report = calculateCreditAging(retailers, now);
    assert.equal(report.summary.days0to30, 5000);
    assert.equal(report.summary.days31to60, 12000);
    assert.equal(report.summary.days61to90, 25000);
    assert.equal(report.summary.days90plus, 40000);
    assert.equal(report.summary.totalOutstanding, 82000);
    assert.equal(report.summary.overdueCount, 3);
    assert.equal(report.retailers[0]._id, 'r4');
    assert.equal(report.retailers[0].severity, 'Critical');

    const msg = buildPaymentReminderMessage(report.retailers[0]);
    assert.match(msg, /Critical Shop/);
    assert.match(msg, /40,000/);
    assert.match(msg, /overdue by 80 days/);
  });

  it('computes added/removed/changed AuditLog diffs and redacts sensitive fields', () => {
    const diffs = computeAuditDiff({
      before: { role: 'Salesman', stockCount: 40, password: 'old-secret-password', legacyFlag: true },
      after: { role: 'Manager', stockCount: 35, password: 'new-secret-password', approvedBy: 'admin1' },
    });

    const byField = new Map(diffs.map((d) => [d.field, d]));
    assert.deepEqual(byField.get('role'), {
      field: 'role',
      before: 'Salesman',
      after: 'Manager',
      changeType: 'changed',
    });
    assert.deepEqual(byField.get('stockCount'), {
      field: 'stockCount',
      before: 40,
      after: 35,
      changeType: 'changed',
    });
    assert.deepEqual(byField.get('approvedBy'), {
      field: 'approvedBy',
      before: null,
      after: 'admin1',
      changeType: 'added',
    });
    assert.deepEqual(byField.get('legacyFlag'), {
      field: 'legacyFlag',
      before: true,
      after: null,
      changeType: 'removed',
    });
    // Redacted identical sensitive keys should never leak plaintext
    assert.equal(JSON.stringify(diffs).includes('old-secret-password'), false);
    assert.equal(JSON.stringify(diffs).includes('new-secret-password'), false);
  });
});

describe('Phase 4: RBAC & Validation Integration Guards', () => {
  let server;
  let baseUrl;

  before(async () => {
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('enforces RBAC on credit aging, reminders, and stock exception reconciliation', async () => {
    const salesmanToken = makeToken('Salesman');
    const adminToken = makeToken('Admin');

    // Unauthenticated blocked with 401
    const unauthBeat = await fetch(`${baseUrl}/api/beats/check-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(unauthBeat.status, 401);

    // Salesman denied on credit reminders & stock reconciliation (403)
    const salesmanReminders = await fetch(`${baseUrl}/api/credit/send-reminders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${salesmanToken}`,
      },
      body: JSON.stringify({}),
    });
    assert.equal(salesmanReminders.status, 403);

    const salesmanReconcile = await fetch(
      `${baseUrl}/api/inventory/exceptions/507f1f77bcf86cd799439012/reconcile`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${salesmanToken}`,
        },
        body: JSON.stringify({ action: 'approve' }),
      }
    );
    assert.equal(salesmanReconcile.status, 403);

    // Validation guards for authorized users
    const badCheckIn = await fetch(`${baseUrl}/api/beats/check-in`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${salesmanToken}`,
      },
      body: JSON.stringify({ retailerId: '507f1f77bcf86cd799439012', lat: 999, lng: 72 }),
    });
    assert.equal(badCheckIn.status, 400);

    const badAction = await fetch(
      `${baseUrl}/api/inventory/exceptions/507f1f77bcf86cd799439012/reconcile`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ action: 'invalid-action' }),
      }
    );
    assert.equal(badAction.status, 400);
  });
});
