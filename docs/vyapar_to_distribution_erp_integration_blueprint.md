# Engineering Blueprint: Integrating Vyapar Billing Software with Your Distribution ERP

## 1. Executive Verdict: Official API vs. Engineering Reality

**Can we connect Vyapar via an official REST API?**
**No.** As of late 2026, Vyapar does **not** provide a public developer REST API, GraphQL endpoint, or webhook system for third-party ERPs. Vyapar is built as an offline-first Windows Desktop and Mobile (Android/iOS) application with proprietary cloud sync.

**Can we still integrate it seamlessly with our Distribution ERP?**
**Yes — by creating our own Middleware Bridge.** Because Vyapar runs locally on Windows desktops and supports structured data exchange (**Tally XML exports, Excel/CSV imports & exports, GSTR-1 JSON, and local auto-backups**), we can engineer a lightweight **Vyapar Connector Agent** that runs on the distributor's PC and acts as a real-time or scheduled bridge to our ERP's Cloud API.

---

## 2. System Architecture: The "Vyapar Connector Agent"

To connect Vyapar to your ERP without relying on a vendor API, we build a small Windows background service (System Tray App built in **Node.js/Electron**, **Python**, or **.NET**) installed on the distributor's billing PC.

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    DISTRIBUTOR'S WINDOWS PC                             │
│                                                                         │
│  ┌──────────────────────┐         ┌──────────────────────────────────┐  │
│  │   Vyapar Desktop     │         │    Our Vyapar Connector Agent    │  │
│  │  (Offline-First App) │         │   (Background Windows Service)   │  │
│  │                      │         │                                  │  │
│  │ • Export to Tally XML├────────►│ 1. Folder Watcher (XML / Excel)  │  │
│  │ • Export Excel/GSTR1 │         │ 2. Parser & Schema Normalizer    │  │
│  │ • Import Excel Batch │◄────────┤ 3. Idempotency & Diff Engine     │  │
│  │ • Local Auto-Backup  │         │ 4. Optional RPA UI Automation    │  │
│  └──────────────────────┘         └────────────────┬─────────────────┘  │
└────────────────────────────────────────────────────┼────────────────────┘
                                                     │ HTTPS / REST API
                                                     │ (TLS + API Key)
                                                     ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                     YOUR DISTRIBUTION ERP CLOUD                         │
│                                                                         │
│  • Ingestion Gateway (/api/v1/connectors/vyapar/sync)                   │
│  • Master Data Mapper (SKU Codes, Party GSTINs, Batch/Expiry)           │
│  • Core Modules: Inventory, Secondary Sales, Trade Schemes, Ledger      │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Three Engineered Ways to Connect ("Create the Way")

Depending on whether you need **One-Way Sync (Vyapar → ERP)** or **Full Bi-Directional Sync (ERP ↔ Vyapar)**, here are the three architectural methods we can build, ordered from safest to most automated.

### Method 1: The XML / Excel Folder-Watcher Bridge (Recommended MVP — Safest & Most Reliable)
Vyapar natively supports **Export to Tally** (which generates structured `master.xml` and `voucher.xml` files containing Sales, Purchases, Credit/Debit Notes, Parties, Items, and GST taxes) as well as **Excel/CSV Import & Export** (for Items, Batches, and Parties).

* **How Vyapar → ERP (Pull) Works:**
  1. Our Connector Agent creates a watched directory on the PC: `C:\ERP_Sync\Vyapar_Outbox\`.
  2. The billing operator exports data (via Vyapar's *Export to Tally XML* or *Sales/Stock Excel Report*) into this folder.
  3. The Connector Agent immediately detects the new file, parses the XML/Excel, validates GSTINs/SKUs, strips duplicates using a local hash cache, and pushes clean JSON payloads to your ERP Cloud API.
* **How ERP → Vyapar (Push) Works:**
  1. When your Field Sales App (SFA) or Head Office updates prices, adds new SKUs, or receives new stock batches, your ERP generates a **Vyapar-compliant Excel Import Template** and downloads it automatically to `C:\ERP_Sync\Vyapar_Inbox\`.
  2. The Connector Agent pops up a desktop notification: *"New SKU/Batch sheet ready — Click to open folder for Vyapar Import."*
* **Pros:** Zero risk of corrupting Vyapar's database; survives most Vyapar app updates; 100% compliant with Vyapar's intended usage.
* **Cons:** Requires a 2-click manual trigger in Vyapar unless paired with Method 3 (RPA).

---

### Method 2: Scheduled Desktop RPA Bot (Zero-Touch Bi-Directional Sync)
If you want **zero human clicks**—for example, automatically pushing field sales orders from your mobile SFA app straight into Vyapar for billing, or pulling Vyapar invoices every 30 minutes automatically—we add a lightweight **UI Automation (RPA)** module inside our Connector Agent.

* **Tech Stack:** Python (`pywinauto` / Windows UI Automation API) or Playwright/Electron automation targeting the Vyapar Desktop window.
* **Automated Workflows:**
  * **Auto-Pull (Every 30 mins / End-of-Day):** When the PC is idle, the bot silently triggers Vyapar's `Utilities -> Export to Tally` (or `Reports -> Sale Report -> Export Excel`), saves the file to `Vyapar_Outbox`, and hands it off to Method 1's parser.
  * **Auto-Push (Field Order → Vyapar):** When a field salesman submits an order in your ERP, the Connector Agent receives the webhook, opens Vyapar's `Sale Order` or `Import from Excel` screen, injects the customer/items/quantities, and saves it as a Draft/Sale Order ready for counter printing.
* **Pros:** True bi-directional automation with no public API required.
* **Cons:** Fragile if Vyapar changes its desktop UI layout (mitigated by using Windows Accessibility/UI element IDs rather than raw screen coordinates, and keeping the RPA selectors remotely updatable from your cloud server).

---

### Method 3: Local Backup / Snapshot Watcher (Read-Only Near Real-Time Pull)
Vyapar Desktop operates offline-first and stores local data and scheduled local backups (`.vyp` files / local SQLite-based storage) on the Windows machine.

* **How It Works:**
  1. Configure Vyapar's built-in **Auto Backup** to save periodic local backups to a designated folder.
  2. Our Connector Agent copies the latest backup file to a temporary sandbox directory (never touching or locking the live database).
  3. If the backup format is accessible (unencrypted SQLite/ZIP archive in that version), the agent runs **Read-Only Change Data Capture (CDC)** queries comparing `updated_at` timestamps against the last sync checkpoint, streaming deltas to your ERP.
* **Critical Engineering Rule:** **NEVER write directly** into Vyapar's local database files. Direct writes bypass Vyapar's internal business logic, break stock/ledger calculations, and cause Vyapar's Cloud Sync to reject or overwrite data. Always keep local file reading strictly **Read-Only**; use Method 1 or 2 for writing data back into Vyapar.
* **Risk Note:** If Vyapar introduces or upgrades local database encryption in a future update, this method will break—so it should only be used as an optional accelerator alongside Method 1.

---

## 4. Data Mapping & Synchronization Schema

To make Vyapar data work seamlessly inside your Distribution ERP (mapped to the modules in our Master Blueprint), the Connector Agent transforms Vyapar exports into your ERP's canonical JSON format:

| Vyapar Source Entity | Vyapar Export Format | Target ERP Module | Key Mapped Fields |
| :--- | :--- | :--- | :--- |
| **Parties (Customers/Suppliers)** | `master.xml` / Party Excel | O2C & Procurement Masters | `Party_Name`, `GSTIN`, `Phone`, `Billing_Address`, `Opening_Balance`, `Credit_Limit` |
| **Items & Stock Batches** | `master.xml` / Item & Batch Excel | Inventory & WMS | `SKU_Code`, `Item_Name`, `HSN_Code`, `Unit`, `Batch_No`, `Expiry_Date`, `MRP`, `Sale_Price`, `Tax_Rate` |
| **Sales Invoices & Returns** | `voucher.xml` / Sale Report Excel | Secondary Sales & O2C | `Invoice_No`, `Date`, `Party_GSTIN`, `Line_Items[]`, `Discount`, `CGST/SGST/IGST`, `Total_Amount`, `Payment_Status` |
| **Purchase Bills** | `voucher.xml` / Purchase Excel | Primary Inward / GRN | `Bill_No`, `Supplier_Name`, `Inward_Qty`, `Purchase_Rate`, `Tax_Amount` |
| **Payments In / Out** | `voucher.xml` / Cashflow Report | Financials & AR/AP | `Receipt_No`, `Party_Name`, `Mode (Cash/UPI/Bank)`, `Amount`, `Linked_Invoice_No` |

---

## 5. Handling Edge Cases, Conflicts & Data Integrity

When bridging two independent accounting/billing systems, the Connector Agent must enforce strict safeguards:

1. **Idempotency (Preventing Duplicate Invoices):**
   * Generate a deterministic unique hash for every Vyapar transaction:
     `sync_key = SHA256(Distributor_ID + Voucher_Type + Invoice_Number + Financial_Year)`
   * Your ERP API performs an `UPSERT` using `sync_key`. If the operator exports the entire month's data twice, already-synced invoices are updated only if their payload checksum changed—never duplicated.
2. **SKU & Party Mapping Table (Fuzzy Matching):**
   * Vyapar users often type inconsistent item names (e.g., `"Coke 500ml"` vs. your ERP's `"Coca-Cola PET 500ml"`).
   * Build a **Mapping UI** in your ERP where unmapped Vyapar SKUs/Parties land in a quarantine queue for one-time manual linking (auto-assisted by HSN code, Barcode, and GSTIN matching).
3. **Single Source of Truth (Preventing Stock Drift):**
   * **Rule:** Do not let both systems independently edit the same master record.
   * **Recommended Ownership Split:**
     * **Your ERP owns:** Product Master, Price Lists, Trade Schemes, Field Sales Orders, Beat Routing, and Claim Settlements.
     * **Vyapar owns:** Counter Billing, Local Cash/UPI Receipts, and Local GST Filing (until the distributor migrates fully).
4. **GST & Rounding Reconciliation:**
   * Vyapar and your ERP may differ by $\pm ₹0.01$ to $\pm ₹0.50$ due to line-level vs. invoice-level tax rounding. Always ingest Vyapar's exact `Round_Off` ledger line so your ERP's Trial Balance matches Vyapar to the exact paisa.

---

## 6. Recommended Build Roadmap

* **Phase 1 (Weeks 1–2) — The XML/Excel Ingestion Engine:**
  * Build the Cloud API endpoint `/api/v1/connectors/vyapar/import` capable of parsing Vyapar's `master.xml`, `voucher.xml`, and standard Excel reports.
  * Build the SKU/Party Mapping screen in your ERP web portal.
  * *Result:* Any distributor using Vyapar can sync their entire business to your ERP in 60 seconds.
* **Phase 2 (Weeks 3–4) — Windows Desktop Connector Agent:**
  * Package a lightweight Windows System Tray app (Electron/Python) with Folder Watching, automatic retry queues (for poor internet), and Vyapar Excel template generation for ERP → Vyapar pushes.
* **Phase 3 (Weeks 5–6) — Optional RPA Automation & Migration Tool:**
  * Add scheduled UI automation for high-volume distributors who want zero-click end-of-day sync.
  * Repurpose the exact same XML parser as a **"1-Click Migrate from Vyapar"** tool so distributors who outgrow Vyapar can switch completely to your ERP's built-in Quick Invoice & POS module with zero data loss.