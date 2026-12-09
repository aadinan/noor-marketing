# API Documentation — Noor Marketing ERP

**Base URL:** `http://localhost:3000/api` (overridable via `VITE_API_URL` on web or `--dart-define=API_URL=...` on mobile).  
**Authentication:** Bearer JWT (`Authorization: Bearer <token>`) required on all endpoints unless explicitly marked Public.  
**Canonical Title Case Roles:** `Salesman`, `Warehouse`, `Manager`, `Boss`, `Admin`.  
**Pagination:** All list endpoints clamp `limit <= 200` (`?page=1&limit=100`).

---

## 1. Platform Health, Metrics & Auth

| Method | Endpoint | Access | Notes |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | Liveness + MongoDB readiness (`200 ok` / `503 degraded`). |
| `GET` | `/api/metrics` | `Admin`, `Boss` | Process uptime, memory, request counts, latency p50/p95/p99. |
| `POST` | `/api/auth/login` | Public (rate-limited) | Authenticates active user; returns JWT + user profile. |
| `POST` | `/api/auth/register-admin` | Bootstrap (`x-setup-secret`) | Locked to zero existing Admin/Boss accounts + timing-safe secret. |
| `GET` | `/api/auth/profile` | Any authenticated | Returns authenticated user profile. |

---

## 2. Core ERP Route Modules (`22`)

| Prefix | Module | Key Endpoints & Roles |
| :--- | :--- | :--- |
| `/api/orders` | `orderRoutes.js` | `POST /` (`Salesman`, `Manager`, `Boss`, `Admin` — supports `clientSyncId`, `paymentTerms: Credit\|Ready Cash`); `GET /` (scoped for `Salesman`); `GET /:id`; `PATCH /:id/status` (FSM: `Warehouse`, `Manager`, `Admin`, plus `Delivery Failed` for `Salesman`); `PUT /:id/approve-credit` (`Manager`, `Boss`, `Admin`); `POST /:id/cancel` (atomic restock + ledger reversal); `GET /:id/invoice`; `POST /:id/send-whatsapp`. |
| `/api/products` | `productRoutes.js` | `GET /` (paginated `?keyword=&page=&limit=`); `GET /barcode/:barcode` (SKU/productCode lookup); `GET /reorder-report` (`Manager`, `Boss`, `Admin`); `POST /`, `POST /quick-add`, `PUT /:id`, `PATCH /:id/stock` (role-whitelisted fields). |
| `/api/retailers` | `retailerRoutes.js` | `GET /` (active only by default, `includeInactive=true` for privileged); `GET /dormant`; `GET /:id`; `POST /` (ignores client `creditLimit` for `Salesman`); `PUT /:id`; `PUT /:id/freeze` (`Manager`, `Boss`, `Admin`); `DELETE /:id` (soft-delete with `409` guard on open orders/debt). |
| `/api/collections` | `collectionRoutes.js` | `POST /` (verifies active retailer, supports `clientSyncId` / `Idempotency-Key`); `GET /`; `GET /today`; `GET /eod`; `PUT /:id/approve-discount` (`Manager`, `Boss`, `Admin`). |
| `/api/payments` | `paymentRoutes.js` | `POST /` (atomic via `ledgerService`, verifies active retailer, supports `clientSyncId`); `GET /`; `GET /summary`; `PATCH /:id/status` (strict Payment FSM with cheque-bounce balance reversal). |
| `/api/credit` | `creditRoutes.js` | `POST /request`; `GET /pending`; `PUT /:id/approve`; `PUT /:id/reject`; `GET /aging-report` (`Manager`, `Boss`, `Admin`); `POST /send-reminders` (bounded-concurrency WhatsApp dispatch). |
| `/api/inventory` | `inventoryRoutes.js` | `GET /history/:productId`; `GET /alerts`; `POST /run-analysis`; `POST /exceptions`; `GET /exceptions`; `PUT /exceptions/:id/reconcile` (relative atomic `$inc` discrepancy). |
| `/api/deliveries` | `deliveryRoutes.js` | `GET /` (salesman active); `GET /history`; `GET /all` (`Warehouse`, `Manager`, `Boss`, `Admin`); `PATCH /:id/deliver` (atomic delivery + optional payment settlement). |
| `/api/beats` | `beatRoutes.js` | `GET /today` (nearest-neighbor GPS beat plan); `POST /check-in` (200m Haversine soft-flag audit); `GET /history`. |
| `/api/quotations` | `quotationRoutes.js` | `POST /` (batch `$in` product fetch + 10% margin check); `GET /`; `GET /:id`; `PUT /:id/approve`; `PUT /:id/reject`; `POST /:id/convert` (atomic via `orderService`). |
| `/api/estimates` | `estimateRoutes.js` | `POST /`; `GET /`; `GET /:id`; `PUT /:id/approve`; `POST /:id/convert` (atomic via `orderService`). |
| `/api/project-orders` | `projectOrderRoutes.js` | `POST /`; `GET /`; `GET /:id`; `PUT /:id/approve`; `PUT /:id/reject`; `PUT /:id/dispatch` (atomic via `orderService`). |
| `/api/suppliers` | `supplierRoutes.js` | `POST /` (maps `paymentTerms` → `creditPeriodDays`); `GET /`; `GET /:id`; plus `/purchase-orders/*` aliases mounted before `/:id`. |
| `/api/purchase-orders` | `purchaseOrderRoutes.js` | `POST /`; `GET /`; `GET /:id`; `PUT /:id/status` (strict PO FSM); `PUT /:id/receive` (atomic stock increment); `POST /receive`. |
| `/api/dashboard` | `dashboardRoutes.js` | `GET /boss` (single `$facet` + `days30/60/90/90plus` aging + unified collections); `GET /manager`; `GET /warehouse`; `GET /salesman`; `GET /admin`. |
| `/api/analytics` | `analyticsRoutes.js` | `GET /boss` (unified sales/collections trend); `GET /reorder` (`inventory.restockStatus` & `metrics.reorderPoint` ABC report). |
| `/api/manager` | `managerRoutes.js` | `GET /risky-retailers`; `GET /approvals`. |
| `/api/users` | `userRoutes.js` | `GET /`; `POST /` (never returns password hash); `PUT /:id` (bumps `tokenVersion`); `DELETE /:id` (soft-delete + JWT revocation); `GET /audit-logs` (with field diffs). |
| `/api/notifications` | `notificationRoutes.js` | `GET /` (scoped by `recipientId`/`recipientRole`); `PUT /:id/read` (ownership-checked). |
| `/api/incentives` | `incentiveRoutes.js` | `GET /my`; `GET /all`; `GET /summary`. |
| `/api/integration` | `integrationRoutes.js` | `POST /tally-sync` (`Admin`, `Boss` + `SystemLease` dedup); `POST /whatsapp-webhook` (HMAC-SHA256 `X-Hub-Signature-256` + `SystemLease` dedup). |
