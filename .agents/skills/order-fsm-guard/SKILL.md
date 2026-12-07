---
name: order-fsm-guard
description: Enforce valid Order.status transitions and role permissions via backend/utils/orderStateMachine.js across all order, warehouse, delivery, and manager endpoints.
---

# Order FSM Guard

Use this skill whenever adding or modifying any endpoint, service, or UI action that changes `Order.status`.

## Canonical State Graph
- `Pending` -> `Processing` (`Manager`, `Boss`, `Admin`) | `Cancelled` (`Salesman`, `Manager`, `Boss`, `Admin`)
- `Processing` -> `Packed` (`Warehouse`, `Manager`, `Boss`, `Admin`) | `Cancelled` (`Manager`, `Boss`, `Admin`)
- `Packed` -> `Out for Delivery` (`Warehouse`, `Manager`, `Boss`, `Admin`) | `Cancelled` (`Manager`, `Boss`, `Admin`)
- `Out for Delivery` -> `Delivered` (`Warehouse`, `Salesman`, `Manager`, `Boss`, `Admin`) | `Cancelled` (`Manager`, `Boss`, `Admin`)
- `Delivered` -> *(terminal)*
- `Cancelled` -> *(terminal)*

## Checklist
1. **Single Source of Truth:** Always call `assertValidOrderTransition(order.status, nextStatus, req.user.role)` from `backend/utils/orderStateMachine.js`.
2. **Error Codes:** Invalid state jumps return HTTP `400`; unauthorized role transitions return HTTP `403`.
3. **Side-Effect Alignment:** Confirm stock deduction, credit exposure updates, delivery payment recording, and cancellation rollbacks trigger only on the exact transition that enters/exits those states.
4. **Unit Coverage:** Whenever adding a status or role transition, add positive and negative assertions to `backend/test/security-rbac.test.js`.
