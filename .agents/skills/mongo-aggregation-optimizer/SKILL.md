---
name: mongo-aggregation-optimizer
description: Detect and eliminate N+1 Mongoose query loops, recommend compound indexes, and refactor reporting/inventory paths into aggregation pipelines and bulkWrite operations.
---

# MongoDB Aggregation & Index Optimizer

Use this skill whenever auditing or optimizing `backend/controllers/`, `backend/services/`, or `backend/utils/` database queries.

## Checklist
1. **Eliminate N+1 Loops:** Replace `for (...) { await Model.findOne(...) }` and sequential `.save()` loops with a single `$in` query + `Map` lookup and `Model.bulkWrite(...)`.
2. **Dashboard Pipelines:** Consolidate multi-query KPI dashboards into single `$facet` aggregation pipelines with early `$match` stages using indexed fields.
3. **Required Compound Indexes:** Verify schemas declare indexes matching hot query predicates:
   - `Order`: `{ retailer: 1, status: 1, createdAt: -1 }`, `{ salesman: 1, createdAt: -1 }`, `{ clientSyncId: 1 }` (unique sparse)
   - `Payment`: `{ retailer: 1, date: -1 }`, `{ clientSyncId: 1 }` (unique sparse)
   - `Product`: `{ sku: 1 }`, `{ category: 1, isActive: 1 }`, text index on `name` + `sku`
   - `Retailer`: `{ assignedSalesman: 1, isActive: 1 }`, `{ creditFrozen: 1, outstandingBalance: -1 }`
   - `InventoryTransaction`: `{ product: 1, createdAt: -1 }`, `{ type: 1, createdAt: -1 }`
4. **Lean Reads & Bounded Limits:** Use `.lean()` for read-only list/report endpoints and clamp `limit` to `<= 200`.
