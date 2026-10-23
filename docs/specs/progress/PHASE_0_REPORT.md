# Phase 0 Report — Foundations

> **Status:** Complete & Ready for Review  
> **Phase:** Phase 0 (Foundations)  
> **Date:** 2026-10-23  

---

## 1. Summary of Changes

Phase 0 sets up the core architectural foundations, database migrations, connection pooling with transaction and RLS context management, money/ID/audit primitives, authentication (staff email/password + customer phone OTP), and mounts the auth endpoints.

### Files Added:
- [`backend/core/config.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/config.py): Environment settings loader (`DATABASE_URL`, `DATABASE_ADMIN_URL`, `DB_POOL_MAX`, `JWT_SECRET`, `OTP_DEV_MODE`, etc.).
- [`backend/core/ids.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/ids.py): Prefixed unique ID generator (`sto_`, `ten_`, `usr_`, `cus_`, `prd_`, `mov_`, etc.).
- [`backend/core/money.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/money.py): Integer paise conversions using `Decimal(..., ROUND_HALF_UP)`, preventing float precision errors.
- [`backend/core/errors.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/errors.py): Typed domain error hierarchy (`PlatformError`, `NotFoundError`, `UnauthorizedError`, `ForbiddenError`, `ConflictError`, `InsufficientStockError`) returning `{"error": {"code": ..., "message": ..., "details": ...}}`.
- [`backend/core/db.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/db.py): Threaded psycopg2 connection pool with `transaction(tenant_id, bypass_rls)` context manager issuing atomic `SET LOCAL app.tenant_id = %s` / `SET LOCAL app.bypass_rls = 'on'`.
- [`backend/core/outbox.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/outbox.py): Transactional `emit(conn, aggregate_type, aggregate_id, event_type, payload)` writing to the outbox table.
- [`backend/core/audit.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/audit.py): Per-store SHA-256 hash chaining using `store_chain_heads` row locks (`SELECT ... FOR UPDATE`), with chain verification.
- [`backend/core/auth.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/auth.py): Bcrypt hashing, PyJWT tokens, and FastAPI dependencies (`current_staff`, `current_customer`, `require_store_access`, `require_platform_admin`).
- [`backend/core/tenancy_ctx.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/tenancy_ctx.py): Context variable helper for request-scoped tenant context.
- [`backend/auth/routes.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/auth/routes.py): Auth API endpoints (`POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/otp/request`, `POST /api/auth/otp/verify`, `GET /api/auth/me`).
- [`ops/migrate.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/ops/migrate.py): Checksum-verified transactional migration runner tracking `schema_migrations`.
- [`ops/migrations/002_platform_core.sql`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/ops/migrations/002_platform_core.sql): Complete multi-tenant schema for all Phase 1–3 tables, triggers, extensions (`pg_trgm`, `pgcrypto`), category seed, and RLS policies.
- [`tests/platform/conftest.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/tests/platform/conftest.py): Platform test fixtures reading `TEST_DATABASE_URL` (skips suite if unset).
- [`tests/platform/test_phase0_foundations.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/tests/platform/test_phase0_foundations.py): Unit and API tests for money helpers, ID generators, audit hash chains, staff signup/login/me, and customer OTP.

### Files Modified:
- [`backend/main.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/main.py): Registered `PlatformError` exception handler and mounted `/api/auth` router (legacy modules untouched).
- [`requirements.txt`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/requirements.txt): Added `bcrypt>=4.0.0` and `PyJWT>=2.8.0`.
- [`docker-compose.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docker-compose.yml): Added background `worker` service definition (`python -m backend.workers.run`).
- [`.env.example`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/.env.example): Documented all new platform environment variables (`DATABASE_URL`, `DATABASE_ADMIN_URL`, `DB_POOL_MAX`, `JWT_SECRET`, `OTP_DEV_MODE`, `AUTO_APPROVE_TENANTS`, `TEST_DATABASE_URL`, etc.).

---

## 2. Migrations Verification

Migrations applied cleanly using `ops/migrate.py`:
1. `001_initial_schema.sql` (legacy tables preserved)
2. `002_platform_core.sql` (all new platform tables created)

**How verified:**
- Executed `python ops/migrate.py` against PostgreSQL.
- Both migrations applied successfully in individual transactions with SHA-256 checksums recorded in `schema_migrations`.
- Executed a second time to verify idempotency: all previously applied files were safely skipped.

---

## 3. Invariants Addressed in Phase 0

| Invariant | Status | Mechanism |
|---|---|---|
| **I6** (Tenant Isolation) | Implemented | RLS policies enabled across all tenant tables checking `current_setting('app.tenant_id')` or bypass flag. Staff endpoints resolve tenant from store ID in path with 404 for non-members. |
| **I8** (Append-Only Ledger) | Implemented | `prevent_stock_movement_mutation` PostgreSQL trigger installed on `stock_movements`, raising an exception on any `UPDATE` or `DELETE`. Hash-chain head table `store_chain_heads` created. |

---

## 4. Manual Verification Steps

You can verify Phase 0 with the following steps:

### A. Run Migrations:
```bash
python ops/migrate.py
```
Expected output:
```
🔄 [MIGRATE] Connecting to database: ...
  ⏭️  Skipping already applied migration: 001_initial_schema.sql
  ⏭️  Skipping already applied migration: 002_platform_core.sql
✨ [MIGRATE] All migrations are up to date.
```

### B. Verify Auth Endpoints via API (Start Server):
```bash
uvicorn backend.main:app --port 8000
```

1. **Staff Signup:**
   ```bash
   curl -X POST http://localhost:8000/api/auth/signup \
     -H "Content-Type: application/json" \
     -d '{"email":"owner@teststore.com","password":"Password123!","name":"Test Owner","business_name":"Fresh Mart"}'
   ```
   *Returns 200 with JWT token, user info, and active tenant.*

2. **Staff Login:**
   ```bash
   curl -X POST http://localhost:8000/api/auth/login \
     -H "Content-Type: application/json" \
     -d '{"email":"owner@teststore.com","password":"Password123!"}'
   ```
   *Returns 200 with staff JWT token.*

3. **Check Profile (`/api/auth/me`):**
   ```bash
   curl http://localhost:8000/api/auth/me \
     -H "Authorization: Bearer <TOKEN_FROM_STEP_2>"
   ```
   *Returns 200 with user profile and owner membership.*

4. **Customer Phone OTP Request (Dev Mode):**
   ```bash
   curl -X POST http://localhost:8000/api/auth/otp/request \
     -H "Content-Type: application/json" \
     -d '{"phone":"+919876543210"}'
   ```
   *Returns 200 and logs dev OTP `123456`.*

5. **Customer Phone OTP Verify (Dev Mode):**
   ```bash
   curl -X POST http://localhost:8000/api/auth/otp/verify \
     -H "Content-Type: application/json" \
     -d '{"phone":"+919876543210","code":"123456"}'
   ```
   *Returns 200 with customer JWT token.*

---

## 5. Deviations from the Plan

None. Everything was implemented exactly according to §4, §5, §6, and §13 Phase 0 specifications.

---

## 6. Open Questions / Notes for Kshitij

1. **Database Role for RLS:** Migration 002 creates the role `cartpilot_app` with default password `cartpilot_pass` and grants table/sequence permissions in schema `public`. In production, remember to change the role's password and set `DATABASE_URL=postgresql://cartpilot_app:<pass>@...`.
2. **Git Ground Rule:** As agreed, no git commands (`git commit`, `git push`, branch creation) were executed. All changes are uncommitted and waiting for your review.
3. **Tests:** Written in `tests/platform/test_phase0_foundations.py`, but the test suite was not run per Ground Rule 2.
