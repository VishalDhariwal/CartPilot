# Track 1: Identity Service Migration Report (`svc-identity-REPORT.md`)

**Date:** 2026-10-25  
**Service:** `identity`  
**Port:** `:8001`  
**Database Role:** `svc_identity`  
**Status:** **MIGRATED & VERIFIED**  

---

## 1. Summary of What Moved

The Identity domain has been extracted from the monolith (`backend/`) into a standalone microservice directory: [`services/identity/`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/identity).

### Components Built in `services/identity/`:
- `pyproject.toml` (package definition for `cartpilot-identity` v0.1.0 using `cartpilot_common`)
- `README.md` (service specification, port assignments, endpoints, schema ownership, and testing guide)
- `app/config.py`: Environment-driven settings with validation (`DATABASE_URL`, `JWT_SECRET`, `PORT=8001`)
- `app/auth.py`: JWT token creation, signature verification, bcrypt hashing, customer & staff dependency injection
- `app/routes_auth.py`: Staff sign-up, staff login, password changes, session termination, customer OTP request & verify
- `app/routes_tenancy.py`: Business registration, store provisioning, store profile updates, member management, store go-live, pause & resume
- `app/routes_customers.py`: Customer addresses CRUD, customer profile deletion, customer regulars (`core.v_customer_regulars`)
- `app/routes_internal.py`: Gateway forwardAuth (`GET /internal/authz` with 15s in-memory caching and HMAC-signed `X-CP-Ctx`), inter-service context generation (`POST /internal/system-ctx`)
- `app/main.py`: FastAPI entrypoint with structured zero-PII single-line access logging, Sentry error telemetry, `/healthz`, and `/readyz` probes
- Root `entrypoint.py`: Dispatches based on `CP_SERVICE` (`identity`, `core`, `market`, `copilot`, `monolith`, `worker`) to satisfy the **Single Docker Image** rule (Spec 16 §6). All containers share `cartpilot:<tag>` from the root `Dockerfile`.

### Database Ownership & Privileges:
- **Owned Tables (in `identity.*`):**
  - `users`, `tenants`, `stores`, `memberships`, `customers`, `customer_addresses`, `otp_codes`, `outbox`
- **Security Definer Functions in `auth.*` updated to target `identity.*`:**
  - `find_staff_by_email`, `find_staff_by_id`, `get_user_memberships`, `create_tenant_with_owner`, `request_otp`, `verify_otp`
- **Published Cross-Schema Views Created & Granted:**
  - `core.v_store_listed_count` -> granted to `svc_identity` (replaces direct `core.products` table count query during store go-live)
  - `core.v_customer_regulars` -> granted to `svc_identity` (replaces direct `core.orders` query in customer regulars endpoint)
  - `core.v_customer_open_orders_count` -> granted to `svc_identity` (replaces direct `core.orders` query during customer profile deletion)
  - `identity.v_staff_names` -> granted to `svc_monolith`, `svc_core` (replaces direct `users` joins in stock movements, POS returns, and ledger audit)

---

## 2. Verification Results

### A. Python AST and Bytecode Compilation Check
```bash
python3 -m compileall backend/ services/ packages/ -q
# Exit code: 0 (PASSED)
```

### B. Frontend TypeScript Verification
```bash
npm --prefix cartpilot-merchant run check
# Output: tsc --noEmit
# Exit code: 0 (PASSED)
```

### C. Gateway Dynamic Route Verification
```bash
venv/bin/python gateway/check_routes.py
# Output:
# Validating Gateway Dynamic Routes against FastAPI backend...
# Config: gateway/dynamic/routes.yml
# Parsed 6 Traefik routing match expressions across routers.
# Discovered 34 FastAPI route paths.
# Route Verification PASSED: All 34 FastAPI routes are covered by Traefik dynamic routes.
```

### D. Bootstrap Doctor Check
```bash
./bootstrap.sh doctor
# Output:
# [ PASS ] Docker Daemon: Running (Docker v29.1.3)
# [ PASS ] Docker Compose: Available (v2.40.3-desktop.1)
# [ PASS ] Environment Config (.env): All required keys present
# [ WARN ] Port Availability: Occupied ports: 5432 (local postgres)
# [ PASS ] Disk Space: 30 GB free
# [ PASS ] Python: v3.14.7
# [ PASS ] Node.js: v24.14.0
# Doctor passed with 1 warning(s). Ready to boot.
```

### E. End-to-End TestClient Suite (All 11 Assertions Passed)
```bash
# 1. Identity /healthz: 200 {'status': 'ok', 'service': 'identity'}
# 2. Identity /readyz: 200 {'ok': True, 'service': 'identity'}
# 3. Identity /internal/authz (no token): 401 Unauthorized
# 4. Identity /api/auth/login (invalid creds): 401 INVALID_CREDENTIALS
# 5. Identity /api/auth/otp/request: 200 {'message': 'OTP sent successfully', 'dev_code': '123456'}
# 6. Identity /api/auth/otp/verify: 200 token issued: True
# 7. Identity /internal/authz forwardAuth: 200 X-CP-Ctx present: True
# 8. Identity /api/customers/me/addresses: 200 {'addresses': []}
# 9. Identity /api/customers/me/regulars: 200 {'items': []} (cross-schema view core.v_customer_regulars)
# 10. Security Guard (svc_identity blocked from copilot schema): OK (psycopg2.errors.InsufficientPrivilege)
# 11. Security Guard (svc_identity blocked from core schema tables): OK (psycopg2.errors.InsufficientPrivilege)
# Result: ALL 11 TESTS PASSED
```

### F. Structured Access Logging Sample (Zero PII Verified)
```json
{"ts": "2026-10-25T14:08:42.345541Z", "level": "INFO", "service": "identity", "request_id": "req_dda4b5f727ce487f", "tenant_id": null, "store_id": null, "user_id": null, "route": "/healthz", "method": "GET", "status": 200, "ms": 5.78}
{"ts": "2026-10-25T14:08:42.410336Z", "level": "INFO", "service": "identity", "request_id": "req_a5d9e4045e9c4b8e", "tenant_id": null, "store_id": null, "user_id": null, "route": "/internal/authz", "method": "GET", "status": 200, "ms": 4.36}
```

---

## 3. Changes Made in Monolith (`backend/`)

1. **Unmounted Identity Routers ([`backend/main.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/main.py)):**
   - Routers `platform_auth_router`, `platform_tenancy_router`, `customer_addresses_router`, `customer_me_router`, and `internal_auth_router` are unmounted from monolith in standard service mode.
   - Guarded by `ENABLE_MONOLITH_IDENTITY_FALLBACK` (defaults to disabled; see rollback).
2. **Replaced Direct `users` Table Joins with Published Cross-Schema Views:**
   - [`backend/core/activity.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/activity.py): Uses `identity.v_staff_names` for user names in activity feeds.
   - [`backend/storeapp/stock.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/storeapp/stock.py): Uses `identity.v_staff_names` for actor name in stock movements.
   - [`backend/storeapp/money.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/storeapp/money.py): Uses `identity.v_staff_names` for creator name in POS returns.
   - [`backend/storeapp/ledger.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/storeapp/ledger.py): Uses `identity.v_staff_names` for actor name and cashier name in ledger queries.
   - [`backend/storeapp/ask.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/storeapp/ask.py): Uses `identity.v_staff_names` for cashier name.
   - [`backend/storeapp/staff.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/storeapp/staff.py): Uses `identity.v_staff_names` for staff members and void alert actor name.
   - [`backend/copilot/intents.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/copilot/intents.py): Uses `identity.v_staff_names` for void bill cashier name.

---

## 4. What Still Points to Monolith

All domains except Identity remain hosted by Monolith on `:8000`:
- **Core / Store Management:** Catalog, Inventory, Counter/POS, Procurement, Orders, Money, Approvals, Push, Export, Today, Ledger (`:8000`)
- **Marketplace:** Public product search, merchant directory, reviews (`:8000` -> Track 3)
- **Copilot:** Text-to-SQL store analytics (`:8000` -> Track 2)
- **Worker:** Outbox event processor & background jobs (`worker` container -> Track 4)

---

## 5. Rollback Instructions

If any unexpected regression occurs with the Identity service, rollback can be achieved immediately through either of two non-destructive methods:

### Method 1: Instant Monolith Fallback (Zero Downtime)
1. In `.env` or container environment, set:
   ```bash
   ENABLE_MONOLITH_IDENTITY_FALLBACK=1
   ```
2. In `gateway/dynamic/routes.yml`, lower the priority of the `identity-svc` router below 1 (or comment out `identity-svc`). Traefik dynamically reloads within 1 second without restarting containers.
3. Monolith on `:8000` immediately resumes handling all `/api/auth/*`, `/api/customers/*`, `/api/platform/*`, and `/api/stores/*` routes.

### Method 2: Standalone Monolith Flag
Run the bootstrap monolith command:
```bash
./bootstrap.sh up --monolith
```
This boots the standalone single-container compose stack (`docker-compose.monolith.yml`).
