---
name: rbac-security-auditor
description: Audit Express 5 routes, controllers, and frontend/mobile role guards for authentication, Title Case RBAC, mass assignment, rate limiting, and production offline-fallback leaks.
---

# RBAC & Security Auditor

Use this skill whenever adding, modifying, or reviewing routes in `backend/routes/*.js`, controllers in `backend/controllers/*.js`, or role-gated UI in `frontend/src/` and `inventory_mobile/lib/`.

## Checklist
1. **Authentication Coverage:** Verify every route in `backend/routes/*.js` uses `protect`, except:
   - `POST /api/auth/login` (must have `authRateLimiter`)
   - `POST /api/auth/register-admin` (must have `authRateLimiter`, `SETUP_SECRET_TOKEN` timing-safe check, and zero-admin bootstrap check)
   - `POST /api/integration/whatsapp-webhook` (must verify `X-Hub-Signature-256` via `crypto.timingSafeEqual` over `req.rawBody`)
2. **Authorization Roles:** Verify `authorize(...)` uses exact Title Case roles: `'Salesman'`, `'Warehouse'`, `'Manager'`, `'Boss'`, `'Admin'`. Flag lowercase strings (`'admin'`, `'salesman'`, etc.) across backend, web, and mobile.
3. **Express 5 Query Safety:** Confirm controllers read `req.sanitizedQuery` or helpers from `backend/utils/sanitizeQuery.js` instead of mutating `req.query` or passing raw objects into Mongoose filters/RegExp.
4. **Mass Assignment:** Confirm `POST`/`PUT`/`PATCH` handlers explicitly destructure whitelisted fields and restrict privileged fields (`creditLimit`, `creditFrozen`, `role`, `outstandingBalance`).
5. **Production Isolation:** Confirm no seeded demo credentials or offline read fallbacks execute when `process.env.NODE_ENV === 'production'`.
6. **Tests:** Add or update HTTP assertions in `backend/test/security-rbac.test.js` covering both `401` (unauthenticated) and `403` (wrong role) responses.
