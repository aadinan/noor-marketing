# Technical Specification — Noor Marketing ERP

## 1. Platform Stack
- **Backend:** Node.js `22.x`/`24.x`, Express `5.x`, Mongoose `9.x`, MongoDB `7.x` Replica Set.
- **Web Frontend:** React `19.x`, Vite `7.x`, Tailwind CSS `3.4`, React Router `7.x`, Axios `1.13`.
- **Mobile Client:** Flutter `3.32.2` (Dart `^3.8.1`), SQLite (`sqflite` v3), `provider`, `http`.

## 2. Core Business Invariants
1. **Order State Machine (`backend/utils/orderStateMachine.js`):**
   - `Pending` → `Processing` (via `/approve-credit` only) | `Cancelled` (via `/cancel` only)
   - `Processing` → `Packed` | `Cancelled`
   - `Packed` → `Out for Delivery` | `Cancelled`
   - `Out for Delivery` → `Delivered` | `Delivery Failed` | `Cancelled`
   - `Delivery Failed` → `Out for Delivery` (re-dispatch) | `Cancelled` (atomic restock + balance reversal)
   - `Delivered`, `Cancelled` are terminal states.
   - `Boss` is excluded from warehouse pipeline transitions (`Processing → Packed → Out for Delivery`); `Manager` holds override authority across approvals and pipeline steps.
2. **Credit & Ledger Integrity (`orderService.js`, `ledgerService.js`):**
   - `creditFrozen === true` blocks all new orders.
   - `paymentTerms === 'Ready Cash'` bypasses `creditLimit` (when not frozen) and routes straight to `Processing`.
   - `Credit` orders exceeding `creditLimit` enter `Pending` hold without reserving stock or incrementing debt until explicitly approved via `PUT /api/orders/:id/approve-credit`.
   - Cheque bounce (`Payment.status -> BOUNCED`) atomically reverses the retailer's `outstandingBalance` via strict Payment FSM.
3. **Geofencing (`geofence.js`):**
   - 200m Haversine threshold is enforced as a non-blocking audit soft-flag (`geofenceVerified: true|false`).
4. **Offline Idempotency:**
   - All offline orders and collections carry RFC 4122 v4 `clientSyncId` + `Idempotency-Key` header backed by MongoDB sparse unique indexes.
5. **Soft Deletes & Bounded Queries:**
   - User and retailer deletions deactivate records (`isActive: false`) while preserving historical order/ledger referential integrity.
   - All list endpoints enforce `limit <= 200` pagination.
