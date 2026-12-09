# Noor Marketing ERP — Operations, Deployment & Incident Runbook

## 1. Runtime & Environment Requirements

- **Node.js:** `22.x` or `24.x` (unified npm workspace lockfile at repository root).
- **MongoDB:** `7.x` **Replica Set** (required in `NODE_ENV=production` for ACID multi-document financial and inventory transactions).
- **Unified Port:** `3000` (Express serves `/api/*` and the built Vite SPA from `frontend/dist`).
- **Required Production Environment Variables** (fail-fast validated at startup in `backend/server.js`):
  - `NODE_ENV=production`
  - `MONGO_URI` (must include `?replicaSet=...` or MongoDB Atlas SRV URI)
  - `JWT_SECRET` (minimum 32 random bytes; never committed to git)
  - `CORS_ORIGIN` (comma-separated allowed origins, e.g. `https://erp.noormarketing.in`)
  - `COMPANY_GSTIN` (15-character valid Indian GSTIN)
  - `SETUP_SECRET_TOKEN` (one-time secret for bootstrapping the first Admin account via `POST /api/auth/register-admin`)
  - `WHATSAPP_APP_SECRET` (required for HMAC-SHA256 verification on `POST /api/integration/whatsapp-webhook`)

See [`.env.example`](file:///c:/Users/moosa/noor-marketing/.env.example) for all optional settings (`AUTH_RATE_LIMIT_MAX`, `API_RATE_LIMIT_MAX`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_API_VERSION`, `COMPANY_PHONE`, `COMPANY_ADDRESS`).

---

## 2. Deployment (Docker & Bare Metal)

### Docker Compose (Single-Host with MongoDB Replica Set)
```bash
export JWT_SECRET="$(openssl rand -hex 32)"
export CORS_ORIGIN="https://erp.noormarketing.in"
export COMPANY_GSTIN="YOUR_15_CHAR_GSTIN"
docker compose up -d --build
```

### Bare-Metal / PaaS
```bash
npm ci
npm run build
NODE_ENV=production npm start
```

### Mobile Release Build (Flutter 3.32.2)
```bash
cd inventory_mobile
flutter analyze
flutter test
flutter build appbundle --release --dart-define=API_URL=https://erp.noormarketing.in/api
```
> `AppConfig.validate()` enforces HTTPS on release builds (`kReleaseMode`) and aborts if `API_URL` uses cleartext `http://`.

---

## 3. Observability, Health & Alerting

| Endpoint | Auth | Purpose |
| :--- | :--- | :--- |
| `GET /api/health` | Public (exempt from rate limit) | Liveness + MongoDB readiness (`200 ok` when connected, `503 degraded` when DB offline). |
| `GET /api/metrics` | `Admin`, `Boss` JWT | Process uptime, memory RSS/heap, request totals, 2xx/4xx/5xx counts, p50/p95/p99 latency. |

- **Structured JSON Logs:** All HTTP access logs and errors emit newline-delimited JSON to `stdout`/`stderr` via `backend/utils/logger.js` with `requestId` (`X-Request-Id` header) and automatic secret/password redaction.
- **Recommended Alert Thresholds:**
  - `/api/health` returns `503` for `> 30s` → Page on-call (MongoDB connectivity outage).
  - `5xx` error rate `> 1%` over 5 minutes → Investigate `level="error"` logs by `requestId`.
  - `p95` HTTP latency `> 500ms` sustained for 5 minutes → Inspect MongoDB slow query profiler and `GET /api/metrics`.
  - Heap RSS `> 80%` of container memory limit → Restart replica cleanly (`SIGTERM` drains HTTP connections and closes MongoDB cleanly).

---

## 4. Backup, Restore & Disaster Recovery

- **Daily Automated Backup (Cron / CI):**
  ```bash
  MONGO_URI="mongodb+srv://..." BACKUP_DIR="/var/backups/noor-erp" RETENTION_DAYS=14 ./backend/scripts/backup-mongo.sh
  ```
- **Restore Drill (Staging Verification Recommended Monthly):**
  ```bash
  MONGO_URI="mongodb://staging-host:27017/noor_erp_drill" ./backend/scripts/restore-mongo.sh /var/backups/noor-erp/noor-erp-YYYYMMDDT000000Z.archive.gz --confirm
  ```
- **RPO / RTO Targets:** RPO ≤ 24 hours (or ≤ 5 minutes with MongoDB Atlas continuous PITR), RTO ≤ 30 minutes.

---

## 5. Rollback Procedure

1. Identify the last known-good commit SHA or container image tag.
2. Redeploy the previous image/tag (`docker compose up -d` or PaaS rollback).
3. Verify `GET /api/health` returns `200` and smoke-test `/api/auth/login`, `/api/orders`, and `/api/products`.
4. If a schema/data incident occurred, stop writes, take an emergency snapshot with `backup-mongo.sh`, and restore the last verified archive using `restore-mongo.sh`.

---

## 6. Third-Party Live Integration Verification Checklist (`F-37`)

Before enabling live external integrations in production:
1. **Meta WhatsApp Cloud API:**
   - Configure `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_API_VERSION`, and `WHATSAPP_APP_SECRET`.
   - Verify webhook URL `POST /api/integration/whatsapp-webhook` delivers valid `X-Hub-Signature-256` HMAC signatures and duplicate webhook replays return `{ duplicate: true }` via `SystemLease`.
   - Send a live test reminder from `Credit Aging` to an internal test phone number and verify delivery receipts.
2. **Tally ERP 9 Integration:**
   - `POST /api/integration/tally-sync` is currently an idempotent stub (`202 Accepted` with `SystemLease` replay deduplication). Connect the target Tally XML/HTTP connector before enabling automated ledger export.
