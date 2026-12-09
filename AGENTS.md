# Noor Marketing ERP — Engineering Rules (`AGENTS.md`)

These rules apply to all contributors and coding agents working across `backend/`, `frontend/`, `inventory_mobile/`, and `docs/`.

## 1. Runtime & Environment Conventions
- **Unified Dev Port:** Express (`backend/server.js`) defaults to `process.env.PORT || 3000`, serves `/api/*` and the built Vite SPA, and binds to `0.0.0.0`. Mobile `AppConfig.apiBaseUrl` defaults to `http://10.0.2.2:3000/api` (overridable via `--dart-define=API_URL=...`).
- **No Hardcoded Secrets:** Never commit JWT secrets, database credentials, or webhook secrets. Always use `backend/utils/jwtSecret.js` (`getJwtSecret()`) and document required env vars in `.env.example`.
- **Production Safety:** Offline seeded-account fallback auth and demo read fallbacks MUST be strictly gated behind `process.env.NODE_ENV !== 'production'`. In production, a disconnected database must return HTTP `503` — never silent demo data or fallback auth.

## 2. Express 5 & Security Invariants
- **Read-Only `req.query`:** Express 5 makes `req.query` a read-only getter. Never mutate `req.query`. Always read query parameters via `backend/utils/sanitizeQuery.js` (`getSanitizedQuery`, `getSafeStringParam`, `getSafeNumberParam`, `escapeRegex`) or `req.sanitizedQuery`.
- **RBAC Every Route:** Every `/api/*` route (except `/api/auth/login`, `/api/health`, and HMAC-verified `/api/integration/whatsapp-webhook`) MUST apply `protect` and explicit `authorize(...roles)` using exact **Title Case** role names:
  `Salesman`, `Warehouse`, `Manager`, `Boss`, `Admin`.
- **Bootstrap Lock:** `POST /api/auth/register-admin` requires a timing-safe `x-setup-secret` header matching `process.env.SETUP_SECRET_TOKEN` AND zero existing `Admin`/`Boss` accounts.
- **Mass Assignment Prevention:** Never pass `req.body` directly into `Model.create`, `findByIdAndUpdate`, or `Object.assign`. Explicitly whitelist allowed fields and restrict sensitive fields (`creditLimit`, `creditFrozen`, `isActive`, `role`, `outstandingBalance`) to authorized roles or dedicated transactional services.
- **Webhook Verification & Idempotency:** External webhooks must verify `X-Hub-Signature-256` with `crypto.timingSafeEqual` against raw request bytes (`req.rawBody`) and deduplicate retries via `Idempotency-Key` or provider message IDs.
- **Security Headers & Rate Limiting:** Keep `helmet({ contentSecurityPolicy: false, frameguard: false })` mounted globally and `express-rate-limit` mounted on authentication endpoints.

## 3. Domain State Machines & Data Integrity
- **Order FSM:** Every status mutation on `Order` MUST pass through `assertValidOrderTransition(currentStatus, nextStatus, userRole)` in `backend/utils/orderStateMachine.js`. Never allow arbitrary status jumps or bypass role checks.
- **Atomic Multi-Document Writes:** Operations that mutate `Order`, `Product.stock`, `Retailer.outstandingBalance`, `InventoryTransaction`, or `AuditLog` together must use MongoDB sessions/transactions (or safe atomic conditional `$inc` guards when transactions are unavailable in standalone dev).
- **Offline Sync Idempotency:** Offline orders and collections queued in `localStorage` (web, with dead-letter quarantine) or SQLite v3 (mobile) MUST carry a deterministic UUID `clientSyncId` (and `Idempotency-Key` header) backed by a sparse unique index on the backend so retries never duplicate orders or double-charge retailers.

## 4. Database Performance & Query Hygiene
- **Zero N+1 Queries:** Never run `findOne`/`save` inside `for` loops over order items or retailers. Use MongoDB aggregation pipelines (`$match`, `$group`, `$facet`) and `bulkWrite`.
- **Bounded Pagination:** Every list endpoint (`products`, `retailers`, `orders`, `payments`, `audit-logs`) must enforce `limit <= 200` and indexed server-side filtering instead of loading the entire collection into client memory.

## 5. Frontend & Mobile Standards
- **Title Case Role Consistency:** All role dropdowns, badges, route guards, and conditional checks in `frontend/src/` and `inventory_mobile/lib/` MUST use exact Title Case (`Salesman`, `Warehouse`, `Manager`, `Boss`, `Admin`).
- **No Browser Dialogs:** Never use `window.alert`, `window.confirm`, or `window.prompt`; use in-app modal dialogs and toast notifications.
- **No Orphan Modules:** Delete unused stores, pages, and dependencies immediately; keep `backend/routes/*.js`, `frontend/src/App.jsx`, and `inventory_mobile/lib/` in sync.

## 6. Mandatory Verification Gates
Before completing any change, run and verify:
1. `npm test --workspace=backend`
2. `npm run lint`
3. `npm run build`
4. `flutter analyze` and `flutter test` (whenever `inventory_mobile/` is modified)
