# Use-Case Overview — Noor Marketing ERP

Canonical Title Case Actors: `Salesman`, `Warehouse`, `Manager`, `Boss`, `Admin`.

```mermaid
flowchart LR
  Salesman["Salesman"] --> UC1["Create Order / Quotation / Estimate / Project Order"]
  Salesman --> UC2["Offline Catalog & Order Sync (SQLite v3 / localStorage)"]
  Salesman --> UC3["Daily Beat Planner & 200m GPS Check-In"]
  Salesman --> UC4["Record Collections / Payments & Mark Deliveries"]

  Warehouse["Warehouse"] --> UC5["Pack & Dispatch Orders (Processing -> Packed -> Out for Delivery)"]
  Warehouse --> UC6["Barcode / SKU Stock Lookup & Stock Adjustments"]
  Warehouse --> UC7["Receive Purchase Orders & Report Stock Exceptions"]

  Manager["Manager"] --> UC8["Approve / Override Credit Orders, Spot Discounts & Quotes"]
  Manager --> UC9["Full Order Pipeline Override & Reconcile Stock Exceptions"]
  Manager --> UC10["Manage Credit Aging, Freeze Credit & Send WhatsApp Reminders"]

  Boss["Boss"] --> UC11["Executive KPI & Revenue / Collection / Aging Dashboards"]
  Boss --> UC12["Approve Credit Limits, ABC Reorder Reports & Tally Sync"]

  Admin["Admin"] --> UC13["Manage Staff Accounts, Soft-Delete & JWT Revocation"]
  Admin --> UC14["Inspect Audit Logs (Field Diffs) & Operational Metrics"]
```
