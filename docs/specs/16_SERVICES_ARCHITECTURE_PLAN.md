# 16 — Services Architecture & Migration Plan

**For:** the implementing agent
**Replaces:** the earlier 8-service microservices draft. Its `bootstrap.sh` idea and strangler-fig approach are kept; the service split, data rules and security model are changed for the reasons below.
**Depends on:** `15_TENANT_ISOLATION_AND_SKU_PLAN.md` Part A (signed context, per-role DB logins). This plan includes the parts of it that are needed (Phase 1). Don't build a second, different context system.

---

## 0. Ground rules

1. **Don't commit or push anything.** The owner does all git work.
2. **Don't run test suites, `./bootstrap.sh smoke`, or any test command without the owner's permission.** You may run `./bootstrap.sh doctor`, `up`, `status` and `logs` to check that things boot. `tsc --noEmit` and Python `ast.parse` checks are fine.
3. **The app must keep working after every phase.** Each phase ends with the same features working through the gateway as before it: counter billing (incl. offline sync), online orders, the marketplace, Ask CartPilot, workers.
4. **Never change how money, stock or availability are calculated** while moving code. Move code; don't rewrite it. The single sources stay:
   - `core/pricing.py`
   - `inventory/availability.py`
   - `inventory/service.py::record_movement`
5. **Keep table names as they are** (`outbox`, `goods_receipts`, `reservations`, `stock_movements`, …). Moving a table to a schema is allowed; renaming is not.
6. Every migration is idempotent and has a dry-run note in its header.
7. **One service at a time.** Never change several services in one go. For each service:
   1. write its plan;
   2. build it in its own folder;
   3. switch the gateway to it;
   4. write a report;
   5. **stop and wait for the owner's OK** before starting the next service.
   The rest of the app keeps running from the monolith in the meantime. See section 11, "Service tracks".

---

## 1. Why this shape

- **Money and stock must stay atomic.** Today a counter bill and its stock change, an online order and its reservation, and a goods receipt and its stock increase are each saved in **one database transaction**. `record_movement` is called inside the caller's transaction from 17 places, and the stock ledger's hash chain needs a single writer. Splitting Inventory from POS/Orders/Procurement would turn all of those into distributed transactions (sagas) for no business gain today. So they stay together in **Store Core**.
- **What really needs to be separate:**
  1. **Identity**, because it holds credentials and decides who is who.
  2. **Marketplace**, because it's public, read-heavy, and must scale and fail on its own without touching billing.
  3. **Copilot**, because it runs AI-generated SQL and must use isolated, read-only credentials.
  4. **Workers**, because they're long-running loops and must not run inside API processes.
- **Later splits are possible.** Store Core is organized internally by module (catalog, inventory, pos, orders, procurement, money, ops). If one ever needs its own deployable (e.g. POS sync load), the same lines can be cut later.

---

## 2. Target architecture

```
                  ┌────────────── Clients ──────────────┐
                  │ Store app / POS (PWA) │ Shopper site │ MCP agents
                  └──────────────┬────────────────────────┘
                                 │ :8000
                     ┌───────────▼────────────┐
                     │  Gateway (Traefik v3)  │  routing, CORS, rate limits, request id,
                     │  forwardAuth → Identity│  strips client X-CP-* headers
                     └───┬───────┬────────┬───┴──────────┐
                         │       │        │              │
                ┌────────▼┐ ┌────▼─────┐ ┌▼──────────┐ ┌─▼────────┐
                │Identity │ │Store Core│ │Marketplace│ │ Copilot  │
                │ :8001   │ │  :8002   │ │  :8003    │ │  :8004   │
                └────┬────┘ └────┬─────┘ └────┬──────┘ └────┬─────┘
                     │           │            │             │ (read-only role)
         ┌───────────┴───────────┴────────────┴─────────────┴───────┐
         │ PostgreSQL 16 — one instance, one schema + one login per  │
         │ service: identity, core, market, copilot, platform, sec,  │
         │ legacy                                                    │
         └───────────┬──────────────────────────────────────────────┘
                     │ outbox tables (per schema)
              ┌──────▼──────┐     ┌─────────────────┐
              │ Dispatcher  ├────►│ Redis 7 Streams │──► consumers (workers)
              └─────────────┘     └─────────────────┘
   Workers: core-worker (reservations, ops scans, markdown revert, reconcile),
            market-indexer (listing read model), notifier (web push), dispatcher
```

### 2.1 Services

| Service | Port | Owns (domain) | Schema |
|---|---|---|---|
| **Gateway** | 8000 | Routing, CORS, rate limits, request id, auth hand-off. Serves the built frontend in prod. | none |
| **Identity** | 8001 | Staff login, customer OTP login, JWT, password reset, logout-all, tenants, stores (profile/settings/status), memberships/roles, platform admin, customer profile + addresses, **signing the request context** | `identity` |
| **Store Core** | 8002 | Catalog & SKUs, store products & prices, inventory & ledger, counts, repack, batches, POS & returns, online orders (store side **and** customer order placement), reservations, procurement, buying, money (day close, expenses, supplier payments, GST), approvals, activity log, ops agent, issues, today/stock/ledger/export pages, push subscriptions | `core` |
| **Marketplace** | 8003 | Public store directory, search, suggest, product pages, shopper assistant chat, **listing read model**, ratings (shopper-written), MCP server | `market` |
| **Copilot** | 8004 | Ask CartPilot (text-to-SQL), conversations | `copilot` (views + its tables) |
| **Workers** | – | Dispatcher, core-worker, market-indexer, notifier | uses the owning service's login |

Legacy routes (`backend/api/routes_*`, growth/console/ingest/checkout demo) are **not** part of any service. They stay in a `legacy` container that only starts with `./bootstrap.sh up --with-legacy` and `ENABLE_LEGACY_API=true`, against the `legacy` schema.

### 2.2 Route map (gateway)

Rules are evaluated in priority order (highest first). `{id}` = `[^/]+`.

| Priority | Path rule | Service |
|---|---|---|
| 100 | `/api/auth/*`, `/api/customers/*`, `/api/platform/*` | Identity |
| 95 | `POST /api/stores` (create), `^/api/stores/{id}$`, `^/api/stores/{id}/(members\|go-live\|pause\|resume)(/.*)?$` | Identity |
| 90 | `^/api/stores/{id}/ask(/.*)?$` | Copilot |
| 80 | `^/api/stores/{id}/.*` (everything else) | Store Core |
| 80 | `/api/orders*` (customer orders), `/api/push/*` | Store Core |
| 70 | `/api/market/*`, `/mcp*` | Marketplace |
| 60 | `/api/payments/webhook*` (kept, payments out of scope) | Store Core |
| 10 | `/` and assets | frontend (Vite dev server in dev, static nginx in prod) |
| – | `/healthz`, `/readyz` | gateway itself, plus `/<svc>/readyz` aggregated by `bootstrap.sh status` |

Write the route table in `gateway/dynamic/routes.yml`, with a comment per rule naming the backend router files it covers. Generate a check script `gateway/check_routes.py` that loads every FastAPI app's route list and asserts every route path is matched by exactly one gateway rule pointing at the service that serves it. The owner runs it.

---

## 3. Security model

### 3.1 Request context (signed by Identity only)

- The gateway calls Identity's `GET /internal/authz` via **forwardAuth** for every `/api/*` request except the public ones (`/api/market/*`, `/api/auth/*` login/OTP endpoints, `/mcp` public tools).
- Identity:
  1. verifies the JWT (staff or customer, `token_version`);
  2. for `/api/stores/{id}/…` paths, checks the membership and role for that store;
  3. returns `200` with header **`X-CP-Ctx: v1|tenant=…|store=…|user=…|role=…|kind=staff|aud=<service>|exp=<now+60s>|sig=<hmac>`**, using the same format and key as spec 15 A5 plus `aud` and `kind`. A customer request carries `kind=customer|cust=<id>`.
  It returns `401` or `404` (not 403, so it never confirms a store exists) when the check fails. Results are cached in-process for 15 s keyed by (token hash, method, path prefix).
- **The gateway strips any incoming `X-CP-*` header from clients** before forwardAuth, then passes only Identity's `X-CP-Ctx` to the upstream service.
- **Only Identity and Postgres hold the HMAC key.** Identity has it in its env (`CONTEXT_HMAC_KEY`); Postgres has it in `sec.context_keys` (not readable by service logins).
- **Services never verify the signature themselves.** On each request's DB transaction they `set_config('app.ctx', <header>, true)` and read the verified fields back with `SELECT sec.ctx_tenant(), sec.ctx_store(), sec.ctx_user(), sec.ctx_role(), sec.ctx_kind(), sec.ctx_aud()`. If tenant is NULL, the service returns 401. If `aud` isn't this service, it returns 401. `require_store_access` reads the role from these verified values. This replaces today's membership lookups inside Store Core.
- **Service-to-service calls** (rare, see 4.4) forward the caller's `X-CP-Ctx` unchanged. Workers acting for a tenant get a context minted by Identity's `POST /internal/system-ctx` (service token required, logged).

### 3.2 Network

- All services sit on an internal Docker network. Only the gateway publishes a port (8000), plus 3000 for the dev frontend.
- Services bind to `0.0.0.0` inside the network only.
- `/internal/*` routes are rejected by the gateway (priority-1000 rule returns 404), so they're reachable only service-to-service.
- Service-to-service calls carry `X-CP-Service-Token` (a random secret per service, from env) as well, and Identity's internal endpoints require it.

### 3.3 Database logins (one per service)

| Login | Writes | Reads | Notes |
|---|---|---|---|
| `svc_identity` | `identity.*` | `identity.*` | executes `sec.*` functions |
| `svc_core` | `core.*` | `core.*`, published views `identity.v_*` | RLS on every tenant table |
| `svc_market` | `market.*` | `market.*`, `identity.v_public_stores` | no tenant data beyond the public read model |
| `svc_copilot` | `copilot.copilot_conversations`, `copilot.copilot_messages` | `copilot.*` views only | the existing read-only text-to-SQL role stays as is (spec 14) |
| `svc_worker_core` / `svc_worker_market` | as their service | as their service | separate logins so worker access can be told apart in logs |
| `cp_migrator` | DDL | – | migrations only |

- All logins: NOSUPERUSER, NOBYPASSRLS, own no tables.
- RLS policies (spec 15 A5) are attached `TO` these roles.
- **Cross-schema access is read-only, through published views only** (`identity.v_store_profile`, `identity.v_staff_names`, `identity.v_public_stores`, …). Each view is listed in `docs/architecture/contracts.md` with its owner, its consumers and its columns. Writing to another service's schema is impossible because of the grants, not just against convention.

---

## 4. Data ownership

### 4.1 Table → schema mapping (move with `ALTER TABLE … SET SCHEMA`; names unchanged)

- **identity:**
  - `tenants`, `stores`, `memberships`, `users`
  - `customers`, `customer_addresses`, `otp_codes`
  - `outbox` (identity's own)
- **core:**
  - catalog and SKUs: `products`, `categories`, `sku_categories`, `product_families`, `sku_counters`, `tenant_skus`, `sku_aliases`, `store_products`, `price_history`, `price_changes`, `import_jobs`, `import_rows`
  - inventory: `stock_levels`, `stock_movements`, `store_chain_heads`, `reservations`, `batches`, `count_sessions`, `count_lines`, `reconciliation_runs`
  - orders: `orders`, `order_items`, `order_events`, `order_issues`
  - counter: `pos_sales`, `pos_sale_items`, `pos_returns`, `pos_return_items`
  - procurement: `suppliers`, `supplier_products`, `purchase_orders`, `po_items`, `goods_receipts`, `grn_items`, `supplier_payments`, `supplier_returns`
  - money: `expenses`, `day_closings`
  - ops and admin: `approval_requests`, `store_activity`, `ops_policies`, `ops_actions`, `push_subscriptions`
  - payments: `processed_webhooks`
  - `outbox`
- **market:**
  - `listing_search` (read model)
  - `store_directory` (new read model of public store info)
  - `order_ratings`
  - `ratable_orders` (new read model: order id, customer id, store id, completed_at, so ratings never read core)
  - `outbox`
- **copilot:** existing views + `copilot_conversations`, `copilot_messages`.
- **platform:** `worker_heartbeats`, `event_consumers` (per-consumer processed-event ids, see 5.3), `schema_migrations` per service schema.
- **sec:** context keys and functions, `admin_audit` (spec 15).
- **legacy:** every table not listed above (spec 15 A6.5).

**Search path:** each login gets `ALTER ROLE … SET search_path = <own schema>, sec, public`. That lets existing unqualified SQL keep working inside each service.

**Transition period:** while any part of the app still runs from the monolith, a temporary `svc_monolith` login has `search_path = core, identity, market, copilot, platform, sec` so nothing breaks. It's removed at the end of Track 5 (Store Core).

### 4.2 Rules

1. A service writes only its own schema. Reads outside its schema go through published views (Phases 2–5). If a separate database is ever needed, those views get replaced by event-fed read models.
2. **Store Core never reads `identity.memberships` or `identity.users` directly.** Roles come from the verified context (3.1), and staff names for activity, the ledger and so on come from `identity.v_staff_names`.
3. **Marketplace never reads `core.*`.** Everything it shows comes from its read models, filled by events (5.2).
4. **Copilot** keeps its read-only views across `core` and `identity`. Ask CartPilot is analytics over live data, and this is the documented exception, allowed because the role is read-only and RLS-scoped. Record it in `contracts.md`.

### 4.3 Things that move between services (code changes needed)

| Today | Becomes |
|---|---|
| `marketplace/listing_index.py` reads `store_products`, `stock_levels`, `stores`, `categories` directly | Store Core computes the public listing snapshot (`compute_availability` stays in Core) and emits `listing.snapshot`. The market-indexer upserts `market.listing_search` from the event payload only. |
| `marketplace/search.py::get_store_profile_by_slug`, `list_nearby_stores` read `stores` | read `market.store_directory` (filled from `store.updated` / `store.status_changed`) |
| `marketplace/assistant.py` cart total reads `store_products` | uses `market.listing_search` prices (same `line_total` formula, from the shared package) |
| `mcp_server.py` | moves to Marketplace; the checkout hand-off stays a link to the shopper site (no order creation) |
| Customer order creation (`orders/routes_customer.py`) looks the store up by slug in `stores` | stays in Store Core; reads `identity.v_store_profile` by slug, plus `core` tables. Reservation and order insert stay in one transaction. |
| `core/auth.py::require_store_access` queries memberships | reads the verified context (3.1) |
| Today / Money / ledger / activity joins to `users` for names | join `identity.v_staff_names` |
| Ratings write path checks order ownership in `orders` | Marketplace checks `market.ratable_orders` (from `order.completed` events) |
| Customer addresses (`customers/addresses.py`) | Identity |

### 4.4 Synchronous calls (keep this list short)

1. **Gateway → Identity** `/internal/authz` (forwardAuth).
2. **Workers → Identity** `/internal/system-ctx`.

That's all. No service calls another for business data. If a feature seems to need one, add an event + read model instead and record it in `contracts.md`.

---

## 5. Events

### 5.1 Transport
- **Outbox per schema** (`identity.outbox`, `core.outbox`, `market.outbox`), written in the same transaction as the change. Use the existing `core/outbox.py::emit`; add `schema` + `event_version`.
- **Dispatcher worker:**
  - reads each outbox with `FOR UPDATE SKIP LOCKED` in batches of 200;
  - publishes to **Redis Streams** (`XADD cp.<topic> MAXLEN ~ 1,000,000`);
  - marks rows dispatched.
  Delivery is at-least-once, and order is kept per aggregate key (the stream entry carries `key`).
- **Consumers** use consumer groups: they `XREADGROUP`, process, record the event id in `platform.event_consumers(consumer, event_id)` **in the same DB transaction as their effect** (idempotent), then `XACK`. After 5 failures (tracked via the pending-entries list) the event moves to `cp.dlq` and an ERROR log line is written. `bootstrap.sh status` shows the DLQ size.
- **Event contracts** are versioned JSON Schemas in `packages/cartpilot_common/events/*.json`. Every payload includes `event_id`, `event_type`, `event_version`, `occurred_at`, `tenant_id`, `store_id` (when relevant) and `key`.

### 5.2 Event catalog (v1)

| Event | Producer | Consumers | Purpose |
|---|---|---|---|
| `store.updated`, `store.status_changed` | Identity | market-indexer | `market.store_directory`, store fields in `listing_search` |
| `tenant.created`, `membership.changed`, `user.updated` | Identity | notifier (later), audit | — |
| `listing.snapshot` | Core (on price/listing/stock/pack/store-setting change; replaces `listing.changed` + `stock.changed` for the read model) | market-indexer | upsert `listing_search` |
| `listing.removed` | Core | market-indexer | delete a row |
| `order.placed`, `order.status_changed` | Core | notifier (web push, spec 13 §7) | — |
| `order.completed` | Core | market-indexer (`ratable_orders`), notifier | — |
| `order_issue.created` | Core | notifier | — |
| `approval.requested`, `approval.decided` | Core | notifier | — |
| `rating.created` | Market | (none for now; ratings are shopper-side) | — |

**Backfill:** `ops/scripts/rebuild_read_models.py --tenant … | --all` asks Core to re-emit `listing.snapshot` for every listing, and Identity to re-emit `store.updated`, so the market read models can be rebuilt any time. It's idempotent.

### 5.3 Latency target
A price or stock change shows in marketplace search within **3 s** at p95 (dispatcher poll 500 ms + indexer).

---

## 6. Repository layout (end state)

```
services/
  identity/   app/ (FastAPI), migrations/, README.md
  core/       app/ {catalog, inventory, pos, orders, procurement, money, ops, storeapp, …}, migrations/, README.md
  market/     app/ {search, assistant, mcp, ratings, indexer}, migrations/, README.md
  copilot/    app/ (current backend/copilot), migrations/, README.md
  workers/    dispatcher.py, core_worker.py (imports core), market_indexer.py (imports market), notifier.py
Dockerfile          # ONE image for every service and worker (see "Single image" below)
requirements.txt    # one pinned dependency list for the image
entrypoint.py       # starts the service named by CP_SERVICE
packages/
  cartpilot_common/
    context.py      # read verified ctx from DB, FastAPI dependency, aud check
    db.py           # pools per login, transaction(ctx), retries
    errors.py       # PlatformError hierarchy (current core/errors.py)
    pricing.py      # current core/pricing.py (unchanged)
    units.py        # formatQty-equivalent, kg/g helpers
    ids.py          # ULID-based prefixed ids
    outbox.py       # emit() + event models
    events/*.json   # event contracts
    logging.py      # JSON logs with request_id, tenant_id, store_id, service
    tracing.py      # OpenTelemetry setup
gateway/
  traefik.yml, dynamic/routes.yml, dynamic/middlewares.yml, check_routes.py
frontend/            # current cartpilot-merchant (unchanged; talks only to the gateway)
ops/
  platform-migrations/   # roles, sec schema, schema moves, legacy
  scripts/               # setup_roles.py, rebuild_read_models.py, move/export/purge tenant (spec 15)
docs/architecture/
  overview.md, contracts.md, runbook.md, adr/0001-five-services.md
docker-compose.yml       # services stack (the old one is kept as docker-compose.monolith.yml)
bootstrap.sh
.env.example
```

**Shared package rules:** `cartpilot_common` holds only infrastructure and pure functions. **No domain models, no SQL against service tables.** Version it (`__version__`).

### Single image (owner's decision)

All services and workers ship in **one Docker image** (`cartpilot:<git-sha>`), built from the root `Dockerfile`. It's cheaper and simpler: one build, one registry entry, shared layers, one dependency list. Each service still runs as its **own container** with its own env, DB login, port, health checks, and restart/scale settings. Only the code on disk is shared.

- **Dockerfile:**
  - multi-stage: a builder stage with wheels from `requirements.txt`, then a slim runtime (`python:3.12-slim`);
  - non-root user, `PYTHONDONTWRITEBYTECODE=1`, `HEALTHCHECK` calling `/healthz` on `$PORT`;
  - copies `packages/`, `services/` and `backend/` (until the monolith is retired), plus `entrypoint.py`.
- **`entrypoint.py`:** reads `CP_SERVICE`, one of:
  - services: `identity`, `core`, `market`, `copilot`, `legacy`, `monolith`;
  - workers: `worker-dispatcher`, `worker-core`, `worker-market`, `worker-notifier`.
  It starts the matching app with uvicorn on `$PORT` (or runs the worker loop). An unknown value exits with an error listing the valid names.
- **Compose:** every service uses `image: cartpilot:${CP_IMAGE_TAG:-dev}` with a different `CP_SERVICE`, `PORT`, DB login env and secrets. `bootstrap.sh up` builds the image once, then starts the containers.
- **Each container gets only its own secrets.** For example, only `identity` gets `CONTEXT_HMAC_KEY`, and only `copilot` gets the AI key and copilot DB login. Never put all secrets in one shared env file passed to every container.
- **Deploying one service** = restart only that container with the new image tag. The others can stay on the old tag until restarted.
- **Code boundaries stay enforced by import-linter**, not by image boundaries. A service must never import another service's package, even though the files are present in the image.
- **Per-service images later?** Only if one service needs very different dependencies or a much smaller image. The `services/<name>/` folders already make that a small change.

**Import boundaries:** add `import-linter` contracts. `services/core` can't import `services/market`, `identity` or `copilot`, and so on. Only `cartpilot_common` is shared. The owner runs the lint check.

---

## 7. Gateway details (Traefik v3)

- **Middlewares:**
  - `strip-cp-headers`: remove `X-CP-Ctx`, `X-CP-Service-Token` and `X-Forwarded-User` from client requests;
  - `request-id`: set `X-Request-Id` if missing;
  - `cors`: the frontend origins from env;
  - `ratelimit-public`: 120 req/min per IP on `/api/market/*` and `/mcp`;
  - `ratelimit-auth`: 20/min per IP on `/api/auth/*`;
  - `ratelimit-store`: 600/min per IP, plus per-tenant limits inside Core (spec 13 §9);
  - `forward-auth`: `http://identity:8001/internal/authz` with `authResponseHeaders: [X-CP-Ctx]` and `trustForwardHeader: false`;
  - `block-internal`: `/internal/*` returns 404.
- **Timeouts:**
  - 15 s default;
  - 30 s for `/api/stores/*/ask` (LLM) and for exports (`/stock/ledger?format=xlsx`, `/export/*`).
- **Upload size:** 10 MB (CSV import).
- **TLS** terminates at the gateway in prod (Let's Encrypt via Traefik); dev is plain HTTP.

---

## 8. Observability

- Every service logs JSON lines with `ts, level, service, request_id, tenant_id, store_id, user_id, route, status, ms`. **No phone numbers, names, tokens or bodies.**
- **OpenTelemetry** traces: gateway → service → DB (psycopg2 instrumentation). The exporter is configured by env (`OTEL_EXPORTER_OTLP_ENDPOINT`); it's a no-op when unset. In dev, `./bootstrap.sh up --observability` adds a Jaeger container on :16686.
- **Health checks:**
  - every service has `/healthz` (process up) and `/readyz` (DB login works, `sec` self-test passes, own migrations up to date, Redis reachable for producers and consumers);
  - the worker heartbeat goes to `platform.worker_heartbeats`.
- **Metrics:** outbox lag per schema (oldest undispatched row age), stream lag per consumer group, DLQ size. Exposed at `/metrics` (Prometheus format) on each service and the dispatcher.

---

## 9. Migrations

- `ops/platform-migrations/` (run first, as `cp_migrator`): roles, `sec` schema, schema creation, `SET SCHEMA` moves, legacy move, published views, grants.
- `services/<svc>/migrations/` (each service's own schema only): tracked in `<schema>.schema_migrations`.
- Existing `ops/migrations/001–014` (plus 015/016 from spec 15) are the **baseline**. A one-time script marks them applied for existing databases. New databases run them first, then the platform migrations, then the service migrations.
- `./bootstrap.sh migrate` runs, in order: baseline (if needed) → platform → identity → core → market → copilot. It stops at the first error and prints the file name.

---

## 10. `bootstrap.sh` (control plane)

Bash with `set -euo pipefail`. Requires Docker Compose v2. Reads `.env` (copies `.env.example` on first run and stops, asking the owner to fill secrets). Colored output, plus `--no-color`.

| Command | What it does |
|---|---|
| `./bootstrap.sh doctor` | Checks Docker/Compose versions, `.env` keys present (lists missing ones, never prints values), free ports (8000–8004, 3000, 5432, 6379), disk space, Node/Python versions for local dev |
| `./bootstrap.sh up [--with-legacy] [--observability] [--monolith]` | Starts postgres + redis, waits for their health, runs `migrate` (idempotent), then starts identity → core → market → copilot → workers → gateway → frontend, waiting for each `/readyz` (timeout 90 s each, shows the last 30 log lines of a service that doesn't come up). `--monolith` starts the old single-app stack behind the gateway (for rollback). |
| `./bootstrap.sh down [--volumes]` | Graceful stop. `--volumes` also deletes data, after a typed confirmation (`DELETE`). |
| `./bootstrap.sh restart [svc]` | Restarts all or one service, then waits for readiness. |
| `./bootstrap.sh migrate` | Section 9 order. |
| `./bootstrap.sh seed [--demo]` | Seeds categories/SKU codes, a demo tenant/store/staff and the demo catalog; rebuilds read models. Refuses if `APP_ENV=production`. |
| `./bootstrap.sh status` | Table: service, container state, port, `/readyz` result, version, outbox lag, stream lag, DLQ size, last worker heartbeat. Exit code 1 if anything is red. |
| `./bootstrap.sh logs [svc] [--since 10m]` | Follows logs (all, or one service). |
| `./bootstrap.sh smoke` | Quick end-to-end checks through the gateway: login → store → counter quote → one sale → stock reduced → search shows the item → Ask "sales today". **Only when the owner asks.** |
| `./bootstrap.sh rebuild-read-models [--tenant id]` | Runs the backfill script. |

`docker-compose.yml`:
- healthchecks for every container, `restart: unless-stopped`;
- resource limits (dev-friendly defaults);
- named volumes for postgres and redis;
- one internal network;
- only the gateway (8000) and frontend (3000) published;
- Postgres (5432) published only with `--expose-db`.

---

## 11. Migration phases (strangler fig, app works after each)

**Status: Phases 1 and 2 are done (confirmed by the owner).** Continue from Track 0 below.
Before starting, read the code and database as they are now and note any differences from Phases 1–2 as written here, in `docs/specs/progress/SERVICES_STATUS.md`. Don't redo finished work.

### Phase 1: Foundation (≈ 1 week) ✅ done
1. Spec 15 Part A essentials:
   - `sec` schema;
   - context keys and `sec.ctx_*()` functions (add `ctx_kind()` and `ctx_aud()`);
   - per-service logins (created, not yet used);
   - startup guard.
2. Redis added to compose. `docker-compose.yml` with the **current monolith** behind Traefik; all routes go to it.
3. `bootstrap.sh` with `doctor/up/down/restart/migrate/seed/status/logs`.
4. Request id + JSON logging in the monolith.

**Done when:** `./bootstrap.sh up` brings up the monolith behind the gateway, the app works on :8000, and `status` is green.

### Phase 2: Schemas and logins (≈ 1 week) ✅ done
1. Platform migration: create the schemas, move the tables (4.1), publish the views, grants, and the transitional `svc_monolith` login with a wide search path. The monolith switches to `svc_monolith`.
2. Per-schema outbox tables (copy the existing `outbox` into `core.outbox`; identity/market outboxes start empty).
3. Run the `contracts.md` first draft.

**Done when:** the app behaves identically, and `svc_monolith` can't write `legacy.*` or read `sec.context_keys`.

### Service tracks (replace the old Phases 3–5): one service at a time

Every microservice gets **its own folder** under `services/` (layout in section 6) from the moment its track starts. The monolith (`backend/`) keeps serving everything that hasn't been moved yet. Each track moves **one** service out, end to end, and then stops.

**Order** (each one depends on the ones before):

| Track | What | Why this order |
|---|---|---|
| 0 | `packages/cartpilot_common` | Every service needs the shared errors/pricing/ids/db/context/outbox/logging code |
| 1 | **Identity** → `services/identity/` | It signs the request context that every other service relies on |
| 2 | **Copilot** → `services/copilot/` | Smallest service, read-only, good first proof of the pattern |
| 3 | **Marketplace** → `services/market/` | Needs events + read models, so the dispatcher and Redis consumers are built here |
| 4 | **Workers** → `services/workers/` | Dispatcher/indexer/notifier come out of the monolith once Marketplace consumes events |
| 5 | **Store Core** → `services/core/` | What's left of the monolith *is* Core. Moved last, in one piece. |
| 6 | Retire the monolith | `backend/` keeps only `legacy`. Then Phase 6 (hardening). |

**The same cycle for every track. Don't skip steps and don't start the next track early.**

1. **Plan:**
   - Write `docs/specs/progress/svc-<name>-PLAN.md` with:
     - every route this service will serve (with the monolith file it comes from);
     - its tables/schema;
     - the code files to move;
     - the shared-package imports;
     - the events it produces/consumes;
     - the gateway rules to add;
     - the published views it reads;
     - risks;
     - how to roll back.
   - Keep it short (1–2 pages).
2. **Build in the service folder:**
   - Create `services/<name>/` with `app/`, `migrations/` and `README.md` (how to run it alone: `CP_SERVICE=<name> python entrypoint.py`).
   - Add its name to `entrypoint.py`, and any new dependency to the root `requirements.txt`.
   - **No per-service Dockerfile:** everything runs from the single image.
   - Move (don't rewrite) the code. Point imports at `cartpilot_common`.
   - The service connects with **its own DB login** (`svc_<name>`).
   - Add `/healthz`, `/readyz` and `/metrics`.
3. **Wire it up:**
   - Add the container to `docker-compose.yml`.
   - Add **only this service's** gateway rules (section 2.2) above the monolith catch-all.
   - Update `bootstrap.sh` (`status`, `logs`, `restart <name>`).
4. **Remove from the monolith:**
   - Unmount the moved routers from `backend/main.py`.
   - Leave the old code files in place but unused until the track is approved; delete them at the start of the next track.
5. **Check:**
   - `./bootstrap.sh up` and `status` are green.
   - `tsc --noEmit` passes. Python files parse.
   - List in the report the manual checks the owner should do (e.g. "log in, switch store, open Ask, ask 'sales today'").
   - Don't run test suites or `smoke` unless the owner says so.
6. **Report and stop:**
   - Write `docs/specs/progress/svc-<name>-REPORT.md`: what moved, what changed, what's still pointing at the monolith, open issues, rollback steps.
   - Then **stop and wait for the owner's OK**.

**Rollback for any single track:** remove that service's gateway rules (traffic falls back to the monolith catch-all) and re-mount its routers in `backend/main.py`. Other services are unaffected.

#### Track 0: Shared package
- Create `packages/cartpilot_common` with:
  - `errors.py`, `pricing.py`, `ids.py`, `outbox.py`: copies of the current `backend/core/*`, unchanged in behaviour;
  - `db.py`, `context.py`, `logging.py`, `tracing.py` and `units.py`.
- The monolith switches its imports to the package too, so there's one copy of each.

**Done when:** the monolith runs on the package with no behaviour change.

#### Track 1: Identity (`services/identity/`)
- **Routes:**
  - `/api/auth/*`, `/api/customers/*`, `/api/platform/*`
  - `POST /api/stores`, `/api/stores/{id}` (GET/PATCH), `/members*`, `/go-live`, `/pause`, `/resume`
  - new `/internal/authz` and `/internal/system-ctx`
- **Gateway:**
  - forwardAuth → `identity:8001/internal/authz` on all non-public `/api/*` (section 3.1);
  - `strip-cp-headers`;
  - `block-internal`.
- **Monolith change in the same track:**
  - `require_store_access` reads tenant/store/role from the verified context (`sec.ctx_*()` on the `X-CP-Ctx` header) instead of querying memberships.
  - Staff names come from `identity.v_staff_names`.
  This is the only cross-cutting change allowed in a track, because nothing else can use Identity without it.
- Events: `store.updated`, `store.status_changed`, `tenant.created`, `membership.changed`, `user.updated` written to `identity.outbox` (nobody consumes them yet; that's fine).

**Done when:** login, OTP, store switching, team and settings all work through Identity, and the monolith no longer reads `identity.memberships` / `identity.users` directly.

#### Track 2: Copilot (`services/copilot/`)
- Routes: `/api/stores/{id}/ask*`.
- Code: `backend/copilot/*`.
- Uses `svc_copilot` plus the existing read-only text-to-SQL role.
- No events.

**Done when:** Ask CartPilot works end to end through the new service, including chat history, consent and fuzzy item names.

#### Track 3: Marketplace (`services/market/`)
- **Routes:** `/api/market/*`, `/mcp*`, and the ratings endpoints.
- **Code:** `backend/marketplace/*`, `mcp_server.py`, the ratings parts of `storeapp/issues_ratings.py`.
- **Build the event pipeline here:**
  - the Redis Streams consumer framework, with idempotency table and DLQ (section 5.1);
  - Core (still the monolith) starts emitting `listing.snapshot` / `listing.removed` / `order.completed`;
  - Identity's store events start being consumed.
- **Read models:**
  - `market.listing_search`, `market.store_directory`, `market.ratable_orders`, filled **only** from events;
  - `rebuild_read_models.py` to backfill.
- **Remove all Marketplace reads of `core.*`** (section 4.3). Drop `svc_market`'s grants on `core` at the end of the track.
- For this track only, the dispatcher may run as a small temporary container. Track 4 makes it permanent.

**Done when:** search, store pages, the product page, the assistant, MCP tools and ratings work with `svc_market` having **no** access to `core`, and a price change shows in search within 3 s.

#### Track 4: Workers (`services/workers/`)
- `dispatcher.py`, `core_worker.py` (reservation expiry, ops scans, markdown revert, reconcile, worker heartbeat), `market_indexer.py`, `notifier.py` (web push for order/issue/approval events).
- Remove all background loops from API processes and from the old `backend/workers/run.py`.

**Done when:** `status` shows every worker's heartbeat, outbox lag and DLQ. Reservations still expire, and push alerts still arrive.

#### Track 5: Store Core (`services/core/`)
- **Everything still served by the monolith** that isn't legacy:
  - pos, orders (store + customer), inventory, catalog/SKUs, procurement/buying, money, approvals, staff activity, today, stock/ledger, exports, ops agent, issues, push subscriptions, payments webhook route.
- **Move it as one service.** Don't split it into smaller services in this plan (section 12).
- Keep every transaction exactly as it is: sale + stock, order + reservation, goods receipt + stock.
- Per-service migration folder (section 9). Remove the transitional `svc_monolith` login at the end of the track.

**Done when:** the monolith container serves no store routes, every feature works through `services/core`, and import-linter contracts are in place (the owner runs the lint).

#### Track 6: Retire the monolith
- `backend/` keeps only `legacy` (started only with `--with-legacy`).
- Remove the gateway catch-all to the monolith.
- Keep `--monolith` rollback buildable until Phase 6 sign-off.

### Phase 6: Hardening and cutover (≈ 1 week), after Track 6
1. OpenTelemetry, `/metrics`, `status` showing lag/DLQ, Jaeger option.
2. Gateway timeouts/limits per 7; TLS config for prod.
3. `docs/architecture/overview.md`, `contracts.md`, `runbook.md` (start/stop, rotate keys, replay DLQ, rebuild read models, roll back to `--monolith`), and `adr/0001-five-services.md` (why Core isn't split).
4. Hand-over note in `docs/specs/progress/SERVICES_REPORT.md`: what's done, what's not, setup steps, and commands for the owner to run (route check, import lint, smoke, isolation tests).

**Rollback at any phase:** `./bootstrap.sh down && ./bootstrap.sh up --monolith`. Schema moves are compatible with the monolith because of the search path. Keep `CP_SERVICE=monolith` working in the single image until Phase 6 is signed off.

---

## 12. Things deliberately not done now (and when to revisit)

| Not now | Revisit when |
|---|---|
| Splitting Store Core into catalog/inventory/pos/orders/procurement services | One module's load or team ownership clearly needs it. The plan then needs a reservation saga (sync reserve with idempotency key + compensating release) and stock events from POS/Orders/Procurement to Inventory. |
| Separate Postgres databases per service | A service needs independent scaling or a separate failure domain. Replace the `identity.v_*` views and the Copilot cross-schema views with event-fed read models first. |
| Kafka | Redis Streams lag or retention becomes a real problem. The outbox + consumer code stays the same. |
| Kubernetes | Several hosts or autoscaling are needed. Compose healthchecks and env-based config are written so they map 1:1 to k8s probes and ConfigMaps. |
| Online payments / refunds | Owner decision (out of scope for now). The routes stay in Core. |

---

## 13. Acceptance checklist

**Shape**
- [ ] Five deployables (gateway, identity, core, market, copilot) + workers, all app containers running from **one image** selected by `CP_SERVICE`. Legacy only with `--with-legacy`.
- [ ] Gateway routes match 2.2. `/internal/*` isn't reachable from outside. Client `X-CP-*` headers are stripped.

**Security**
- [ ] Only Identity and Postgres hold the HMAC key. Services read roles/tenant/store from `sec.ctx_*()`, never from unsigned headers or URL params alone.
- [ ] Each service uses its own DB login. Cross-schema writes are impossible by grants. Cross-schema reads only via listed views.
- [ ] Copilot keeps its read-only role. The forged/expired-context tests from spec 15 pass when the owner runs them.

**Correctness**
- [ ] Counter sale + stock, order + reservation, goods receipt + stock: still single transactions inside Core.
- [ ] Marketplace has no grants on `core` and shows correct prices/availability (from `listing.snapshot`) within 3 s.
- [ ] Events are idempotent (redelivery doesn't double-apply). Failures land in the DLQ and show in `status`.

**Operations**
- [ ] `bootstrap.sh doctor/up/down/restart/migrate/seed/status/logs/smoke/rebuild-read-models` behave as in section 10.
- [ ] JSON logs with request id across services. Traces when enabled. `/healthz`, `/readyz` and `/metrics` everywhere.
- [ ] `--monolith` rollback works until Phase 6 sign-off.

**Process**
- [ ] No commits/pushes. No test suites or `smoke` run without the owner's OK. `tsc --noEmit` passes. Python files parse.
