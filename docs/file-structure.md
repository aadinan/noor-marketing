# File & Project Structure

This document outlines the actual directory structure of the Noor Marketing ERP monorepo.

## Root Directory

```text
noor-marketing/
├── backend/              # Node.js + Express 5 REST API
├── docs/                 # Project technical documentation
├── frontend/             # React 19 + Vite + Tailwind CSS web dashboard
├── inventory_mobile/     # Flutter mobile application (offline-first SQLite)
├── package.json          # Root package manifest
└── README.md             # Developer onboarding guide & doc index
```

## Backend (`/backend`)

```text
backend/
├── config/
│   └── db.js                 # MongoDB Mongoose connection
├── controllers/              # 20 route controllers
├── middleware/
│   ├── authMiddleware.js     # protect (JWT) & authorize (RBAC)
│   ├── errorHandler.js       # Centralized CastError/11000/ValidationError handler
│   ├── sanitize.js           # Custom Express 5-safe NoSQL sanitizer
│   └── validationMiddleware.js
├── models/                   # 18 Mongoose schemas
├── routes/                   # 21 Express route modules
├── services/
│   └── creditEngine.js
├── test/
│   └── auth.test.js
├── utils/
│   ├── creditEngine.js       # Weekly cron credit limit recalculation
│   └── inventoryEngine.js    # ABC velocity & dynamic reorder point engine
├── seed.js                   # Comprehensive 18-model database seeder
├── server.js                 # Express 5 entrypoint (Port 5000)
└── README.md
```

## Frontend (`/frontend`)

```text
frontend/
├── public/
├── src/
│   ├── api/axios.js          # Axios instance with Bearer token interceptor
│   ├── assets/
│   ├── components/           # 12 UI components + layout/AppLayout.jsx
│   ├── pages/                # 25 page views (Dashboards, Orders, Retailers, etc.)
│   ├── store/authStore.js    # Unused legacy store (auth uses localStorage)
│   ├── utils/receiptHelper.js
│   ├── App.jsx               # Router + online offlineCollections sync
│   └── main.jsx
├── index.html
├── tailwind.config.js
└── vite.config.js
```

## Mobile App (`/inventory_mobile`)

```text
inventory_mobile/
├── android/                  # Android Gradle build config
├── ios/                      # iOS Xcode config
├── lib/
│   ├── models/retailer.dart
│   ├── screens/              # 12 Flutter screens
│   ├── services/             # 8 services (Auth, API, SQLite DBHelper, OfflineSync, etc.)
│   └── main.dart             # MultiProvider + AuthService entrypoint
├── test/widget_test.dart
├── pubspec.yaml
└── analysis_options.yaml
```
