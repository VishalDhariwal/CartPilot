# CartPilot Service Architecture Contracts (v1.0)
> **Active Reference Specification**: Aligned with [16_SERVICES_ARCHITECTURE_PLAN.md](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docs/specs/16_SERVICES_ARCHITECTURE_PLAN.md).

---

## 1. Overview & Core Architectural Rules

CartPilot is structured as a **five-service platform** with strict data ownership and security boundaries:

```
                  ┌────────────────────────────────────────┐
                  │       Traefik v3 API Gateway           │
                  │   :8000 (Public TLS & Port Entry)      │
                  └──────┬──────────────────────┬──────────┘
                         │ forwardAuth          │
                         ▼                      │
                  ┌──────────────┐              │
                  │   Identity   │              │
                  │  (:8001)     │              │
                  │   schema:    │              │
                  │  identity    │              │
                  └──────────────┘              │
                         │                      │
         ┌───────────────┼──────────────────────┼───────────────┐
         ▼               ▼                      ▼               ▼
  ┌──────────────┐┌──────────────┐       ┌──────────────┐┌──────────────┐
  │  Store Core  ││ Marketplace  │       │   Copilot    ││   Workers    │
  │  (:8002)     ││  (:8003)     │       │  (:8004)     ││ (Outbox/DLQ) │
  │   schema:    ││   schema:    │       │   schema:    ││   schema:    │
  │    core      ││   market     │       │   copilot    ││  platform    │
  └──────────────┘└──────────────┘       └──────────────┘└──────────────┘
```

### Invariant Rules
1. **One Database, Strict Schemas**: All services connect to the same PostgreSQL database cluster but operate in separate PostgreSQL schemas (`identity`, `core`, `market`, `copilot`, `platform`, `sec`, `legacy`).
2. **Zero Cross-Schema Writes**: A service has write privileges (`INSERT`, `UPDATE`, `DELETE`) **only** in its own schema. Database grants enforce this strictly.
3. **Cross-Schema Reads via Published Views Only**: Direct reads of another service's private tables are forbidden. Cross-schema reads must go through published views documented in this contract.
4. **Signed Request Context**: Only Identity and PostgreSQL hold the context HMAC key. Services read tenant, store, user, and role from `sec.ctx_*()` functions in PostgreSQL, never from unsigned headers.
5. **No Synchronous Business RPC**: Services do not synchronously query other services for domain data. All cross-domain data dependencies are fulfilled via **Outbox Events** and **Read Models**.

---

## 2. Database Schema & Role Ownership

| Service / Role | Schema Ownership | Write Permissions | Read Permissions | Default search_path |
|---|---|---|---|---|
| **Identity** (`svc_identity`) | `identity` | `identity.*` | `identity.*`, `sec.*` | `identity, sec, public` |
| **Store Core** (`svc_core`) | `core` | `core.*` | `core.*`, `identity.v_*`, `sec.*` | `core, sec, public` |
| **Marketplace** (`svc_market`) | `market` | `market.*` | `market.*`, `identity.v_public_stores`, `sec.*` | `market, sec, public` |
| **Copilot** (`svc_copilot`) | `copilot` | `copilot.copilot_conversations`, `copilot.copilot_messages` | `copilot.*` views | `copilot, sec, public` |
| **Store Core Worker** (`svc_worker_core`) | – | `core.*`, `platform.*` | `core.*`, `identity.v_*`, `platform.*` | `core, sec, public` |
| **Market Worker** (`svc_worker_market`) | – | `market.*`, `platform.*` | `market.*`, `identity.v_public_stores`, `platform.*` | `market, sec, public` |
| **Monolith (Transitional)** (`svc_monolith`) | – | `core.*`, `identity.*`, `market.*`, `copilot.*`, `platform.*` (Denied: `legacy.*`) | All schemas except `sec.context_keys` | `core, identity, market, copilot, platform, sec, public` |
| **Migration Admin** (`cp_migrator`) | All | DDL / Migrations only | All | `public` |

---

## 3. Table Mapping per Schema

### 3.1 `identity` Schema
Holds tenant registrations, store metadata, staff identity, and customer profiles.
- `tenants`: Root multi-tenant accounts and cluster routing.
- `stores`: Store branches within tenants.
- `memberships`: Staff-to-store roles (`owner`, `manager`, `staff`).
- `users`: Staff credentials and token versions.
- `customers`: Shopper accounts (phone OTP authentication).
- `customer_addresses`: Shopper delivery addresses.
- `otp_codes`: Ephemeral OTP verification codes.
- `outbox`: Events emitted by identity changes.

### 3.2 `core` Schema (Store Core)
Consolidates all high-frequency ACID operations across retail stores.
- **Catalog & SKUs**: `products`, `categories`, `sku_categories`, `product_families`, `sku_counters`, `tenant_skus`, `sku_aliases`, `store_products`, `price_history`, `price_changes`, `import_jobs`, `import_rows`.
- **Inventory & Stock**: `stock_levels`, `stock_movements`, `store_chain_heads`, `reservations`, `batches`, `count_sessions`, `count_lines`, `reconciliation_runs`.
- **Orders**: `orders`, `order_items`, `order_events`, `order_issues`.
- **Counter / POS**: `pos_sales`, `pos_sale_items`, `pos_returns`, `pos_return_items`.
- **Procurement**: `suppliers`, `supplier_products`, `purchase_orders`, `po_items`, `goods_receipts`, `grn_items`, `supplier_payments`, `supplier_returns`.
- **Money & Store Ops**: `expenses`, `day_closings`, `approval_requests`, `store_activity`, `ops_policies`, `ops_actions`, `push_subscriptions`.
- **Payments**: `processed_webhooks`.
- **Outbox**: `core.outbox`.

### 3.3 `market` Schema (Consumer Marketplace)
Public shopper-facing search, discovery, and rating models.
- `listing_search`: High-performance search read model for store products, packs, prices, and stock availability.
- `store_directory`: Read model of active public stores and discovery coordinates.
- `order_ratings`: Shopper reviews and store ratings.
- `ratable_orders`: Read model populated from `order.completed` events allowing ratings validation without reading `core.orders`.
- `outbox`: Events emitted by marketplace actions.

### 3.4 `copilot` Schema
Store AI assistant conversations and cross-schema analytical views.
- `copilot_conversations`: Chat sessions.
- `copilot_messages`: Chat messages and tool executions.
- `copilot.*` views: Read-only live analytical views (`items`, `counter_bill_lines`, `daily_sales`, `expenses`, etc.).

### 3.5 `platform` Schema
Cluster infrastructure, telemetry, and distributed lock / idempotency state.
- `worker_heartbeats`: Outbox worker and background task health beacons.
- `event_consumers`: Consumer idempotency log `(consumer, event_id, processed_at)`.

### 3.6 `sec` Schema
Security infrastructure and cryptographic key storage.
- `context_keys`: Context HMAC signing keys (readable only by PostgreSQL security functions, completely denied to service roles).
- `admin_audit`: Platform audit logs.
- Security functions: `sec.ctx_tenant()`, `sec.ctx_store()`, `sec.ctx_user()`, `sec.ctx_role()`, `sec.ctx_customer()`, `sec.ctx_kind()`, `sec.ctx_aud()`.

---

## 4. Published Cross-Schema Views

### View 1: `identity.v_store_profile`
- **Owner**: `identity`
- **Consumers**: `svc_core`, `svc_worker_core`, `svc_monolith`
- **Purpose**: Provides store configuration, address, and status for Store Core order processing and invoice printing without exposing user memberships.
- **Columns**: `id`, `tenant_id`, `slug`, `name`, `phone`, `address_line`, `city`, `state`, `pincode`, `lat`, `lng`, `status`, `settings`, `created_at`, `updated_at`.

### View 2: `identity.v_public_stores`
- **Owner**: `identity`
- **Consumers**: `svc_market`, `svc_worker_market`, `svc_monolith`
- **Purpose**: Provides active store metadata for consumer marketplace directory and search indexing.
- **Columns**: `id`, `tenant_id`, `slug`, `name`, `phone`, `address_line`, `city`, `state`, `pincode`, `lat`, `lng`, `status`, `settings`. Filtered by `status = 'active'`.

### View 3: `identity.v_staff_names`
- **Owner**: `identity`
- **Consumers**: `svc_core`, `svc_worker_core`, `svc_monolith`
- **Purpose**: Provides staff display names for activity audit logs, stock ledger entries, and day closing receipts without leaking passwords or tokens.
- **Columns**: `id`, `name`, `email`, `phone`.

---

## 5. Request Context Contract (`X-CP-Ctx`)

### 5.1 Context Format
Every request forwarded to an upstream service carries a single signed header:

```
X-CP-Ctx: v1|tenant=<tid>|store=<sid>|user=<uid>|role=<role>|kind=staff|aud=<svc>|exp=<epoch>|sig=<hmac>
```

For customer shopper requests:
```
X-CP-Ctx: v1|tenant=<tid>|kind=customer|cust=<cid>|aud=<svc>|exp=<epoch>|sig=<hmac>
```

### 5.2 Header Fields
| Key | Required | Description |
|---|---|---|
| `v1` | Yes | Context version protocol |
| `tenant` | Yes | Tenant ID (`ten_...`) |
| `store` | No | Active store ID (`sto_...`), if request targets a specific store |
| `user` | No | Staff user ID (`usr_...`) |
| `role` | No | Staff effective role (`owner`, `manager`, `staff`) |
| `kind` | Yes | Actor category (`staff`, `customer`, `system`) |
| `cust` | No | Customer ID (`cus_...`), present when `kind=customer` |
| `aud` | Yes | Target service audience (`core`, `market`, `copilot`, `identity`) |
| `exp` | Yes | Unix timestamp expiration (TTL: 60 seconds) |
| `sig` | Yes | Hex-encoded HMAC-SHA256 signature calculated over the preceding fields |

### 5.3 Security Boundaries
1. **Gateway Stripping**: Gateway unconditionally strips any client-supplied `X-CP-*` headers before executing forwardAuth.
2. **Identity ForwardAuth**: Identity authenticates the client JWT and store access, mintage the signed `X-CP-Ctx` header.
3. **PostgreSQL Verification**: Services invoke `SET LOCAL app.ctx = '<header>'` at transaction start. `sec.ctx_*()` functions in PostgreSQL verify the HMAC signature and timestamp against `sec.context_keys`. If signature or expiry fails, all context functions return `NULL`, causing RLS to deny all rows.

---

## 6. Asynchronous Event Contracts (Outbox + Redis Streams)

### 6.1 Event Envelope
Every event emitted to an outbox and published to Redis Streams adheres to the standard envelope:

```json
{
  "event_id": "01JARKV9Q3X40Z8M9T5P10C6W8",
  "event_type": "listing.snapshot",
  "event_version": 1,
  "occurred_at": "2026-10-25T13:10:00.000Z",
  "tenant_id": "ten_kirana_king",
  "store_id": "sto_indiranagar",
  "key": "sto_indiranagar:prd_amul_milk",
  "payload": {
    "product_id": "prd_amul_milk",
    "price_paise": 3200,
    "available_qty": 45,
    "state": "in_stock"
  }
}
```

### 6.2 Event Catalog (v1)

| Event Type | Producer | Primary Consumer | Purpose |
|---|---|---|---|
| `store.updated` | Identity | Market Indexer | Update `market.store_directory` and store info in search. |
| `store.status_changed` | Identity | Market Indexer | Toggle store visibility in marketplace directory. |
| `tenant.created` | Identity | Platform Audit | Audit log. |
| `membership.changed` | Identity | Notifier | Invalidate cached staff authorization contexts. |
| `listing.snapshot` | Store Core | Market Indexer | Authoritative upsert into `market.listing_search`. |
| `listing.removed` | Store Core | Market Indexer | Remove delisted product from `market.listing_search`. |
| `order.placed` | Store Core | Notifier | Send staff notification on merchant console. |
| `order.status_changed` | Store Core | Notifier | Web push notification to customer / merchant. |
| `order.completed` | Store Core | Market Indexer | Record in `market.ratable_orders` for review eligibility. |
| `order_issue.created` | Store Core | Notifier | Alert store manager on quality/delivery issues. |
| `approval.requested` | Store Core | Notifier | Alert store owner on pending price/purchase approvals. |
| `approval.decided` | Store Core | Notifier | Alert requesting staff member of approval decision. |
| `rating.created` | Marketplace | Notifier | Notify store owner of customer feedback. |

### 6.3 Idempotency & Dead Letter Queue (DLQ)
- Every consumer records `(consumer, event_id, processed_at)` in `platform.event_consumers` in the **same ACID transaction** as the event's effect.
- Events that fail 5 consecutive processing attempts are automatically redirected to `cp.dlq` stream and tracked in `./bootstrap.sh status`.

---

## 7. Synchronous RPC Endpoints (Strictly Minimal)

Only 2 internal synchronous RPC endpoints exist across the platform:
1. `GET /internal/authz` (Identity):
   - Invoked by Traefik API Gateway via `forwardAuth`.
   - Validates client JWT and generates `X-CP-Ctx`.
2. `POST /internal/system-ctx` (Identity):
   - Invoked by background workers requiring tenant context.
   - Protected by `X-CP-Service-Token`.

External access to `/internal/*` is permanently blocked at the Traefik Gateway (`priority: 100` route returns `404 Not Found`).
