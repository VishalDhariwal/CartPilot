# Services Status & Baseline Audit (Phases 1 & 2)

**Date:** 2026-10-25  
**Auditor:** Implementing Agent  
**Context:** Pre-flight status check before starting Track 0 per [16_SERVICES_ARCHITECTURE_PLAN.md](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docs/specs/16_SERVICES_ARCHITECTURE_PLAN.md) Section 11.

---

## 1. Database Architecture & Schemas

PostgreSQL 16 is live with all required service schemas created and tables partitioned away from `public`.

| Schema | Table Count | Notes / Key Tables |
|---|---|---|
| `identity` | 11 | `tenants`, `stores`, `memberships`, `users`, `customers`, `customer_addresses`, `otp_codes`, `outbox` |
| `core` | 45 | Catalog, SKUs, Inventory, Orders, Counter/POS, Procurement, Money, Ops, `outbox` |
| `market` | 5 | `listing_search`, `store_directory`, `order_ratings`, `ratable_orders`, `outbox` |
| `copilot` | 18 | `copilot_conversations`, `copilot_messages`, 16 live analytics views |
| `platform` | 2 | `worker_heartbeats`, `event_consumers` |
| `sec` | 2 | `context_keys`, `admin_audit` |
| `legacy` | 18 | Unused/deprecated legacy demo tables |
| `public` | 2 | `schema_migrations`, `applied_migrations` |

### Database Roles & Privileges
All 7 per-service roles + `cp_migrator` and `cartpilot_copilot` exist with `NOSUPERUSER NOBYPASSRLS`:
- `svc_identity`: full CRUD on `identity.*`, execute `sec.*`
- `svc_core`: full CRUD on `core.*`, read published views `identity.v_*`
- `svc_market`: full CRUD on `market.*`, read `identity.v_public_stores`
- `svc_copilot`: CRUD on `copilot_conversations`/`copilot_messages`, SELECT on copilot views
- `svc_worker_core`: worker role for core jobs
- `svc_worker_market`: worker role for market indexing
- `svc_monolith`: transition role with wide `search_path = core, identity, market, copilot, platform, sec`
- `cp_migrator`: DDL migrations executor

### Context Security & Functions (`sec`)
- Context keys stored securely in `sec.context_keys` (inaccessible to service roles).
- Verified functions: `sec.ctx_tenant()`, `sec.ctx_store()`, `sec.ctx_user()`, `sec.ctx_role()`, `sec.ctx_kind()`, `sec.ctx_aud()`.
- RLS enabled & forced on all tenant-owned tables in `core`, `identity`, and `market`.
- `run_security_guard_checks()` passes with **0 failures**.

### Published Cross-Schema Views
- `identity.v_store_profile`: store details (id, tenant_id, name, slug, settings, is_active)
- `identity.v_public_stores`: public merchant directory
- `identity.v_staff_names`: staff display names for activity/ledger without exposing user credentials
- Contracts published in [`docs/architecture/contracts.md`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docs/architecture/contracts.md).

---

## 2. Infrastructure & Control Plane

- **Gateway:** Traefik v3 configuration in [`gateway/traefik.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/gateway/traefik.yml), middlewares in [`gateway/dynamic/middlewares.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/gateway/dynamic/middlewares.yml), route maps in [`gateway/dynamic/routes.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/gateway/dynamic/routes.yml).
- **Redis 7:** Ready on `:6379` for stream dispatching.
- **Control Plane ([`bootstrap.sh`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/bootstrap.sh)):**
  - Subcommands: `doctor`, `up`, `down`, `restart`, `migrate`, `seed`, `status`, `logs`, `smoke`, `rebuild-read-models`.
  - Supports `--monolith` rollback flag.
- **Logging:** Structured single-line JSON logging active with `request_id`, `tenant_id`, `store_id`, `service`.

---

## 3. Differences / Observations from Initial Spec

1. `applied_migrations` table was added alongside `schema_migrations` in [`ops/migrate.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/ops/migrate.py) to track categorized migrations (baseline, platform, service) idempotently.
2. `backend/auth/routes_internal.py` was prototyped with `GET /internal/authz` and `POST /internal/system-ctx` during Phase 3 exploration; this will be formalized and moved to `services/identity/` in Track 1.
3. Monolith currently runs with `svc_monolith` credentials and search path, ensuring zero runtime breakages.

---

## 4. Service Migration Tracks Status

| Track | Service | Port | Status | Routes / Components Moved | Tables Owned | Notes |
| Track 0 | `cartpilot_common` | N/A | **COMPLETED** | `packages/cartpilot_common` (v0.1.0) installed; errors, pricing, ids, units, outbox, context, db, logging, tracing, event schemas | N/A | Adopted by monolith & all services |
| Track 1 | `identity` | `:8001` | **MIGRATED** | `services/identity/` (FastAPI): `/api/auth/*`, `/api/customers/*`, `/api/platform/*`, `POST/GET/PUT /api/stores`, `GET /internal/authz`, `POST /internal/system-ctx` | `identity.users`, `identity.tenants`, `identity.stores`, `identity.memberships`, `identity.customers`, `identity.customer_addresses`, `identity.otp_codes`, `identity.outbox` | Monolith unmounted identity routers; Traefik forwardAuth active; all 11 verification tests pass |
| Track 2 | `copilot` | `:8004` | **MIGRATED** | `services/copilot/` (FastAPI): `/api/stores/{store_id}/ask*` (ask, status, consent, conversations, schema) | `copilot.copilot_conversations`, `copilot.copilot_messages`, 16 read-only analytics views | Monolith unmounted copilot router; Traefik copilot-ask-router active; all 10 verification tests pass |
| Track 3 | `market` | `:8003` | **MIGRATED** | `services/market/` (FastAPI): `/api/market/*`, `/mcp*`, `/api/orders/{id}/rat(e\|ing)`, `/.well-known/ucp`, `/llms.txt` | `market.listing_search`, `market.store_directory`, `market.order_ratings`, `market.ratable_orders`, `market.outbox` | Zero Core Reads enforced; Monolith unmounted marketplace router; Traefik market routers active; all 10 verification tests pass |
| Track 4 | `worker` | N/A | **MIGRATED** | `services/workers/`: Multi-schema outbox dispatcher, Redis stream consumer with idempotency (`platform.event_consumers`) and DLQ (`cp.dlq`), market indexer (<3s read models), web push notifier, periodic core jobs, multi-worker supervisor | `platform.worker_heartbeats`, `platform.event_consumers` | Monolith workers delegated to `services.workers`; `bootstrap.sh status` displays per-worker heartbeats, outbox lag by schema, DLQ size; all 10 verification tests pass |
| Track 5 | `core` | `:8002` | **MIGRATED** | `services/core/` (FastAPI): `/api/stores/{store_id}/*` (catalog, inventory, pos, store orders, procurement, money, approvals, ops, ledger), `/api/orders*`, `/api/push*`, `/webhook*` | `core.*` (45 tables) | Monolith unmounted all store routes; Traefik core routers active; all 12 verification tests pass |
| Track 6 | `monolith` | `:8000` | **RETIRED** | Monolith retired; catch-all router removed; Traefik routes 100% of traffic via domain routers; legacy single-merchant demo routes only available via compose profile `--with-legacy` | `legacy.*` (18 tables) | Full microservices architecture live (`identity`, `core`, `market`, `copilot`, `workers`); rollback capability preserved via `--monolith` |

---

## 5. Residual Coupling & View Contracts
- `services/identity` reads cross-schema views:
  - `core.v_store_listed_count`: Checks product count before store go-live.
  - `core.v_customer_regulars`: Returns customer top 10 purchased items.
  - `core.v_customer_open_orders_count`: Guards customer profile deletion if open orders exist.
- Monolith reads cross-schema view:
  - `identity.v_staff_names`: For staff names in stock history, money returns, POS ledger, activity audit.
- Traefik forwardAuth:
  - Protects private routes via `http://identity:8001/internal/authz` and strips incoming `X-CP-Ctx` before passing signed token.

