# Noor Marketing ERP — Web Frontend Guide

> **Location:** `/frontend` | **Stack:** React `^19.2.0`, Vite `^7.2.4`, Tailwind CSS `^3.4.17`, React Router `^7.11.0`, Axios `^1.13.2`, Recharts `^3.6.0`

---

## 1. Setup & Commands

```powershell
cd frontend
npm install
npm run dev      # Vite dev server (http://localhost:5173)
npm run build    # Production bundle (dist/)
npm run lint     # ESLint check
npm run preview  # Preview production build locally
```

---

## 2. Authentication & API Integration

- **HTTP Client (`src/api/axios.js`):** Pre-configured Axios instance targeting `http://localhost:5000/api`. A request interceptor reads `localStorage.getItem('token')` and attaches `Authorization: Bearer <token>` on every request.
- **Route Guard (`src/components/ProtectedRoute.jsx`):** Reads `JSON.parse(localStorage.getItem('user'))` and performs a **case-insensitive** check against `allowedRoles`. Unauthenticated or unauthorized users are redirected to `/`.
- **Legacy Store Note:** `src/store/authStore.js` references `zustand`, which is not installed in `package.json` and is not imported anywhere in `src/`. Authentication state is managed directly via `localStorage` (`token` and `user`).
- **Offline Collection Sync (`src/App.jsx`):** Listens to the browser `online` event. When connectivity returns, any queued records in `localStorage.getItem('offlineCollections')` are POSTed to `/api/collections` and cleared.

---

## 3. Application Routes (`src/App.jsx`)

| Path | Component | Allowed Roles |
|---|---|---|
| `/` | `Login` | Public |
| `/boss` | `BossDashboard` | `Boss`, `Admin` |
| `/admin` | `AdminDashboard` | `Admin` |
| `/manager` | `ManagerDashboard` | `Manager`, `Boss`, `Admin` |
| `/sales` | `SalesmanHome` | `Salesman` |
| `/warehouse` | `WarehouseDashboard` | `Warehouse`, `Boss`, `Manager`, `Admin` |
| `/inventory` | `WarehouseHome` | `Warehouse`, `Boss`, `Manager`, `Salesman`, `Admin` |
| `/products/new` | `AddProduct` | `Warehouse`, `Boss`, `Manager`, `Admin` |
| `/collection` | `CollectionForm` | `Salesman`, `Admin`, `Manager`, `Boss` |
| `/quotations` | `EstimateList` | `Salesman`, `Manager`, `Boss`, `Admin` |
| `/quotations/new` | `CreateQuotation` | `Salesman`, `Manager`, `Boss` |
| `/orders/new` | `NewOrder` | `Salesman`, `Boss`, `Manager`, `Admin` |
| `/orders` | `OrderList` | `Salesman`, `Boss`, `Manager`, `Warehouse`, `Admin` |
| `/order-pipeline` | `OrderPipeline` | `Manager`, `Boss`, `Admin`, `Warehouse` |
| `/retailers` | `RetailerList` | `Salesman`, `Manager`, `Boss`, `Admin` |
| `/retailers/new` | `AddRetailer` | `Salesman`, `Manager`, `Boss`, `Admin` |
| `/retailers/:id` | `ShopProfile` | `Salesman`, `Manager`, `Boss`, `Admin` |
| `/eod-report` | `EODReport` | `Salesman`, `Manager`, `Boss`, `Admin`, `Warehouse` |
| `/delivery` | `DeliveryList` | `Salesman`, `Manager`, `Boss`, `Admin`, `Warehouse` |
| `/incentives` | `IncentivePage` | `Salesman`, `Manager`, `Boss`, `Admin` |
| `/project-orders` | `ProjectSalesPage` | `Salesman`, `Manager`, `Boss`, `Admin` |
| `/estimates` | `EstimateList` | `Salesman`, `Manager`, `Boss`, `Admin` |
| `/purchase-orders/new` | `PurchaseOrderForm` | `Manager`, `Boss`, `Admin`, `Warehouse` |

> **Note:** Two additional pages exist in `src/pages/` (`Dashboard.jsx`, `QuotationList.jsx`, `SupplierManager.jsx`) and are available for direct routing or sub-views.

---

## 4. Reusable Components (`src/components/`)

| Component | Purpose |
|---|---|
| `layout/AppLayout.jsx` | Shared dashboard shell and navigation wrapper |
| `Navbar.jsx` | Top navigation bar with role-appropriate links and logout |
| `ProtectedRoute.jsx` | JWT/role route guard |
| `LoadingSpinner.jsx` | Standard loading indicator |
| `AddProductModal.jsx` | Inline quick-add product modal |
| `AddShopModal.jsx` | Inline quick-add retailer modal |
| `ApprovalCard.jsx` | Manager approval card for pending orders/credits/discounts |
| `CreditStatusBanner.jsx` | Visual credit-limit warning banner |
| `ManagerPINModal.jsx` | Elevated-privilege PIN verification modal |
| `PaymentSuccess.jsx` | Payment confirmation view |
| `ProductFinder.jsx` | Fuzzy product search (`fuse.js`) |
| `QuotationCard.jsx` | Quotation summary card |

---

## 5. Utilities

- `src/utils/receiptHelper.js` — `generateWhatsAppReceipt(retailerName, amount, balance, transactionId)` formats an Indian-locale payment receipt string and returns it URL-encoded for WhatsApp sharing.
