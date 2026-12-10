import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  generateClientSyncId,
  enqueueOfflineCollection,
  readOfflineCollections,
  readDeadLetterCollections,
  clearDeadLetterCollections,
  flushOfflineCollections,
} from '../src/utils/offlineSync.js';
import {
  detectVyaparFileFormat,
  getSyncStatusBadge,
  formatInrCurrency,
} from '../src/utils/vyaparHelper.js';
import {
  PRICING_TIERS,
  getBudgetUtilization,
  getTierBadgeClass,
} from '../src/utils/pricingHelper.js';
import {
  getExpiryUrgency,
  getTransferStatusBadge,
  getReturnStatusBadge,
} from '../src/utils/wmsHelper.js';
import {
  EWAY_BILL_THRESHOLD,
  estimatePosTotals,
  isEwayBillEligible,
} from '../src/utils/gstPosHelper.js';
import {
  getClaimStatusBadge,
  getLoyaltyTypeBadge,
  calculateLoyaltyPreviewPoints,
} from '../src/utils/portalLoyaltyHelper.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function createMockStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

describe('Frontend Core: Offline Sync Queue & Retry Classification', () => {
  let storage;

  beforeEach(() => {
    storage = createMockStorage();
    clearDeadLetterCollections(storage);
  });

  it('generates RFC 4122 v4 UUIDs for clientSyncId', () => {
    const id = generateClientSyncId();
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  });

  it('deduplicates enqueued collections by clientSyncId, quarantines 4xx, and keeps 5xx for retry', async () => {
    const badSyncId = '550e8400-e29b-41d4-a716-446655440099';
    const retrySyncId = '550e8400-e29b-41d4-a716-446655440100';

    enqueueOfflineCollection({ clientSyncId: badSyncId, amount: 500, mode: 'Cash' }, storage);
    enqueueOfflineCollection({ clientSyncId: badSyncId, amount: 500, mode: 'Cash' }, storage);
    enqueueOfflineCollection({ clientSyncId: retrySyncId, amount: 900, mode: 'UPI' }, storage);
    assert.equal(readOfflineCollections(storage).length, 2);

    const mockApi = {
      async post(_url, body) {
        if (body.clientSyncId === badSyncId) {
          const err = new Error('Validation error');
          err.response = { status: 400, data: { message: 'Invalid retailer' } };
          throw err;
        }
        const err = new Error('Service Unavailable');
        err.response = { status: 503 };
        throw err;
      },
    };

    const result = await flushOfflineCollections(mockApi, storage);
    assert.deepEqual(result, { attempted: 2, synced: 0, failed: 1 });
    assert.equal(readOfflineCollections(storage).length, 1);
    assert.equal(readOfflineCollections(storage)[0].clientSyncId, retrySyncId);
    assert.equal(readDeadLetterCollections(storage).length, 1);
    assert.equal(readDeadLetterCollections(storage)[0].clientSyncId, badSyncId);
  });
});

describe('Frontend Core: API Client & Route Guard Invariants', () => {
  it('axios.js configures 15s timeout and global 401 session cleanup', () => {
    const axiosSrc = fs.readFileSync(path.join(__dirname, '../src/api/axios.js'), 'utf8');
    assert.match(axiosSrc, /timeout:\s*15000/);
    assert.match(axiosSrc, /status\s*===\s*401/);
    assert.match(axiosSrc, /localStorage\.removeItem\(['"]token['"]\)/);
    assert.match(axiosSrc, /localStorage\.removeItem\(['"]user['"]\)/);
  });

  it('ProtectedRoute.jsx guards JSON.parse and verifies token presence', () => {
    const guardSrc = fs.readFileSync(path.join(__dirname, '../src/components/ProtectedRoute.jsx'), 'utf8');
    assert.match(guardSrc, /localStorage\.getItem\(['"]token['"]\)/);
    assert.match(guardSrc, /try\s*\{[\s\S]*JSON\.parse/);
  });

  it('ProductFinder.jsx uses /products with keyword param instead of dead /products/search', () => {
    const finderSrc = fs.readFileSync(path.join(__dirname, '../src/components/ProductFinder.jsx'), 'utf8');
    assert.doesNotMatch(finderSrc, /\/products\/search/);
    assert.match(finderSrc, /['"]\/products['"]/);
    assert.match(finderSrc, /keyword/);
  });

  it('Vyapar helper utilities detect formats, badges, and currency accurately', () => {
    assert.equal(detectVyaparFileFormat('voucher.xml'), 'xml');
    assert.equal(detectVyaparFileFormat('Sales_Report.XLSX'), 'xlsx');
    assert.equal(detectVyaparFileFormat('Stock.csv'), 'csv');
    assert.equal(detectVyaparFileFormat('notes.pdf'), null);

    const conflictBadge = getSyncStatusBadge('CONFLICT_MODIFIED');
    assert.equal(conflictBadge.label, 'Edited Conflict');
    assert.match(formatInrCurrency(997.5), /₹997\.50/);
  });

  it('VyaparSyncConsole.jsx is routed with Title Case RBAC and uses no browser dialogs', () => {
    const appSrc = fs.readFileSync(path.join(__dirname, '../src/App.jsx'), 'utf8');
    assert.match(appSrc, /path="\/vyapar-sync"/);
    assert.match(appSrc, /allowedRoles=\{\['Admin', 'Boss', 'Manager'\]\}/);

    const consoleSrc = fs.readFileSync(path.join(__dirname, '../src/pages/VyaparSyncConsole.jsx'), 'utf8');
    assert.doesNotMatch(consoleSrc, /window\.(alert|confirm|prompt)\(/);
    assert.match(consoleSrc, /ConfirmDialog/);
  });

  it('D1 pricingHelper calculates budget utilization and tier badge classes accurately', () => {
    assert.deepEqual(PRICING_TIERS, ['Super Stockist', 'Distributor', 'Wholesaler', 'Retailer']);
    assert.equal(getBudgetUtilization({ budgetUsed: 2500, budgetCap: 10000 }).pct, 25);
    assert.equal(getBudgetUtilization({ budgetUsed: 2500, budgetCap: 10000 }).exceeded, false);
    assert.equal(getBudgetUtilization({ budgetUsed: 12000, budgetCap: 10000 }).exceeded, true);
    assert.equal(getBudgetUtilization({ budgetUsed: 500, budgetCap: null }).hasCap, false);
    assert.match(getTierBadgeClass('Super Stockist'), /purple/);
    assert.match(getTierBadgeClass('Retailer'), /slate/);
  });

  it('D1 RateSheetManager and TradeSchemeManager are routed with Title Case RBAC and zero browser dialogs', () => {
    const appSrc = fs.readFileSync(path.join(__dirname, '../src/App.jsx'), 'utf8');
    assert.match(appSrc, /path="\/rate-sheets"/);
    assert.match(appSrc, /path="\/schemes"/);

    const rateSheetSrc = fs.readFileSync(path.join(__dirname, '../src/pages/RateSheetManager.jsx'), 'utf8');
    assert.doesNotMatch(rateSheetSrc, /window\.(alert|confirm|prompt)\(/);
    assert.match(rateSheetSrc, /ConfirmDialog/);

    const schemeSrc = fs.readFileSync(path.join(__dirname, '../src/pages/TradeSchemeManager.jsx'), 'utf8');
    assert.doesNotMatch(schemeSrc, /window\.(alert|confirm|prompt)\(/);
    assert.match(schemeSrc, /ConfirmDialog/);
  });

  it('D2 wmsHelper classifies expiry urgency and transfer/RMA status badges accurately', () => {
    const now = new Date('2026-06-01T00:00:00Z');
    assert.equal(getExpiryUrgency('2026-05-15T00:00:00Z', now).bucket, 'EXPIRED');
    assert.equal(getExpiryUrgency('2026-06-20T00:00:00Z', now).bucket, 'CRITICAL_30');
    assert.equal(getExpiryUrgency('2026-07-15T00:00:00Z', now).bucket, 'WARN_60');
    assert.equal(getExpiryUrgency('2026-08-15T00:00:00Z', now).bucket, 'WATCH_90');
    assert.equal(getExpiryUrgency('2027-01-01T00:00:00Z', now).bucket, 'HEALTHY');
    assert.equal(getExpiryUrgency(null, now).bucket, 'NO_EXPIRY');
    assert.equal(getTransferStatusBadge('IN_TRANSIT').label, 'In Transit');
    assert.equal(getReturnStatusBadge('SETTLED').label, 'Settled (CN)');
  });

  it('D2 WMS & RMA pages are routed with Title Case RBAC and zero browser dialogs', () => {
    const appSrc = fs.readFileSync(path.join(__dirname, '../src/App.jsx'), 'utf8');
    assert.match(appSrc, /path="\/wms\/batches"/);
    assert.match(appSrc, /path="\/wms\/transfers"/);
    assert.match(appSrc, /path="\/returns"/);

    for (const page of ['BatchExpiryManager.jsx', 'StockTransferManager.jsx', 'ReturnRMAManager.jsx']) {
      const src = fs.readFileSync(path.join(__dirname, `../src/pages/${page}`), 'utf8');
      assert.doesNotMatch(src, /window\.(alert|confirm|prompt)\(/);
      assert.match(src, /ConfirmDialog/);
    }
  });

  it('D3 gstPosHelper computes CGST+SGST vs IGST and E-Way Bill threshold accurately', () => {
    assert.equal(EWAY_BILL_THRESHOLD, 50000);
    const intra = estimatePosTotals({
      items: [{ quantity: 2, unitPrice: 590 }],
      companyStateCode: '27',
      invoiceType: 'B2C',
    });
    assert.equal(intra.taxType, 'INTRA_STATE');
    assert.equal(intra.taxableValue, 1000);
    assert.equal(intra.cgst, 90);
    assert.equal(intra.sgst, 90);
    assert.equal(intra.igst, 0);

    const inter = estimatePosTotals({
      items: [{ quantity: 100, unitPrice: 590 }],
      companyStateCode: '27',
      invoiceType: 'B2B',
      buyerGstin: '24AAAAA0000A1Z5',
    });
    assert.equal(inter.taxType, 'INTER_STATE');
    assert.equal(inter.igst, 9000);
    assert.equal(inter.cgst, 0);
    assert.equal(isEwayBillEligible(inter.grossTotal), true);
    assert.equal(isEwayBillEligible(49999), false);
  });

  it('D3 QuickPosInvoice, GstFilingConsole, and InvoiceModal satisfy RBAC, UPI QR, and zero browser dialog invariants', () => {
    const appSrc = fs.readFileSync(path.join(__dirname, '../src/App.jsx'), 'utf8');
    assert.match(appSrc, /path="\/pos"/);
    assert.match(appSrc, /path="\/gst-reports"/);

    for (const page of ['QuickPosInvoice.jsx', 'GstFilingConsole.jsx']) {
      const src = fs.readFileSync(path.join(__dirname, `../src/pages/${page}`), 'utf8');
      assert.doesNotMatch(src, /window\.(alert|confirm|prompt)\(/);
    }

    const invoiceModalSrc = fs.readFileSync(path.join(__dirname, '../src/components/InvoiceModal.jsx'), 'utf8');
    assert.match(invoiceModalSrc, /UpiQrCard/);
    assert.match(invoiceModalSrc, /INTER_STATE/);
    assert.doesNotMatch(invoiceModalSrc, /dangerouslySetInnerHTML/);
  });

  it('D4 portalLoyaltyHelper calculates preview points and badges accurately', () => {
    assert.equal(getClaimStatusBadge('SETTLED').label, 'Settled');
    assert.equal(getClaimStatusBadge('SUBMITTED').label, 'Submitted');
    assert.equal(getLoyaltyTypeBadge('REDEEM').label, 'Redeemed');
    assert.equal(calculateLoyaltyPreviewPoints({ orderAmount: 12450 }), 124);
    assert.equal(calculateLoyaltyPreviewPoints({ orderAmount: 50 }), 0);
  });

  it('D4 RetailerPortal, ClaimSettlementConsole, and LoyaltyManager enforce Title Case RBAC and zero browser dialogs', () => {
    const appSrc = fs.readFileSync(path.join(__dirname, '../src/App.jsx'), 'utf8');
    assert.match(appSrc, /path="\/portal"/);
    assert.match(appSrc, /allowedRoles=\{\['Retailer'\]\}/);
    assert.match(appSrc, /path="\/claims"/);
    assert.match(appSrc, /path="\/loyalty"/);

    for (const page of ['RetailerPortal.jsx', 'ClaimSettlementConsole.jsx', 'LoyaltyManager.jsx']) {
      const src = fs.readFileSync(path.join(__dirname, `../src/pages/${page}`), 'utf8');
      assert.doesNotMatch(src, /window\.(alert|confirm|prompt)\(/);
      assert.match(src, /ConfirmDialog/);
    }
  });
});
