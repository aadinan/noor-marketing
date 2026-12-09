# Testing & Security Report — Noor Marketing ERP

*Updated after controlled remediation Milestones M0–M5.*

---

## 1. Security Posture Summary (OWASP Top 10 / API Top 10)

| Control Area | Status | Implementation Evidence |
| :--- | :--- | :--- |
| **RBAC & Object Ownership (API1/A01)** | Hardened | Every `/api/*` route (except `/api/health`, `/api/auth/login`, HMAC `/api/integration/whatsapp-webhook`) applies `protect` + Title Case `authorize(...)`. `Salesman` ownership scoping enforced on orders, invoices, WhatsApp sends, quotes, estimates, project orders, deliveries, retailers, and notifications. |
| **Mass Assignment & Schema Bounds (API3)** | Hardened | Per-role field whitelists in `productController` and `retailerController`; `User.password` uses `select: false` and is omitted on `POST /api/users`; `min: 0` schema constraints on prices, stock, and payment totals. |
| **Auth, Session Revocation & Bootstrap (A07)** | Hardened | `User.isActive` and `User.tokenVersion` validated on every `protect` call; `DELETE /api/users/:id` soft-deletes and bumps `tokenVersion`; `/api/auth/register-admin` locked by timing-safe `SETUP_SECRET_TOKEN` + zero existing Admin/Boss accounts; global `401` interceptors on web and mobile. |
| **Network, Headers & Webhooks (A05/A08)** | Hardened | `app.set('trust proxy', 1)`, strict production `helmet` CSP/frameguard, mandatory `CORS_ORIGIN` in production, global + auth rate limiters, HMAC-SHA256 `timingSafeEqual` WhatsApp verification, and MongoDB TTL `SystemLease` replay deduplication. |
| **Production Outage Safety (A09)** | Hardened | `errorHandler.js` and `server.js` return HTTP `503` (never demo `200 []`) when MongoDB is offline in production; fail-fast startup validation for `MONGO_URI`, `JWT_SECRET`, `CORS_ORIGIN`, `COMPANY_GSTIN`; structured JSON logs with secret redaction and `X-Request-Id`. |
| **Dependency Vulnerabilities (A06)** | Verified Clean | `npm audit --omit=dev --audit-level=high` integrated into CI (0 high/critical production advisories). |

---

## 2. Automated Verification Suites

| Workspace | Command | Scope |
| :--- | :--- | :--- |
| **Backend** | `npm test --workspace=backend` | Auth & bootstrap locks, M0 RBAC/IDOR/mass-assignment, M1 Order/Payment/PO FSM & financial ledgers, M2 barcode & offline sync contracts, M3 pagination/N+1/soft-deletes/leases, M4 errorHandler & controller coverage, M5 observability & metrics, Phase 2 & Phase 4 engines. |
| **Frontend** | `npm test --workspace=frontend` | Offline queue UUID/dedup/4xx-quarantine/5xx-retry tests, Axios timeout/401 invariants, ProtectedRoute & ProductFinder contract guards. |
| **Frontend Lint & Build** | `npm run lint` & `npm run build` | ESLint 9 (`0` errors) and Vite 7 production bundle verification. |
| **Mobile (Flutter)** | `flutter analyze` & `flutter test` | Static analysis (`0` issues), `MockClient` multi-page offline sync & cache-preservation tests, `Retailer.creditFrozen` serialization tests, real `InventoryApp` & `CartScreen` widget tests. |
| **Performance Baseline** | `npm run benchmark` | Loopback concurrency harness (`backend/scripts/load-baseline.js`): `200` reqs @ `20` concurrency → ~`610 req/s`, `p95 < 90ms`, `0` network errors. |

---

## 3. Remaining External / Staging Verification Items
- Live Meta WhatsApp Cloud API delivery & template approval (`docs/OPERATIONS_RUNBOOK.md §6`).
- Signed Android release AAB/APK build with production keystore (`--dart-define=API_URL=https://...`).
- Staging MongoDB Replica Set load test and monthly backup/restore drill (`backup-mongo.sh` / `restore-mongo.sh`).
