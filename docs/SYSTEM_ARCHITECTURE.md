# Noor Marketing ERP — System Architecture

> **Version:** 1.0.0 | **Last Updated:** December 2026 | **Verified Against Codebase**

## 1. Overview

Noor Marketing is a full-stack B2B electrical goods distribution ERP system. It manages the complete commercial lifecycle — from field salesman visits, quotations, estimates, and project orders to credit enforcement, warehouse picking/dispatch, and payment collections — across a web administration dashboard and an offline-capable mobile app.

---

## 2. Technology Stack

| Layer | Technology | Version (from `package.json` / `pubspec.yaml`) |
|---|---|---|
| **Backend Runtime & Framework** | Node.js + Express | Express `^5.2.1` |
| **Database & ODM** | MongoDB + Mongoose | Mongoose `^9.1.0` |
| **Scheduled Jobs** | `node-cron` | `^4.2.1` |
| **Web Frontend** | React + Vite | React `^19.2.0`, Vite `^7.2.4` |
| **Web Routing & HTTP** | `react-router-dom` + `axios` | Router `^7.11.0`, Axios `^1.13.2` |
| **Web Styling & Charts** | Tailwind CSS + Recharts | Tailwind `^3.4.17`, Recharts `^3.6.0` |
| **Mobile App** | Flutter (Dart) | Dart SDK `^3.8.1` |
| **Mobile Local DB & State** | `sqflite` + `provider` + `path_provider` | `sqflite ^2.3.0`, `provider ^6.1.1` |
| **Auth & Hashing** | `jsonwebtoken` + `bcryptjs` | JWT `^9.0.3`, bcryptjs `^3.0.3` (12 salt rounds) |

---

## 3. High-Level Architecture

```
┌──────────────────────────────────────────────────────────────────────────┐
│                              CLIENT LAYER                                │
│                                                                          │
│   ┌────────────────────────────────┐   ┌──────────────────────────────┐  │
│   │      React Web Dashboard       │   │      Flutter Mobile App      │  │
│   │   (Vite + Tailwind + Recharts) │   │      (inventory_mobile)      │  │
│   │                                │   │                              │  │
│   │  • Boss / Admin / Manager /    │   │  • Salesman / Warehouse /    │  │
│   │    Warehouse / Salesman views  │   │    Boss mobile dashboards    │  │
│   │  • JWT + user in localStorage  │   │  • SQLite offline queue      │  │
│   │  • Online collection sync      │   │  • dart:io .noor_token file  │  │
│   │  • Approval & pipeline modals  │   │  • Manual SKU lookup         │  │
│   └───────────────┬────────────────┘   └──────────────┬───────────────┘  │
│                   │ HTTP/JSON + Bearer JWT            │ HTTP/JSON + JWT  │
└───────────────────┼───────────────────────────────────┼──────────────────┘
                    │                                   │
┌───────────────────▼───────────────────────────────────▼──────────────────┐
│                     EXPRESS 5 REST API (Port 5000)                       │
│                                                                          │
│   1. cors()                                                              │
│   2. express.json()                                                      │
│   3. middleware/sanitize.js (Express 5-safe NoSQL injection sanitizer)   │
│   4. 21 Route Modules (/api/*) with protect (JWT) & authorize (RBAC)     │
│   5. middleware/errorHandler.js (CastError, 11000, ValidationError, 500) │
│                                                                          │
│   Background / Domain Engines:                                           │
│   • utils/creditEngine.js    — Weekly Sunday 00:00 cron recalculation    │
│   • utils/inventoryEngine.js — ABC velocity classification & ROP alerts  │
└───────────────────────────────────┬──────────────────────────────────────┘
                                    │ Mongoose 9 ODM
┌───────────────────────────────────▼──────────────────────────────────────┐
│                        MONGODB (18 Collections)                          │
│                                                                          │
│  users | products | retailers | orders | collections | payments          │
│  quotations | estimates | projectorders | creditrequests | auditlogs     │
│  suppliers | purchaseorders | deliveries | inventorytransactions         │
│  incentives | notifications | stockexceptions                            │
└────────────────────────────────────────────────────────────────────────────┘
```

---

## 4. Backend Middleware & Request Pipeline

Defined in `backend/server.js`:
1. `cors()` — Enables cross-origin requests from frontend clients.
2. `express.json()` — Parses JSON request bodies.
3. `middleware/sanitize.js` — Custom Express 5-compatible NoSQL injection sanitizer:
   - Strips `$` and `.` keys recursively from `req.body` and `req.params`.
   - Copies sanitized query params onto `req.sanitizedQuery` because `req.query` is a read-only getter in Express 5 (which caused `express-mongo-sanitize` v2.2.0 to throw a `TypeError` on every request).
4. **Route Mounting** — 21 route files under `/api/*`, protected selectively or router-wide with `protect` (JWT verification via `Authorization: Bearer <token>`) and `authorize(...roles)` (case-insensitive RBAC).
5. `middleware/errorHandler.js` — Centralized error handler mapping:
   - `CastError` → `404 Resource not found`
   - Mongo duplicate key (`11000`) → `409 Duplicate field value entered`
   - `ValidationError` → `422` with joined field messages
   - Fallback → `error.statusCode || 500`

---

## 5. Role-Based Access Control (RBAC)

| Role | Access Scope | Web Routes | Mobile Capabilities |
|---|---|---|---|
| **Boss** | Executive analytics, all approvals, user & audit access | `/boss`, `/manager`, `/warehouse`, `/inventory`, `/orders`, `/retailers`, `/quotations`, `/estimates`, `/project-orders`, `/incentives`, `/delivery`, `/eod-report` | `BossDashboard` |
| **Admin** | System administration, user CRUD, audit logs, all operational views | `/admin`, `/boss`, `/manager`, `/warehouse`, all operational pages | Standard dashboard fallback |
| **Manager** | Quotations/estimates/project-order approvals, credit overrides, spot discounts, debt & performance reports | `/manager`, `/warehouse`, `/order-pipeline`, `/purchase-orders/new`, `/retailers`, `/orders`, `/incentives`, `/eod-report` | Standard dashboard fallback |
| **Warehouse** | Inventory management, stock adjustments, stock exceptions, packing/dispatch, purchase orders | `/warehouse`, `/inventory`, `/products/new`, `/order-pipeline`, `/orders`, `/purchase-orders/new`, `/delivery`, `/eod-report` | `WarehouseHome`, `InventoryListScreen`, `BarcodeScannerScreen` (manual SKU) |
| **Salesman** | Field orders, assigned retailers, collections, quotations, estimates, deliveries, personal incentives | `/sales`, `/inventory`, `/collection`, `/quotations`, `/quotations/new`, `/orders/new`, `/orders`, `/retailers`, `/retailers/new`, `/delivery`, `/incentives`, `/project-orders`, `/estimates`, `/eod-report` | `SalesmanHome`, `ShopManagementScreen`, `CartScreen`, `CollectionScreen`, `DeliveryListScreen`, `EodTallyScreen` |

---

## 6. Core Business Engines

### 6.1 Credit Enforcement & Weekly Credit Engine (`backend/utils/creditEngine.js`)
- **Order-time Check:** When a salesman creates an order, if `retailer.outstandingBalance + orderTotal > retailer.creditLimit`, the order is placed in `Pending` status (credit hold) rather than `Processing`, awaiting manager approval (`PUT /api/orders/:id/approve-credit`).
- **Scheduled Cron (`0 0 * * 0` — Sunday 00:00):** Recalculates `creditLimit` for retailers older than 30 days using:
  - **AMV (Average Monthly Volume):** Aggregated from non-cancelled `Order` records over the past 3 months.
  - **Trust Multiplier:** `1.5` (≤7 avg payment days) down to `0.4` (>60 days), plus `+0.1` consistency bonus for 3 active months.
  - **Formula:** `newLimit = ceil(((AMV * 1.5) * multiplier) / 100) * 100`, clamped between ₹5,000 and ₹5,00,000.

### 6.2 Scientific Inventory Engine (`backend/utils/inventoryEngine.js`)
- Triggered via `POST /api/inventory/run-analysis`.
- Computes 30-day moving average daily sales (`dailySales`) per product.
- **ABC Classification:** `A` (≥1.0/day), `B` (≥0.3/day), `C` (>0/day), `Dead` (0/day).
- **Dynamic Reorder Point (ROP):** `ceil((dailySales * leadTimeDays) + safetyStock)`.
- Automatically flags `restockStatus` as `LOW` or `OVERSTOCK` and returns urgent alerts.

### 6.3 Spot Discount & Audit Trail
- Collections with `discountAsked <= 50` are auto-approved and immediately reduce the retailer's balance.
- Collections with `discountAsked > 50` enter `Pending_Approval`, notify managers, and require `PUT /api/collections/:id/approve-discount`, which records an entry in `AuditLog`.
