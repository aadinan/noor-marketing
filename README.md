# Noor Marketing ERP System

A full-stack B2B electrical goods distribution ERP ecosystem comprising a **Node.js / Express 5 REST API**, a **React 19 + Vite** web dashboard, and a **Flutter** cross-platform mobile application (`inventory_mobile`) with offline-first SQLite synchronization.

---

## Documentation Index

| Document | Scope |
|---|---|
| [`docs/SYSTEM_ARCHITECTURE.md`](./docs/SYSTEM_ARCHITECTURE.md) | System architecture, RBAC matrix, background engines, and security design |
| [`docs/API_DOCUMENTATION.md`](./docs/API_DOCUMENTATION.md) | Complete REST API reference across all 21 route groups |
| [`docs/database-schema.md`](./docs/database-schema.md) | All 18 MongoDB / Mongoose collection schemas and relationships |
| [`docs/FRONTEND_GUIDE.md`](./docs/FRONTEND_GUIDE.md) | React web dashboard pages, components, routing, and offline sync |
| [`docs/MOBILE_APP_GUIDE.md`](./docs/MOBILE_APP_GUIDE.md) | Flutter mobile app screens, SQLite offline queue, and APK build guide |
| [`docs/TESTING_AND_SECURITY_REPORT.md`](./docs/TESTING_AND_SECURITY_REPORT.md) | Verification results, OWASP Top 10 audit, and resolved bug register |
| [`docs/file-structure.md`](./docs/file-structure.md) | Monorepo directory layout across `backend/`, `frontend/`, `inventory_mobile/` |
| [`backend/README.md`](./backend/README.md) | Backend service setup and configuration |

---

## Tech Stack

| Layer | Technology | Version (from manifests) |
|---|---|---|
| **Backend API** | Node.js + Express | Express `^5.2.1` |
| **Database** | MongoDB + Mongoose | Mongoose `^9.1.0` |
| **Web Frontend** | React + Vite + Tailwind CSS | React `^19.2.0`, Vite `^7.2.4`, Tailwind `^3.4.17` |
| **Mobile App** | Flutter + SQLite (`sqflite`) | Dart SDK `^3.8.1`, `sqflite ^2.3.0` |
| **Auth & Security** | JWT (`jsonwebtoken`), `bcryptjs`, custom Express 5 sanitizer | 30-day JWT expiry |

---

## Prerequisites

- **Node.js** v18+ and npm
- **MongoDB** (Local instance or MongoDB Atlas cluster)
- **Flutter SDK** v3.8.1+ (for mobile development)

---

## Quick Start

### 1. Backend (`/backend`)

```powershell
cd backend
npm install
```

Create `backend/.env`:
```env
PORT=5000
MONGO_URI=mongodb://localhost:27017/noormarketing
JWT_SECRET=your_super_secret_jwt_key
```

Seed the database (populates all 18 collections with realistic test data):
```powershell
node seed.js
```

Start the API server:
```powershell
node server.js
# or with auto-reload:
npx nodemon server.js
```
Expected output: `🚀 Server running on port 5000`

### 2. Web Dashboard (`/frontend`)

```powershell
cd frontend
npm install
npm run dev
```
Runs at `http://localhost:5173`. Production build: `npm run build`.

### 3. Mobile App (`/inventory_mobile`)

```powershell
cd inventory_mobile
flutter pub get
flutter analyze
flutter run
```

> **Note on API URL:** The Flutter app targets `http://10.0.2.2:5000/api` (Android Emulator host alias). For a physical device on the same LAN, update `baseUrl` in `lib/services/auth_service.dart` and `lib/services/api_service.dart` to your host machine's LAN IP.

---

## Seeded Test Accounts

All seeded accounts share the password **`pass123`**:

| Role | Username | Primary Interface |
|---|---|---|
| Boss | `Boss Ish` | Web (`/boss`) & Mobile |
| Admin | `Admin Tech` | Web (`/admin`) |
| Manager | `Manager Khan` | Web (`/manager`) |
| Salesman A | `sale` | Web (`/sales`) & Mobile |
| Salesman B | `Salesman B` | Web (`/sales`) & Mobile |
| Warehouse | `wh` | Web (`/warehouse`) & Mobile |
