# Noor Marketing — Wholesale Electrical Distribution ERP

Full-stack omnichannel ERP platform for wholesale electrical distribution, combining an **Express 5 + MongoDB 7** backend API, a **React 19 + Vite 7** role-based web portal, and a **Flutter 3.32** offline-first field mobile app.

---

## Architecture Highlights

- **Unified Runtime Port (`3000`):** Express (`backend/server.js`) serves `/api/*` and the compiled Vite SPA (`frontend/dist`) on `0.0.0.0:3000`.
- **Domain Core:** `20` Mongoose schemas, `22` REST route modules (plus `/api/health` and `/api/metrics`), atomic transactional domain services (`orderService.js`, `ledgerService.js`), strict Order/Payment/PO Finite State Machines, ABC inventory analytics, FIFO credit aging, 200m GPS geofenced beat check-ins, inclusive GST invoice generation, and WhatsApp Cloud API integration.
- **Security & Production Hardening:** Exact Title Case RBAC (`Salesman`, `Warehouse`, `Manager`, `Boss`, `Admin`), object-level ownership checks (IDOR/BOLA), per-role field whitelisting, `User.tokenVersion` + `isActive` JWT revocation, strict production `helmet` CSP/frameguard & `CORS_ORIGIN`, `trust proxy`, global & auth rate limiting, HMAC-SHA256 webhook verification, and fail-fast production startup checks.
- **Offline-First Sync:** Deterministic UUID `clientSyncId` + `Idempotency-Key` headers across Web (`localStorage` queue + dead-letter quarantine) and Flutter mobile (SQLite v3 with atomic transactions, paginated catalog sync, and `4xx`/`5xx` classification).
- **Observability & Ops:** Structured JSON logging with `X-Request-Id` correlation IDs, `GET /api/health` readiness, `GET /api/metrics` telemetry, multi-replica MongoDB TTL leases (`SystemLease`), multi-stage `Dockerfile`, `docker-compose.yml`, and backup/restore scripts.

---

## Quick Start

### Prerequisites
- **Node.js:** `22.x` or `24.x` (npm workspaces)
- **MongoDB:** `7.x` (Replica Set required for `NODE_ENV=production`)
- **Flutter SDK:** `3.32.2` (Dart `^3.8.1`) for `inventory_mobile/`

### 1. Install & Configure
```bash
npm ci
cp .env.example .env
# Edit .env with MONGO_URI, JWT_SECRET, COMPANY_GSTIN, CORS_ORIGIN, etc.
```

### 2. Run Locally (Unified Port `3000`)
```bash
npm run dev
# Builds frontend/dist and starts Express on http://localhost:3000
```

### 3. Run Flutter Mobile App
```bash
cd inventory_mobile
flutter pub get
# Default Android emulator URL is http://10.0.2.2:3000/api
flutter run --dart-define=API_URL=http://10.0.2.2:3000/api
```

### 4. Verification & Benchmarks
```bash
npm test --workspace=backend
npm test --workspace=frontend
npm run lint
npm run build
npm run benchmark
cd inventory_mobile && flutter analyze && flutter test
```

---

## Documentation Index
- [Engineering Rules (`AGENTS.md`)](AGENTS.md)
- [System Architecture](docs/SYSTEM_ARCHITECTURE.md)
- [API Documentation](docs/API_DOCUMENTATION.md)
- [Database Schema](docs/database-schema.md)
- [Class Diagram](docs/class-diagram.md)
- [Use-Case Specification](docs/use-case.md)
- [Technical Specification](docs/technical-spec.md)
- [Frontend Guide](docs/FRONTEND_GUIDE.md)
- [Mobile App Guide](docs/MOBILE_APP_GUIDE.md)
- [Operations & Deployment Runbook](docs/OPERATIONS_RUNBOOK.md)
- [Testing & Security Report](docs/TESTING_AND_SECURITY_REPORT.md)
- [Repository File Structure](docs/file-structure.md)
