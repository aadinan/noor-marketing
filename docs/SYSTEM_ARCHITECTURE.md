# System Architecture — Noor Marketing ERP

## 1. High-Level Topology

```mermaid
flowchart LR
  Web["React 19 + Vite 7 SPA\n(localStorage Offline Queue)"] -->|"HTTPS /api/* (Port 3000)"| API["Express 5 API + SPA Host\n(Helmet, Rate Limit, JSON Logger)"]
  Mobile["Flutter 3.32 Mobile App\n(SQLite v3 Offline Cache)"] -->|"HTTPS + Idempotency-Key"| API
  WA["Meta WhatsApp Cloud API"] <-->|"HMAC-SHA256 Webhook / Graph API"| API
  API -->|"Mongoose 9 (ACID Sessions)"| DB[("MongoDB 7 Replica Set\n20 Collections + TTL Leases")]
```

## 2. Backend Layers (`backend/`)

1. **HTTP Edge & Middleware (`server.js`, `middleware/`):**
   - `app.set('trust proxy', 1)` for accurate client IP rate limiting behind reverse proxies.
   - `requestLogger.js` attaches `X-Request-Id`, records rolling latency/status metrics (`GET /api/metrics`), and emits structured JSON logs via `utils/logger.js` with secret redaction.
   - `helmet` enforces strict CSP & frameguard in `production`; `cors` requires explicit `CORS_ORIGIN` in `production`.
   - `sanitize.js` populates read-only-safe `req.sanitizedQuery` (Express 5 compliant) and strips MongoDB `$`/`.` operator keys.
   - `authMiddleware.js` enforces JWT verification, `isActive` + `tokenVersion` revocation checks, and exact Title Case `authorize(...roles)`.
   - `errorHandler.js` maps Mongoose errors (`CastError` 404, `11000` 409, `ValidationError` 422) and guarantees HTTP `503` on DB outages in production.
2. **Controllers (`21`) & Domain Services (`2`):**
   - `services/orderService.js`: Atomic order creation (`createOrderAtomic`), credit-limit & `creditFrozen` evaluation (`Ready Cash` bypasses creditLimit when not frozen), credit approval (`approveCreditOrderAtomic`), cancellation with atomic restock (`cancelOrderAtomic`), FSM status transitions (`updateOrderStatusAtomic`, including `Delivery Failed` re-dispatch/cancel), and delivery settlement (`completeDeliveryAtomic`).
   - `services/ledgerService.js`: Unified `Payment` + `Collection` aggregation helpers, `recordPaymentInSession`, and strict `Payment` FSM (`PENDING` → `VERIFIED` → `CLEARED` / `BOUNCED` / `CANCELLED`) with automatic balance reversal on cheque bounce.
3. **Business Engines (`utils/`):**
   - `orderStateMachine.js`: Canonical transitions across `Pending`, `Processing`, `Packed`, `Out for Delivery`, `Delivery Failed`, `Delivered`, `Cancelled`.
   - `creditEngine.js`: Weekly distributed-locked (`SystemLease`) scientific credit limit recalculation honoring `isManualLimit`/`manualLimitValue`.
   - `creditAging.js`: FIFO invoice-date overdue bucketing (`0-30`, `31-60`, `61-90`, `90+`) using `creditTermsDays` (default 30) and reminder message composition.
   - `inventoryEngine.js`: ABC/Dead velocity classification and dynamic Reorder Point (ROP).
   - `geofence.js`: Haversine distance (`200m` soft-flag audit), greedy nearest-neighbor beat routing, and IST (`Asia/Kolkata`) day boundaries.
   - `invoiceGenerator.js`: Inclusive GST (18% CGST/SGST) invoice, 80mm thermal receipt, and WhatsApp summary builder (fail-fast `COMPANY_GSTIN` in production).
   - `transaction.js`: Replica-set MongoDB transactions (mandatory in production) with compensating rollback registry for standalone local dev.
   - `distributedStore.js`: MongoDB TTL-backed (`SystemLease`) idempotency keys and distributed cron locks.

## 3. Client Architectures

- **Web (`frontend/`):** React 19 SPA with `26` lazy-loaded pages, `axios.js` (15s timeout + global `401` logout), `ProtectedRoute.jsx` (token + safe JSON parsing + Title Case role checks), and `offlineSync.js` (concurrency mutex, UUID `clientSyncId` dedup, `4xx` dead-letter quarantine).
- **Mobile (`inventory_mobile/`):** Flutter `3.32.2` app with `14` screens, `AppConfig.validate()` HTTPS release enforcement, `SecureTokenStore`, shared `ApiService` (15s timeout + global `401` session clear), SQLite v3 (`db_helper.dart` atomic sync transactions), and paginated `OfflineSyncService`.
