# Noor Marketing ERP — Backend API

Node.js (`22.x`/`24.x`) + Express `5.x` + Mongoose `9.x` REST API powering the Web Portal and Flutter Mobile App.

## Key Characteristics
- **Unified Port:** `process.env.PORT || 3000` (binds `0.0.0.0`, serves `/api/*` and `frontend/dist`).
- **Models (`20`):** `AuditLog`, `BeatCheckIn`, `Collection`, `CreditRequest`, `Delivery`, `Estimate`, `Incentive`, `InventoryTransaction`, `Notification`, `Order`, `Payment`, `Product`, `ProjectOrder`, `PurchaseOrder`, `Quotation`, `Retailer`, `StockException`, `Supplier`, `SystemLease`, `User`.
- **Route Modules (`22`):** `analytics`, `auth`, `beats`, `collections`, `credit`, `dashboard`, `deliveries`, `estimates`, `incentives`, `integration`, `inventory`, `manager`, `notifications`, `orders`, `payments`, `products`, `project-orders`, `purchase-orders`, `quotations`, `retailers`, `suppliers`, `users` — plus `GET /api/health` and `GET /api/metrics`.
- **Domain Services (`2`):** `backend/services/orderService.js` (atomic order lifecycle, inventory deduction/restock, delivery completion) and `backend/services/ledgerService.js` (unified `Payment` + `Collection` inflows, cheque bounce FSM, retailer balance updates).
- **Multi-Replica Readiness:** `SystemLease` MongoDB TTL collection coordinates webhook/Tally idempotency and weekly credit engine cron leases (`backend/utils/distributedStore.js`).

## Commands
```bash
# Run from repo root
npm test --workspace=backend
npm run benchmark
node backend/server.js
```

See [`../.env.example`](../.env.example), [`../docs/API_DOCUMENTATION.md`](../docs/API_DOCUMENTATION.md), and [`../docs/OPERATIONS_RUNBOOK.md`](../docs/OPERATIONS_RUNBOOK.md).
