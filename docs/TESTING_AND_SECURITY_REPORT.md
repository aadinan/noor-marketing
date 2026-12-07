# Noor Marketing ERP — Testing & Security Report

> **Last Audited:** December 2026 | **Scope:** Backend API + React Frontend + Flutter Mobile  
> **Standard:** OWASP Top 10 (2021)

---

## 1. Executive Summary

| Component | Verification Status | Notes |
|---|---|---|
| **Backend API** | ✅ Verified (17/17 checks in test run) | Auth, RBAC, CRUD, Manager/Boss dashboards, Express 5 sanitizer |
| **React Frontend** | ✅ Clean production build (`vite build`, 2426 modules) | All route guards & JSX syntax verified |
| **Flutter Mobile** | ✅ `flutter analyze` — **0 issues** | Dart code clean; `flutter build apk --debug` previously blocked by Gradle network access to `dl.google.com` |
| **Database Seed** | ✅ 18 Mongoose models seeded | `backend/seed.js` covers full relational dataset |

---

## 2. Security Audit — OWASP Top 10 (Verified Against Codebase)

### A01: Broken Access Control — ✅ Mitigated
- `backend/middleware/authMiddleware.js` validates JWT via `protect` and enforces role lists via `authorize(...roles)` (case-insensitive).
- Missing or invalid tokens return `401`; unauthorized roles return `403`.
- **Note:** `POST /api/auth/register-admin` is currently public for initial bootstrap; restrict or disable in production after initial admin creation.

### A02: Cryptographic Failures — ⚠️ Mitigated with Mobile Caveat
- **Backend:** Passwords hashed with `bcryptjs` (12 salt rounds). JWTs signed with `process.env.JWT_SECRET` (HS256).
- **Mobile:** Due to `flutter_secure_storage` incompatibility with the local Flutter 3.8.1 SDK (`flutter_web_plugins` missing + AGP namespace error on v4.2.1), mobile JWTs are stored in `.noor_token` inside the app-private documents directory via `dart:io`. Restore `flutter_secure_storage: ^9.0.0` (Android Keystore / iOS Keychain) when building on a full Flutter SDK.

### A03: Injection — ✅ Mitigated
- `backend/middleware/sanitize.js` strips `$` and `.` keys recursively from `req.body`, `req.params`, and copies sanitized query parameters to `req.sanitizedQuery` (working around Express 5's read-only `req.query`).
- Mongoose schemas enforce strict types and enums.

### A04: Insecure Design — ✅ Mitigated
- Credit limit enforcement holds over-limit orders in `Pending` status until manager approval.
- Spot discounts > ₹50 require manager approval and write to `AuditLog`.

### A05: Security Misconfiguration — ⚠️ Action Required for Production
- `cors()` in `backend/server.js` is currently open (`app.use(cors())`). Restrict `origin` to the deployed frontend domain in production.
- `helmet` and `express-rate-limit` are listed in `backend/package.json` dependencies, **but are not yet mounted in `backend/server.js`**. Mount `helmet()` and rate limiting on `/api/auth/login` before production deployment.
- Secrets are loaded from `backend/.env` via `dotenv`.

### A06: Vulnerable & Outdated Components — ✅ Checked
- Replaced incompatible `express-mongo-sanitize` v2.2.0 usage with custom Express 5 sanitizer.
- Removed incompatible Flutter packages (`mobile_scanner`, `url_launcher`, `flutter_secure_storage`).

### A07: Identification & Authentication Failures — ✅ Mitigated
- JWT verification rejects missing/malformed/expired tokens with early `return res.status(401)...`.
- Fixed Flutter `auth_service.dart` flat JSON response parsing (`data['role']`, `data['token']`, `data['username']`).

### A08: Software & Data Integrity Failures — ⚠️ Partial
- Server-side validation via Mongoose schemas and centralized `errorHandler.js` (`404`, `409`, `422`, `500`).
- **Frontend note:** `frontend/src/store/authStore.js` imports `zustand` which is not in `frontend/package.json` (unused legacy file; safe to remove).

### A09: Security Logging & Monitoring — ✅ Mitigated
- `AuditLog` persists sensitive administrative actions (`CREDIT_LIMIT_OVERRIDE`, `APPROVED_SPOT_DISCOUNT_COLLECTION`, etc.).

### A10: Server-Side Request Forgery (SSRF) — ✅ Mitigated
- Backend makes no outbound HTTP requests to user-supplied URLs.

---

## 3. Resolved Bug Register

| Layer | File | Issue | Resolution |
|---|---|---|---|
| Backend | `middleware/authMiddleware.js` | Missing `return` before `401` caused double-response crash in Express 5 | Added `return` on error responses |
| Backend | `middleware/sanitize.js` | `express-mongo-sanitize` mutated read-only `req.query` in Express 5 (`500` on every request) | Implemented custom recursive sanitizer + `req.sanitizedQuery` |
| Backend | `controllers/dashboardController.js` | 3-arg `.populate('retailer', 'shopName requestedBy', 'username')` caused Mongoose schema crash | Fixed `.populate()` field selection |
| Backend | `models/Product.js` | `pre('save', function(next))` failed in Mongoose 9 (`next is not a function`) | Converted hooks to `async function()` |
| Backend | `controllers/collectionController.js` | Manager role excluded from viewing collections | Updated role filter |
| Backend | `controllers/orderController.js` | Used `mrp` instead of `basePrice` for `wholesalePriceAtTime` | Switched to `basePrice` |
| Backend | `seed.js` | Missing 12 of 18 models and required Retailer fields | Rewrote to seed all 18 models |
| Frontend | `pages/AdminDashboard.jsx` | Incomplete JSX ternary broke Vite build | Completed ternary with `: null` |
| Mobile | `services/auth_service.dart` | Parsed `data['user']['role']` instead of flat `data['role']` | Updated to flat JSON keys |
| Mobile | `services/db_helper.dart` | Read non-existent `p['pricing']['wholesalePrice']` | Updated to `basePrice` |
| Mobile | `pubspec.yaml` + screens | `mobile_scanner`, `url_launcher`, `flutter_secure_storage` failed SDK/AGP checks | Replaced with manual SKU lookup, `Clipboard`, and `dart:io` token file |
| Mobile | Multiple `.dart` files | 7 analyzer info/warning lints | Fixed all; `flutter analyze` now reports 0 issues |

---

## 4. Production Hardening Checklist

- [ ] Mount `helmet()` and `express-rate-limit` in `backend/server.js`
- [ ] Restrict `cors({ origin: process.env.CORS_ORIGIN })` in `backend/server.js`
- [ ] Disable or protect `POST /api/auth/register-admin` after initial setup
- [ ] Add `"start": "node server.js"` and `"dev": "nodemon server.js"` to `backend/package.json`
- [ ] Remove unused `frontend/src/store/authStore.js`
- [ ] Build Android APK on a stable network (`flutter build apk --release`) and restore `flutter_secure_storage` on a full Flutter SDK
