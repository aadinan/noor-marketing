# Noor Marketing ERP — Flutter Mobile App Guide

> **Location:** `/inventory_mobile` | **Dart SDK:** `^3.8.1` | **Platform:** Android / iOS

---

## 1. Setup & Verification Commands

```powershell
cd inventory_mobile

# Install dependencies
flutter pub get

# Run static analyzer (must report 0 issues)
flutter analyze

# Build debug APK
flutter build apk --debug
# Output: build\app\outputs\flutter-apk\app-debug.apk

# Build release APK
flutter build apk --release --obfuscate --split-debug-info=build/debug-info
```

---

## 2. Dependencies (`pubspec.yaml`)

| Package | Version | Purpose |
|---|---|---|
| `http` | `^1.6.0` | REST API communication |
| `provider` | `^6.1.1` | App-wide auth state (`AuthService`) |
| `sqflite` | `^2.3.0` | Local SQLite database (`inventory_offline.db`) |
| `path_provider` | `^2.1.2` | App documents directory resolution |
| `path` | `^1.9.0` | Cross-platform DB path joining |
| `cupertino_icons` | `^1.0.8` | Icons |

### SDK Compatibility Notes
The local Flutter 3.8.1 installation lacks `flutter_web_plugins`. Packages that transitively depend on `flutter_web_plugins` (`mobile_scanner >=1.0.0`, `url_launcher >=6.2.1`, `flutter_secure_storage >=6.1.0`) or predate AGP namespace declarations (`flutter_secure_storage 4.2.1`) were replaced with SDK-native equivalents:
- **Token storage:** `dart:io` File (`.noor_token` in app documents directory) instead of `flutter_secure_storage`.
- **Barcode scanning:** Manual SKU lookup screen (`barcode_scanner_screen.dart`) instead of `mobile_scanner`.
- **Receipt sharing:** `Clipboard.setData()` (`collection_screen.dart`) instead of `url_launcher`.

---

## 3. Architecture & File Inventory

### Entry Point (`lib/main.dart`)
- Wraps `InventoryApp` in `MultiProvider` with `AuthService`.
- Routes to `DashboardScreen` when `auth.isAuthenticated` is `true`, otherwise `LoginScreen`.

### Services (`lib/services/`)

| File | Responsibility |
|---|---|
| `auth_service.dart` | Login (`POST /api/auth/login`), flat JSON parsing (`_id`, `username`, `role`, `token`), `.noor_token` file persistence, `logout()` |
| `api_service.dart` | Authenticated HTTP client (`getRequest`, `postRequest`, `putRequest`, `patchRequest`) reading token from `.noor_token` |
| `db_helper.dart` | SQLite singleton (`inventory_offline.db`) managing 4 tables: `products`, `retailers`, `offline_orders`, `offline_collections` |
| `offline_sync_service.dart` | Pushes queued `offline_collections` → `/collections` and `offline_orders` → `/orders`, then pulls latest `/products` and `/retailers` down to SQLite |
| `inventory_service.dart` | Product lookup and stock APIs |
| `estimate_service.dart` | Estimate APIs |
| `notification_service.dart` | Notification APIs |
| `project_order_service.dart` | Project order APIs |

### Models (`lib/models/`)
- `retailer.dart` — Retailer data model mapping `shopName`, `ownerName`, `outstandingBalance`, `creditLimit`, `gstNumber`, `address`, and `trustScore`.

### Screens (`lib/screens/`)

| Screen | Target Role / Feature |
|---|---|
| `login_screen.dart` | Username/password login form |
| `dashboard_screen.dart` | Role-based router (`Boss` → `BossDashboard`, `Salesman` → `SalesmanHome`, `Warehouse` → `WarehouseHome`) |
| `boss_dashboard.dart` | Executive KPI summary |
| `salesman_home.dart` | Field salesman hub + "Force Sync Offline Data" trigger |
| `warehouse_home.dart` | Warehouse operations hub |
| `shop_management_screen.dart` | Retailer list, search, selection for order/collection |
| `cart_screen.dart` | Offline-capable order creation with credit limit check & manager bypass PIN |
| `collection_screen.dart` | Payment collection entry & clipboard receipt generator |
| `inventory_list_screen.dart` | Product catalog & stock view |
| `barcode_scanner_screen.dart` | Manual SKU/barcode lookup |
| `delivery_list_screen.dart` | Delivery queue & completion |
| `eod_tally_screen.dart` | End-of-day cash/collection reconciliation |

---

## 4. API Base URL Configuration

Both `auth_service.dart` and `api_service.dart` default to:
```dart
static const String baseUrl = 'http://10.0.2.2:5000/api'; // Android Emulator
```
For physical Android/iOS devices on the same Wi-Fi network, change `10.0.2.2` to your development machine's LAN IPv4 address.
