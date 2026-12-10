# Noor Marketing — Windows Vyapar Connector Agent

Lightweight, zero-dependency Node.js (`>= 18`) background bridge for Windows billing PCs running Vyapar Desktop.

## Setup (3 Minutes)
1. In the ERP web console, open **`/vyapar-sync`** → **Sync History & Agent Keys** (Admin/Boss only) and generate a new **Connector Key** (`vyk_live_...`).
2. Copy `.env.example` to `.env` in this folder and set `ERP_API_BASE_URL` and `VYAPAR_CONNECTOR_KEY`.
3. Test one sync cycle manually:
   ```powershell
   node agent.js --once --sync-inbox
   ```
4. Install automatic startup on Windows logon:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install-windows-task.ps1
   ```
   Or double-click `start-agent.bat` to run interactively.

## Daily Operator Workflow
- **Vyapar → ERP:** Export Tally XML (`master.xml`, `voucher.xml`) or Sales/Purchase/Stock Excel (`.xlsx`/`.csv`) into `C:\ERP_Sync\Vyapar_Outbox\`. The agent uploads automatically, retries if offline (`C:\ERP_Sync\State\queue.json`), and archives completed files to `C:\ERP_Sync\Vyapar_Outbox\Processed\`.
- **ERP → Vyapar:** Fresh `ERP_products.xlsx` and `ERP_pending-orders.xlsx` templates are automatically downloaded every 5 minutes to `C:\ERP_Sync\Vyapar_Inbox\`.
