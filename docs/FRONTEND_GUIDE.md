# Frontend Guide — React 19 + Vite 7 Web Portal

## Architecture & Conventions
- **Stack:** React `19.2`, React Router `7.11`, Tailwind CSS `3.4`, Axios `1.13`, Recharts `3.6`, Lucide icons, Vite `7.2`.
- **API Base URL (`src/api/axios.js`):** Defaults to `import.meta.env.VITE_API_URL || '/api'` (served on unified Port `3000` in production/dev), enforces `timeout: 15000`, injects `Authorization: Bearer <token>`, and handles global `401` responses by clearing `token`/`user` and redirecting to `/`.
- **Route Guards (`src/components/ProtectedRoute.jsx`):** Verifies both `token` and safely parsed `user` JSON in `localStorage` and enforces exact Title Case role arrays (`Salesman`, `Warehouse`, `Manager`, `Boss`, `Admin`).
- **No Browser Dialogs:** All confirmations and notifications use [ConfirmDialog.jsx](../frontend/src/components/ConfirmDialog.jsx) and `react-toastify`.
- **Offline Collection Queue (`src/utils/offlineSync.js`):** Stores pending entries in `localStorage` (`offlineCollections`) with RFC 4122 v4 `clientSyncId`, prevents concurrent overlapping flushes via mutex, preserves retryable network/`408`/`429`/`5xx` items, and quarantines permanent `4xx` errors into `offlineCollectionsDeadLetter`.

## Key Pages (`26` in `frontend/src/pages/`)
- **Dashboards:** `AdminDashboard`, `BossDashboard`, `ManagerDashboard`, `WarehouseDashboard`, `WarehouseHome`, `SalesmanHome`.
- **Orders & Fulfilment:** `NewOrder`, `OrderList`, `OrderPipeline` (`Warehouse`, `Manager`, `Admin`), `DeliveryList`, `QuotationList`, `CreateQuotation`, `EstimateList`, `ProjectSalesPage`.
- **Finance & Retailers:** `RetailerList`, `AddRetailer`, `ShopProfile`, `CollectionForm`, `CreditAgingPage`, `EODReport`, `IncentivePage`, `BeatPlanner`.
- **Inventory & Procurement:** `AddProduct`, `SupplierManager`, `PurchaseOrderForm`.
- **Auth:** `Login`.

## Commands
```bash
npm run lint
npm test --workspace=frontend
npm run build
```
