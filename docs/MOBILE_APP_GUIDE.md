# Mobile App Guide — Flutter 3.32 Offline-First Client

## Configuration & Security
- **Flutter SDK:** `3.32.2` (Dart `^3.8.1`).
- **API Endpoint (`lib/config/app_config.dart`):** Defaults to `http://10.0.2.2:3000/api` for Android emulators; override via `--dart-define=API_URL=https://erp.example.com/api`.
- **Release HTTPS Guard:** `AppConfig.validate()` is called in `lib/main.dart` and rejects non-HTTPS `API_URL` in release builds (`kReleaseMode`).
- **Session Storage & Network (`lib/services/secure_token_store.dart`, `lib/services/api_service.dart`):** Shared `http.Client` with `15s` request timeouts, `Idempotency-Key` header support, global `401` session invalidation (`clearSession()`), and `android:allowBackup="false"` in `AndroidManifest.xml`.

## Offline Sync & SQLite v3 (`lib/services/db_helper.dart`, `offline_sync_service.dart`)
- **Schema v3 Tables:**
  - `products`: cached catalog with `stockCount`, `basePrice`, `physicalPath`.
  - `retailers`: cached shops including `creditLimit`, `outstandingBalance`, and `creditFrozen` (`0`/`1`).
  - `offline_orders` & `offline_collections`: queued writes carrying UUID `clientSyncId`, `syncStatus` (`PENDING` | `FAILED_PERMANENT`), `retryCount`, and `lastError`.
- **Transactional Catalog Sync:** Pulls all pages (`GET /api/products?page=N&limit=100`, parsing `products` or `data` envelopes) and commits atomically inside `db.transaction(...)`; never wipes cached catalog if any page fails or returns malformed data.
- **Safe Outbox Flush:** Mutex-guarded (`_isSyncing`), sends `Idempotency-Key`, quarantines permanent `4xx` / legacy `quick-*` IDs (`FAILED_PERMANENT`), and retries transient `5xx`/network failures.
- **Cart Guard (`lib/screens/cart_screen.dart`):** Blocks checkout for `creditFrozen` retailers; synthetic `quick-*` product creation and plaintext `managerPin` bypasses have been removed.

## Commands
```bash
cd inventory_mobile
flutter pub get
flutter analyze
flutter test
flutter build appbundle --release --dart-define=API_URL=https://erp.example.com/api
```
