---
name: schema-doc-sync
description: Keep Mongoose models, Express route tables, Mermaid class diagrams, and API documentation synchronized across the monorepo.
---

# Schema & Documentation Synchronizer

Use this skill whenever adding, renaming, or editing Mongoose schemas in `backend/models/*.js` or Express routes in `backend/routes/*.js`.

## Checklist
1. **Model Inventory:** Compare `backend/models/*.js` against `docs/class-diagram.md`. Every model, enum value, unique index, and foreign-key `ref` must match the live Mongoose schema.
2. **Enum Consistency:** Verify enum strings (e.g., `User.role`, `Order.status`, `PurchaseOrder.status`, `Payment.method`, `InventoryTransaction.type`) match across models, controllers, web components, and Flutter models.
3. **Endpoint Coverage Matrix:** Cross-check `backend/routes/*.js` against `frontend/src/` API calls and `inventory_mobile/lib/services/*.dart` to flag unwired endpoints or broken HTTP verbs (`PUT` vs `PATCH`).
4. **No Binary Diagram Drift:** Maintain diagrams as version-controlled Mermaid markdown (`docs/class-diagram.md`) rather than binary `.png`/`.jpg` snapshots or binary installers.
