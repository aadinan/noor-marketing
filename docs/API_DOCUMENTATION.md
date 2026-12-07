# Noor Marketing ERP — API Documentation

> **Base URL (Web / Local):** `http://localhost:5000/api`  
> **Base URL (Android Emulator):** `http://10.0.2.2:5000/api`  
> **Auth Header:** `Authorization: Bearer <JWT_TOKEN>`  
> **Note:** This document reflects the exact routes mounted in `backend/server.js` and `backend/routes/*.js`.

---

## Error Format

All errors are formatted by `backend/middleware/errorHandler.js`:
```json
{
  "success": false,
  "message": "Human-readable error description"
}
```

| HTTP Status | Cause |
|---|---|
| `400` | Bad request / missing required parameters |
| `401` | Missing, invalid, or expired JWT token |
| `403` | Authenticated user's role is not in `authorize(...)` |
| `404` | Resource not found / Mongoose `CastError` |
| `409` | Mongoose duplicate key (`11000`) |
| `422` | Mongoose `ValidationError` |
| `500` | Unhandled server error |

---

## 1. Authentication (`/api/auth`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `POST` | `/api/auth/login` | Public | Authenticate with `{ username, password }`; returns flat `{ _id, username, role, token }` |
| `POST` | `/api/auth/register` | `Admin` | Create a new user account |
| `POST` | `/api/auth/register-admin` | Public | Bootstrap an Admin user |
| `GET` | `/api/auth/profile` | Authenticated | Get currently logged-in user's profile (`req.user`) |

---

## 2. Users & Audit Logs (`/api/users`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/users` | `Admin`, `Boss` | List all system users |
| `POST` | `/api/users` | `Admin`, `Boss` | Create a user |
| `PUT` | `/api/users/:id` | `Admin`, `Boss` | Update user details/role |
| `DELETE` | `/api/users/:id` | `Admin`, `Boss` | Delete a user |
| `GET` | `/api/users/audit-logs` | `Admin`, `Boss` | Retrieve `AuditLog` entries |

---

## 3. Products (`/api/products`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/products` | Authenticated | List/search products (supports query filters & pagination) |
| `GET` | `/api/products/reorder-report` | `Manager`, `Boss`, `Admin` | Products at or below reorder threshold |
| `POST` | `/api/products` | `Warehouse`, `Manager`, `Boss`, `Admin` | Create full product record |
| `POST` | `/api/products/quick-add` | `Warehouse`, `Manager`, `Boss`, `Admin` | Quick-add minimal product |
| `PUT` | `/api/products/:id` | `Admin`, `Warehouse`, `Manager` | Update product details |
| `PATCH` | `/api/products/:id/stock` | `Admin`, `Warehouse`, `Manager` | Adjust stock & log `InventoryTransaction` |

---

## 4. Inventory (`/api/inventory`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/inventory/history/:productId` | Authenticated | Stock transaction ledger for a product |
| `GET` | `/api/inventory/alerts` | Authenticated | Low-stock / restock alerts |
| `POST` | `/api/inventory/run-analysis` | `Admin`, `Boss`, `Manager`, `Warehouse` | Run ABC velocity & dynamic ROP analysis (`inventoryEngine.js`) |
| `POST` | `/api/inventory/exceptions` | `Warehouse`, `Manager`, `Admin`, `Boss` | Report physical vs. system stock discrepancy (`StockException`) |

---

## 5. Retailers (`/api/retailers`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/retailers` | Authenticated | List retailers (scoped for Salesman) |
| `GET` | `/api/retailers/dormant` | Authenticated | List dormant/inactive retailers |
| `GET` | `/api/retailers/:id` | Authenticated | Get single retailer profile |
| `POST` | `/api/retailers` | Authenticated | Register a new retailer/shop |
| `POST` | `/api/retailers/quick-add` | Authenticated | Minimal quick-add for a retailer |
| `PUT` | `/api/retailers/:id` | Authenticated | Update retailer details |
| `DELETE` | `/api/retailers/:id` | Authenticated | Delete a retailer |
| `PUT` | `/api/retailers/:id/freeze` | Authenticated | Freeze or unfreeze retailer credit |

---

## 6. Orders (`/api/orders`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/orders` | Authenticated | List orders (scoped by role) |
| `GET` | `/api/orders/:id` | Authenticated | Get single order details |
| `POST` | `/api/orders` | Authenticated | Create order; auto-holds as `Pending` if over credit limit |
| `PUT` | `/api/orders/:id/approve-credit` | `Manager`, `Boss` | Override credit hold and approve order |
| `PATCH` | `/api/orders/:id/status` | Authenticated | Update order status (`Processing`, `Packed`, `Dispatched`, `Delivered`) |
| `POST` | `/api/orders/:id/cancel` | `Manager`, `Boss`, `Admin` | Cancel order |

---

## 7. Collections (`/api/collections`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/collections` | Authenticated | List collections (Boss/Admin/Manager see all; Salesman sees own) |
| `GET` | `/api/collections/today` | Authenticated | Get today's collections |
| `GET` | `/api/collections/eod-report` | Authenticated | End-of-day collection tally report |
| `POST` | `/api/collections` | Authenticated | Record payment collection (spot discount > ₹50 triggers approval) |
| `PUT` | `/api/collections/:id/approve-discount` | `Manager`, `Boss` | Approve pending spot discount & log `AuditLog` |

---

## 8. Payments (`/api/payments`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/payments` | Authenticated | List payment records |
| `GET` | `/api/payments/eod-report` | Authenticated | End-of-day payments summary |
| `POST` | `/api/payments` | Authenticated | Record a payment |
| `PATCH` | `/api/payments/:id/status` | `Admin`, `Boss`, `Manager` | Update payment status (`COLLECTED`, `VERIFIED`, `DISPUTED`) |

---

## 9. Quotations (`/api/quotations`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/quotations` | Authenticated | List quotations |
| `GET` | `/api/quotations/:id` | Authenticated | Get quotation details |
| `POST` | `/api/quotations` | Authenticated | Create quotation (low-margin quotes require approval) |
| `PUT` | `/api/quotations/:id/approve` | `Admin`, `Boss`, `Manager` | Approve low-margin quotation |
| `PUT` | `/api/quotations/:id/reject` | `Admin`, `Boss`, `Manager` | Reject quotation |
| `POST` | `/api/quotations/:id/convert` | Authenticated | Convert approved quotation into an `Order` |

---

## 10. Estimates (`/api/estimates`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/estimates` | Authenticated | List estimates |
| `GET` | `/api/estimates/:id` | Authenticated | Get single estimate |
| `POST` | `/api/estimates` | Authenticated | Create bulk estimate |
| `PUT` | `/api/estimates/:id/approve` | `Manager`, `Boss`, `Admin` | Approve estimate |
| `PUT` | `/api/estimates/:id/reject` | `Manager`, `Boss`, `Admin` | Reject estimate |
| `POST` | `/api/estimates/:id/convert` | Authenticated | Convert estimate to an `Order` |

---

## 11. Project Orders (`/api/project-orders`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/project-orders` | Authenticated | List project/contractor orders |
| `GET` | `/api/project-orders/:id` | Authenticated | Get single project order |
| `POST` | `/api/project-orders` | Authenticated | Create project quotation |
| `PUT` | `/api/project-orders/:id/approve` | `Manager`, `Boss`, `Admin` | Approve project order |
| `PUT` | `/api/project-orders/:id/reject` | `Manager`, `Boss`, `Admin` | Reject project order |
| `POST` | `/api/project-orders/:id/convert` | Authenticated | Convert project quotation to active order |

---

## 12. Credit Requests (`/api/credit`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `POST` | `/api/credit/request` | Authenticated | Request a retailer credit limit increase |
| `GET` | `/api/credit/pending` | `Admin`, `Boss`, `Manager` | List pending credit limit requests |
| `PUT` | `/api/credit/:id/approve` | `Admin`, `Boss`, `Manager` | Approve credit limit increase |
| `PUT` | `/api/credit/:id/reject` | `Admin`, `Boss`, `Manager` | Reject credit limit increase |

---

## 13. Dashboards (`/api/dashboard`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/dashboard/boss` | `Boss`, `Admin` | Revenue, collections, brand stats, 7-day trend, aging ledger |
| `GET` | `/api/dashboard/admin` | `Admin` | System administration metrics |
| `GET` | `/api/dashboard/manager` | `Manager`, `Admin`, `Boss` | Pending quotations, credit requests, approvals, spot discounts |
| `GET` | `/api/dashboard/warehouse` | `Warehouse`, `Admin`, `Boss` | Warehouse pick/pack queue |
| `GET` | `/api/dashboard/salesman` | `Salesman` | Salesman daily orders and collections |

---

## 14. Manager Operations (`/api/manager`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/manager/performance` | `Admin`, `Manager` | Salesmen performance metrics |
| `PUT` | `/api/manager/order-status/:id` | `Admin`, `Manager`, `Warehouse` | Update order status |
| `PUT` | `/api/manager/reassign-retailer/:id` | `Admin`, `Manager` | Reassign retailer to another salesman |
| `GET` | `/api/manager/debt-report` | `Admin`, `Manager` | Outstanding debt aging report |

---

## 15. Analytics (`/api/analytics`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/analytics/boss` | `Boss`, `Admin` | Executive analytics data |
| `GET` | `/api/analytics/reorder` | `Manager`, `Boss`, `Admin` | Inventory reorder analytics |

---

## 16. Suppliers & Supplier POs (`/api/suppliers`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/suppliers` | Authenticated | List suppliers |
| `GET` | `/api/suppliers/:id` | Authenticated | Get supplier details |
| `POST` | `/api/suppliers` | `Admin`, `Boss`, `Manager` | Create supplier |
| `GET` | `/api/suppliers/purchase-orders` | `Admin`, `Boss`, `Manager`, `Warehouse` | List supplier POs |
| `GET` | `/api/suppliers/purchase-orders/:id` | `Admin`, `Boss`, `Manager`, `Warehouse` | Get single PO |
| `POST` | `/api/suppliers/purchase-orders` | `Admin`, `Boss`, `Manager`, `Warehouse` | Create supplier PO |
| `PUT` | `/api/suppliers/purchase-orders/:id/status` | `Admin`, `Boss`, `Manager`, `Warehouse` | Update PO status |
| `POST` | `/api/suppliers/purchase-orders/receive` | `Admin`, `Boss`, `Manager`, `Warehouse` | Receive stock against PO |

---

## 17. Purchase Orders (`/api/purchase-orders`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/purchase-orders` | `Admin`, `Boss`, `Manager`, `Warehouse` | List purchase orders |
| `POST` | `/api/purchase-orders` | `Admin`, `Boss`, `Manager`, `Warehouse` | Create purchase order |
| `PUT` | `/api/purchase-orders/:id/receive` | `Admin`, `Boss`, `Manager`, `Warehouse` | Mark PO received and increment stock |

---

## 18. Deliveries (`/api/deliveries`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/deliveries` | Authenticated | Get active delivery queue for current user |
| `GET` | `/api/deliveries/all` | `Manager`, `Boss`, `Admin` | List all deliveries |
| `GET` | `/api/deliveries/history` | Authenticated | Past completed deliveries |
| `PATCH` | `/api/deliveries/:id/deliver` | Authenticated | Mark delivery as delivered |

---

## 19. Incentives (`/api/incentives`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/incentives/me` | Authenticated | Logged-in salesman's incentives |
| `GET` | `/api/incentives/all` | `Manager`, `Boss`, `Admin` | All salesman incentives |
| `GET` | `/api/incentives/summary` | `Manager`, `Boss`, `Admin` | Aggregated incentive summary |

---

## 20. Notifications (`/api/notifications`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/notifications` | Authenticated | Get notifications for user/role |
| `GET` | `/api/notifications/unread-count` | Authenticated | Get unread notification count |
| `PATCH` | `/api/notifications/:id/read` | Authenticated | Mark single notification read |
| `PATCH` | `/api/notifications/mark-all-read` | Authenticated | Mark all notifications read |

---

## 21. External Integrations (`/api/integration`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `POST` | `/api/integration/tally-sync` | `Admin`, `Boss` | Sync data with Tally ERP 9 |
| `POST` | `/api/integration/whatsapp-webhook` | Authenticated/Webhook | Handle WhatsApp webhook events |
