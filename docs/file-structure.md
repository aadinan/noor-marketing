# Repository File Structure — Noor Marketing ERP

```text
noor-marketing/
├── .github/workflows/main.yml       # CI/CD: Node 22 backend/frontend/audit + Flutter 3.32.2
├── .env.example                     # Full documented environment variable template
├── .dockerignore
├── AGENTS.md                        # Engineering & security invariants
├── Dockerfile                       # Multi-stage Node 22 Alpine production container
├── docker-compose.yml               # MongoDB 7 Replica Set + ERP app stack
├── package.json                     # Unified npm workspaces root (frontend, backend)
├── package-lock.json                # Single authoritative workspace lockfile
├── README.md
│
├── backend/
│   ├── config/db.js                 # Fail-fast MongoDB connection manager
│   ├── controllers/ (21 files)      # Express 5 route handlers
│   ├── middleware/                  # authMiddleware, errorHandler, requestLogger, sanitize, validationMiddleware
│   ├── models/ (20 files)           # Mongoose 9 schemas (incl. BeatCheckIn, SystemLease)
│   ├── routes/ (22 files)           # Express routers with Title Case RBAC
│   ├── scripts/                     # load-baseline.js, backup-mongo.sh, restore-mongo.sh
│   ├── services/                    # orderService.js, ledgerService.js
│   ├── test/ (9 test suites)        # Node --test automated verification suites
│   ├── utils/                       # orderStateMachine, creditEngine, creditAging, inventoryEngine,
│   │                                # geofence, invoiceGenerator, whatsappClient, transaction,
│   │                                # distributedStore, jwtSecret, sanitizeQuery, logger, auditDiff
│   ├── server.js                    # Unified Port 3000 API + SPA server, /api/health, /api/metrics
│   └── seed.js                      # Non-production sample data seeder
│
├── frontend/
│   ├── src/
│   │   ├── api/axios.js             # Axios client (15s timeout, 401 session cleanup)
│   │   ├── components/              # ProtectedRoute, ProductFinder, InvoiceModal, ConfirmDialog, layout/
│   │   ├── pages/ (26 files)        # Role dashboards, order pipeline, billing, inventory, beats, aging
│   │   └── utils/offlineSync.js     # localStorage queue, mutex, dead-letter quarantine
│   └── test/frontend-core.test.js   # Frontend automated unit & contract suite
│
├── inventory_mobile/                # Flutter 3.32.2 offline-first app
│   ├── lib/
│   │   ├── config/app_config.dart   # --dart-define=API_URL + HTTPS release validator
│   │   ├── models/                  # retailer.dart (with creditFrozen)
│   │   ├── screens/ (14 files)      # Login, role dashboards, CartScreen, catalog, scanner, deliveries
│   │   └── services/                # api_service, auth_service, db_helper (SQLite v3),
│   │                                # offline_sync_service, inventory_service, secure_token_store
│   └── test/                        # widget_test.dart, offline_sync_test.dart
│
└── docs/                            # Synchronized architecture, API, schema, diagrams & ops runbook
```
