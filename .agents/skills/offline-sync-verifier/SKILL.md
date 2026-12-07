---
name: offline-sync-verifier
description: Verify deterministic clientSyncId idempotency, conflict resolution, and retry safety across Web IndexedDB, Flutter SQLite, and Express sync endpoints.
---

# Offline Sync Verifier

Use this skill whenever modifying offline queues, background sync workers, or order/collection creation endpoints.

## Checklist
1. **Deterministic Idempotency Key:** Every offline record (`offline_orders`, `offline_collections`, web `idb` queues) must generate a UUID v4 `clientSyncId` at local creation time and persist it across retries.
2. **Database Uniqueness:** Verify `Order` and `Payment`/`Collection` Mongoose schemas declare `clientSyncId: { type: String, unique: true, sparse: true }`.
3. **Idempotent Upsert/Dedupe:** On `POST /api/orders`, `POST /api/collections`, or `POST /api/payments`, if a document with the same `clientSyncId` already exists, return HTTP `200` with `{ duplicate: true, data: existingRecord }` without deducting stock or updating retailer balances a second time.
4. **Partial Failure Recovery:** Confirm mobile `db_helper.dart` and web sync loops only mark an item synced after a `2xx` response (including `duplicate: true`), and preserve failed items with error metadata for retry without losing payloads.
5. **Webhook Idempotency:** Verify `/api/integration/whatsapp-webhook` and `/api/integration/tally-sync` deduplicate by message ID or `Idempotency-Key`.
