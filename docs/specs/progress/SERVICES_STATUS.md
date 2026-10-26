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
| `inventory` | 9 | `stock_levels`, `stock_movements`, `stock_holds`, `batches`, `repacks`, `stock_counts`, `count_items`, `sellable_rules`, `outbox` |
| `catalog` | 13 | `categories`, `products`, `store_products`, `price_history`, `price_changes`, `import_jobs`, `import_rows`, `sku_categories`, `product_families`, `sku_counters`, `tenant_skus`, `sku_aliases`, `outbox` |
| `procurement` | 9 | `suppliers`, `supplier_products`, `purchase_orders`, `po_items`, `goods_receipts`, `grn_items`, `supplier_payments`, `supplier_returns`, `outbox` |
| `orders` | 6 | `orders`, `order_items`, `order_events`, `order_issues`, `processed_webhooks`, `outbox` |
| `core` | 12 | Counter/POS, Money/Ledger, Approvals, Ops, `outbox` |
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

## 6. Spec 17: Store Core Decomposition Tracks Status

| Track | Service | Port | Schema | Status | Description |
|---|---|---|---|---|---|
| **Track C0** | `core` (Seams) | `:8002` | `core` | **COMPLETED** | Physical folder reorganization (`services/core/app/*`), uniform activity logging, branch-by-abstraction in-process clients, outbox producers, CORS centralization. |
| **Track C1** | `inventory` | `:8006` | `inventory` | **COMPLETED** | Sovereign stock writer (`record_movement`), 8 stock tables migrated, SHA-256 hash chaining, synchronous reservation protocol (`/internal/reservations`), 30s background hold sweeper, event-driven stock ingestion (`worker-inventory-consumer`), contract views `v_stock_levels`/`v_movements`, gateway router (`inventory-stock-router`, priority 85). |
| **Track C2** | `catalog` | `:8005` | `catalog` | **COMPLETED** | Standalone Catalog microservice: 12 catalog tables moved to `catalog` schema under role `svc_catalog`, canonical SKUs, price history, automated markdown/revert internal API (`/internal/price-changes`), bulk price change, CSV import & commit, event-driven opening stock (`catalog.item_added`), contract views `v_store_prices`/`v_items`/`v_price_history`, gateway router (`catalog-router`, priority 85). |
| **Track C3** | `procurement` | `:8009` | `procurement` | **COMPLETED** | Standalone Procurement microservice: 8 procurement tables moved to `procurement` schema under role `svc_procurement`, supplier catalog, PO lifecycle, GRN goods receipt, supplier returns, dues & payments, decoupled stock writes via `procurement.goods_received` & `procurement.supplier_return_recorded`, internal draft PO API (`/internal/purchase-orders`), contract views `v_receipts`/`v_supplier_dues`, gateway router (`procurement-router`, priority 85). |
| **Track C4** | `orders` | `:8008` | `orders` | **COMPLETED** | Standalone Orders microservice (:8008) under `svc_orders` and schema `orders`: 5 tables + sequence + outbox relocated, synchronous reservation protocol with `inventory`, open-ended hold on `CONFIRMED`, event-driven stock conversion to `SALE_ONLINE` on completion, pickup code verification, issue reporting & resolution, payment webhooks deduplication, contract views `v_orders`/`v_order_lines`, 3 gateway routers (`orders-stores-router`, `orders-customer-router`, `orders-webhook-router`). |
| **Track C5** | `pos` | `:8007` | `pos` | **COMPLETED** | Standalone Point of Sale microservice (:8007) under `svc_pos` and schema `pos`: 5 tables relocated (`pos_sales`, `pos_sale_items`, `pos_returns`, `pos_return_items`, `approval_requests`), dedicated `pos.outbox`, decoupled stock writes via `pos.sale_recorded` & `pos.return_recorded`, live bill quote & sale with exact total match, `client_txn_id` idempotency, offline sync with historical price check, discount approval workflow, bill returns & restock, held bills lifecycle, contract views `v_sales`/`v_sale_lines`/`v_returns`, gateway router `pos-router` (priority 85). |
| **Track C6** | `storeops` | `:8002` | `storeops` | **COMPLETED** | Standalone Store Ops microservice (:8002) under `svc_storeops` and schema `storeops`: 7 base tables relocated (`day_closings`, `expenses`, `ops_actions`, `ops_policies`, `push_subscriptions`, `store_activity`, `outbox`), `core.outbox` INSTEAD OF INSERT rule, zero write grants outside storeops, 16 copilot views rebuilt (all 4 safety checks pass), money reconciliations & day close, expenses CRUD, staff approvals bell aggregator, activity logging, executive dashboard, streaming CSV exports, cross-service consistency checker (`ops/scripts/check_cross_service_consistency.py`). |


