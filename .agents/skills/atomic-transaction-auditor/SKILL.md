---
name: atomic-transaction-auditor
description: Ensure multi-collection ERP writes (order creation, cancellation, stock adjustment, credit updates, and audit logs) execute atomically without partial state corruption.
---

# Atomic Transaction Auditor

Use this skill whenever editing order workflows, inventory deduction/restoration, purchase order receiving, or credit ledger updates.

## Checklist
1. **Identify Multi-Document Writes:** Flag any handler mutating 2+ collections (`Order`, `Product`, `Retailer`, `InventoryTransaction`, `Payment`, `AuditLog`).
2. **Session Transactions:** Wrap coupled writes in `mongoose.startSession()` + `session.withTransaction(...)` with a graceful fallback helper only if running against a non-replica-set standalone dev MongoDB.
3. **Conditional Stock Guards:** When deducting inventory, use atomic filter predicates (`{ _id: productId, stock: { $gte: qty } }`) with `$inc: { stock: -qty }` to prevent negative-stock race conditions under concurrent orders.
4. **Compensation & Rollback:** On order cancellation (`Processing` or `Packed`), verify both product stock and `Retailer.outstandingBalance` are restored atomically and recorded in `InventoryTransaction` + `AuditLog`.
5. **Audit Completeness:** Confirm `AuditLog.create` writes `performedBy`, `action`, `entityType`, `entityId`, and structured `before`/`after` diffs.
