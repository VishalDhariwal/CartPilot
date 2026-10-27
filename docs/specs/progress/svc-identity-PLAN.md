# Track 1 Plan: Identity Service (`services/identity/`)

**Date:** 2026-10-25  
**Author:** Implementing Agent  
**Spec Reference:** [16_SERVICES_ARCHITECTURE_PLAN.md §2.1, §2.2, §3.1, §11 Track 1](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docs/specs/16_SERVICES_ARCHITECTURE_PLAN.md)

---

## 1. Objective

Extract all Identity, Authentication, Tenancy & Store lifecycle operations from the monolith into a dedicated standalone service: `services/identity/`.

Identity is the foundation of the microservices architecture because it owns user credentials, authenticates clients, verifies store memberships, and **signs the request context (`X-CP-Ctx`)** that all downstream services depend on.

---

## 2. Service Scope & Boundaries

### 2.1 Owned Schema & Tables
* **Schema:** `identity`
* **Tables:**
  - `identity.tenants`
  - `identity.stores`
  - `identity.memberships`
  - `identity.users`
  - `identity.customers`
  - `identity.customer_addresses`
  - `identity.otp_codes`
  - `identity.outbox`
* **DB Login:** `svc_identity` (`search_path = identity, sec, public`)

### 2.2 Published Cross-Schema Views (Read by other services)
* `identity.v_store_profile`: Store settings, status, slug (used by Core & Gateway)
* `identity.v_public_stores`: Public active store directory
* `identity.v_staff_names`: Staff name/email/phone for store ledger & activity without exposing credentials

### 2.3 Routes Served by Identity (Port 8001)

| Monolith Source | Gateway Rule | Target Endpoint | Description |
|---|---|---|---|
| `backend/auth/routes.py` | Priority 100: `/api/auth/*` | `POST /api/auth/signup` | Staff signup |
| `backend/auth/routes.py` | Priority 100: `/api/auth/*` | `POST /api/auth/login` | Staff email/password login |
| `backend/auth/routes.py` | Priority 100: `/api/auth/*` | `POST /api/auth/change-password` | Change staff password |
| `backend/auth/routes.py` | Priority 100: `/api/auth/*` | `POST /api/auth/logout-all` | Invalidate all tokens via `token_version` |
| `backend/auth/routes.py` | Priority 100: `/api/auth/*` | `POST /api/auth/otp/request` | Shopper phone OTP generation |
| `backend/auth/routes.py` | Priority 100: `/api/auth/*` | `POST /api/auth/otp/verify` | Shopper phone OTP verification |
| `backend/auth/routes.py` | Priority 100: `/api/auth/*` | `GET /api/auth/me` | Fetch active user profile & memberships |
| `backend/auth/routes.py` | Priority 100: `/api/auth/*` | `DELETE /api/auth/me` | Customer account deletion |
| `backend/customers/addresses.py` | Priority 100: `/api/customers/*` | `/api/customers/{id}/addresses*` | Customer address management |
| `backend/customers/addresses.py` | Priority 100: `/api/customers/*` | `/api/customers/me*` | Customer profile & regular orders |
| `backend/tenancy/routes.py` | Priority 100: `/api/platform/*` | `GET /api/platform/tenants` | Platform admin tenant review |
| `backend/tenancy/routes.py` | Priority 100: `/api/platform/*` | `POST /api/platform/tenants/{id}/approve` | Platform admin tenant approval |
| `backend/tenancy/routes.py` | Priority 95: `POST /api/stores` | `POST /api/stores` | Store creation |
| `backend/tenancy/routes.py` | Priority 95: `^/api/stores/{id}$` | `GET /api/stores/{id}` | Store profile lookup |
| `backend/tenancy/routes.py` | Priority 95: `^/api/stores/{id}$` | `PATCH /api/stores/{id}` | Store profile update |
| `backend/tenancy/routes.py` | Priority 95: `^/api/stores/{id}/(members\|go-live\|pause\|resume)` | `/api/stores/{id}/members*` | Store team & role management |
| `backend/tenancy/routes.py` | Priority 95: `^/api/stores/{id}/(members\|go-live\|pause\|resume)` | `/api/stores/{id}/go-live` | Activate store for orders |
| `backend/tenancy/routes.py` | Priority 95: `^/api/stores/{id}/(members\|go-live\|pause\|resume)` | `/api/stores/{id}/pause` | Pause store operations |
| `backend/tenancy/routes.py` | Priority 95: `^/api/stores/{id}/(members\|go-live\|pause\|resume)` | `/api/stores/{id}/resume` | Resume store operations |
| `backend/auth/routes_internal.py` | Priority 1000: Block external | `GET /internal/authz` | Traefik forwardAuth handler |
| `backend/auth/routes_internal.py` | Priority 1000: Block external | `POST /internal/system-ctx` | Worker system context minter |
| Service Root | – | `GET /healthz`, `GET /readyz`, `GET /metrics` | Process readiness & health |

---

## 3. Directory Layout (`services/identity/`)

```
services/
  identity/
    Dockerfile
    pyproject.toml
    README.md
    app/
      __init__.py
      main.py                  # FastAPI application running on :8001
      config.py                # Identity service configuration (JWT, HMAC, DB)
      auth.py                  # JWT validation, password hashing, context helpers
      routes_auth.py           # Staff/shopper login, OTP, token management
      routes_tenancy.py        # Store CRUD, go-live, team/role management
      routes_customers.py      # Customer address and profile management
      routes_internal.py       # ForwardAuth and system context minters
    migrations/                # Identity-specific migrations
```

---

## 4. Shared Package Integration

`services/identity` imports infrastructure from `cartpilot_common`:
* `cartpilot_common.errors`: `PlatformError`, `NotFoundError`, `UnauthorizedError`, `ForbiddenError`, `ConflictError`
* `cartpilot_common.ids`: `new_id`
* `cartpilot_common.outbox`: `emit` (with `schema="identity"`)
* `cartpilot_common.db`: `sign_context`, `transaction(service_role="svc_identity")`
* `cartpilot_common.logging`: `get_logger`, `format_access_log`
* `cartpilot_common.tracing`: `init_tracing`

---

## 5. Event Publishing

Identity emits lifecycle events to `identity.outbox`:
* `store.updated`: Name, address, or coordinates change
* `store.status_changed`: Store goes live, pauses, or resumes
* `tenant.created`: New merchant registered
* `membership.changed`: Staff role or store assigned/revoked
* `user.updated`: User profile or password change

---

## 6. Monolith Changes in this Track

1. **`require_store_access`:** When request carries `X-CP-Ctx` minted by Identity, read verified role directly from it without querying `identity.memberships`.
2. **Staff Names:** Change remaining direct `users` joins in monolith reporting/ledger to `identity.v_staff_names`.
3. **Unmount Moved Routers:** Unmount `platform_auth_router`, `platform_tenancy_router`, and `customer_addresses_router` from `backend/main.py`.

---

## 7. Gateway Wiring

In `gateway/dynamic/routes.yml`:
* Point `/api/auth/*`, `/api/customers/*`, `/api/platform/*`, `POST /api/stores`, `^/api/stores/{id}$`, and `^/api/stores/{id}/(members|go-live|pause|resume)` to `http://identity:8001`.
* Enable `forwardAuth` middleware pointing to `http://identity:8001/internal/authz`.
* Keep monolith catch-all for all other routes.

---

## 8. Rollback Plan

If any issue occurs during verification:
1. Re-mount the routers in `backend/main.py`.
2. Disable the Identity router rules in `gateway/dynamic/routes.yml` so all traffic falls back to the monolith.
