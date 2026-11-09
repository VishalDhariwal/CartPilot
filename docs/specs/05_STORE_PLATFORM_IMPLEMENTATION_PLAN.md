# 05 — Store Platform Implementation Plan

> **Audience:** the coding agent implementing this. Read the whole file before writing any code.
> **Owner:** Kshitij. He reviews each phase before the next one starts.
> **Status:** Plan v1. It supersedes the buildathon specs (00–04) for anything they disagree on.

---

## 0. Ground rules for the implementing agent (read first)

1. **Do not run `git commit`, `git push`, or create branches/PRs.** Kshitij does all git operations himself.
2. **Write tests, but don't run the test suite unless Kshitij asks you to.** He runs tests himself. You may run quick non-test checks (imports compile, a migration file parses) if your environment allows it.
3. **Work one phase at a time.** At the end of each phase, stop and write `docs/specs/progress/PHASE_<n>_REPORT.md` with:
   - what you built (files added or changed)
   - any deviation from this plan and why
   - open questions or assumptions you made
   - how Kshitij can verify the phase manually (exact commands and URLs)

   Then wait for review. Don't start the next phase on your own.
4. **Don't modify legacy modules** (`backend/agents/*`, `backend/recommendations/*`, `backend/api/routes_*.py`, `backend/engine/*`, `backend/mcp_server.py`, existing frontend pages) unless a task below explicitly says to. New code goes in new packages (§4). Legacy gets adapted in Phase 5.
5. **Money is always integer paise (`BIGINT`).** Never use floats for money. Quantities are integers in the product's base unit (§5.3).
6. **All timestamps are `TIMESTAMPTZ` stored in UTC.** In Python, use timezone-aware datetimes (`datetime.now(timezone.utc)`), never naive `utcnow()`.
7. **Every stock change goes through `backend/inventory/service.py`.** No other file may write to `stock_levels` or `stock_movements`. A test enforces this (§7.6).
8. If something in this plan is ambiguous or seems wrong once you see the code, write it down in the phase report and pick the simplest option that keeps the invariants in §3. Don't invent large features that aren't listed.
9. Before Phase 0, check that `.env` is in `.gitignore`. If it isn't, flag it in the report (don't touch git yourself).

---

## 1. What we're building

CartPilot is being turned from an "AI shopping chat demo" into a **platform that runs physical retail stores and connects them to one customer-facing marketplace website**.

It has three parts on one Postgres database:

### 1.1 Store operations (the core)
- A business (tenant) signs up and adds one or more stores (branches).
- The store imports its inventory (CSV for now). Each item is matched to a shared **master product catalog**, by barcode (EAN) first and fuzzy matching after that.
- **Every stock change is an event** in an append-only movement ledger: counter sales, online sales, supplier receipts, returns, damage, expiry, count adjustments and transfers. Stock levels are derived from that ledger, so nobody keeps manual logs.
- A simple **web POS / billing screen** puts counter sales into the system from day one.
- (Phase 4) A per-store **ops agent** watches the ledger and acts within limits the owner sets: reorder before stockouts, mark down slow or near-expiry stock, and flag count mismatches.

### 1.2 Customer marketplace (one website)
- When a store goes live, its **listed** items appear on the marketplace automatically. No rebuild is needed because the site reads live data.
- **The owner decides what is listed online**, per item or in bulk by category, with an optional separate online price and an optional cap on how many units can be sold online.
- Customers search across all stores near them, or **filter to one store**, and see per-store availability ("In stock / Few left / Out of stock").
- Customers book online with one of three fulfillment modes: **pickup**, **delivery** (the store delivers itself), or **reserve and pay in store**.

### 1.3 Consistency between the two
- Online orders **reserve** stock with an atomic conditional update, so the last unit can't be sold twice.
- Reservations **expire** and release stock if they aren't paid or collected in time.
- An **online buffer** keeps the last N units off the website, which covers the lag before counter sales reach the system.
- **Idempotency keys** on every externally triggered write (POS, webhooks, imports, agent actions) prevent double counting.
- An **outbox → search index** pipeline updates the website. Customers might see data a few seconds old, but **checkout always rechecks the live numbers**.
- A **nightly reconciliation** proves that the ledger and the stock levels agree.
- **Tenant isolation:** every tenant-owned row carries `tenant_id`, which is enforced in application code *and* by Postgres Row-Level Security.

### 1.4 What happens to the existing code
| Existing piece | Fate |
|---|---|
| Hash-chained `audit_log` (`backend/engine/audit_hash.py`) | Pattern reused: a per-store hash chain on `stock_movements`. |
| Guardrail + autonomy threshold (`backend/engine/guardrail.py`) | Pattern reused for ops-agent limits (Phase 4). |
| Growth worker loop, manual/autonomous modes | Pattern reused for the ops agent worker (Phase 4). |
| CSV/API ingest (`backend/api/routes_ingest.py`) | Logic reused in the new catalog import (Phase 2). The old route stays until Phase 5. |
| Razorpay client + webhook | Reused for online orders (Phase 3). Webhook idempotency gets fixed. |
| MiniLM embeddings (`backend/recommendations/embedding_engine.py`) | Reused for product matching (Phase 2) and substitutes (Phase 3). |
| Buyer agent / MCP server | Made store-aware in Phase 5. |
| Recommendations / upsell / growth agent | Stays as a secondary marketplace feature, rescoped per store in Phase 5. |
| Old `catalog` table, `cart_mandates`, `payment_mandates` | Frozen. A one-off script migrates the demo catalog into a "Demo Store" tenant (Phase 5). |

---

## 2. Known issues in the current code (context, don't fix in place unless told)

These are the reasons the old model can't simply be extended. The new modules must not repeat them.

1. **`catalog.stock` is never decremented.** The guardrail checks `stock >= qty` (`engine/guardrail.py:112`), but nothing lowers stock on payment success, and refunds don't restock. Stock only changes when a CSV re-import overwrites it (`db.py:59`, `ON CONFLICT ... stock=EXCLUDED.stock`).
2. **Sales velocity only counts AI-chat orders.** `calculate_inventory_velocity_metrics` (`agents/growth_agent.py:70`) reads `payment_mandates` only, so there are no counter sales.
3. **Postgres datetime bug:** in that same function, `order["created_at"].replace("Z", "+00:00")` assumes a string. On Postgres it's a `datetime`, so it throws, gets caught, and every order is treated as 15 days old.
4. **Webhook idempotency is in-memory** (`_processed_event_ids` in `api/routes_webhook.py`) and gets cleared, so it's lost on restart and not shared across instances.
5. **The `?` → `%s` regex translation** in `db.py` (`PostgresCursorWrapper._translate_query`) breaks on literal `?` in strings and on Postgres's jsonb `?` operator. **New code must not use this wrapper** (§4.2).
6. **Seasonal categories are hardcoded** (`["sunglasses","swimwear","fragrances","beauty"]` in `growth_agent.py`), and all thresholds are global.
7. **No real auth.** Merchant and Buyer is a frontend role switcher.
8. **There's a single global policy row** (`policy_config` with `id = 1`), so there's no concept of a store.

---

## 3. Invariants (must always hold; tests must prove them)

| # | Invariant |
|---|---|
| I1 | For every `(store_id, product_id)`: `stock_levels.on_hand == SUM(stock_movements.qty_delta)`. |
| I2 | For every `(store_id, product_id)`: `stock_levels.reserved == SUM(qty) of reservations WHERE status='active'`. |
| I3 | `reserved >= 0` always. An online reservation can never make `on_hand - reserved - buffer < 0`. |
| I4 | `on_hand` **may** go negative, but only through a POS sale or count adjustment. The goods physically left the store, so the system's number was wrong. A negative balance raises an alert. Online channels can never cause it. |
| I5 | The same `idempotency_key` for the same store never produces two movements. |
| I6 | A user can only read or write data for tenants and stores they're a member of. Public marketplace endpoints only expose listed data from live stores. |
| I7 | An order's status only changes through the state machine (§9.2), and every transition is recorded in `order_events`. |
| I8 | `stock_movements` is append-only (no UPDATE/DELETE), and each store's hash chain verifies. |

---

## 4. Architecture and code layout

### 4.1 New backend packages
```
backend/
  core/
    config.py          # env settings (pydantic-settings or plain os.environ), feature flags
    db.py              # NEW psycopg2 connection pool + transaction() context manager (Postgres only)
    auth.py            # JWT issue/verify, password hashing, FastAPI dependencies
    tenancy_ctx.py     # sets SET LOCAL app.tenant_id for RLS, current-user context
    ids.py             # new_id(prefix) -> "sto_" + uuid4 hex
    money.py           # paise helpers, formatting
    errors.py          # typed domain errors -> HTTP mapping
    outbox.py          # emit(conn, aggregate_type, aggregate_id, event_type, payload)
    audit.py           # per-store hash chain helper (reuse logic from engine/audit_hash.py)
  tenancy/             # tenants, stores, users, memberships, onboarding routes
  catalog/             # master products, categories, matching, import jobs, store_products/listings
  inventory/
    service.py         # THE ONLY writer of stock_levels / stock_movements / reservations
    availability.py    # availability computation (single source of the "can customers see/buy this" rule)
    reconcile.py
    routes.py
  pos/                 # POS sale endpoint, barcode lookup
  orders/
    state_machine.py
    service.py
    payments.py        # wraps existing backend/integrations/razorpay_client.py
    routes_customer.py
    routes_store.py
  marketplace/
    listing_index.py   # refresh_listing(store_id, product_id) -> upserts listing_search row
    search.py
    routes.py          # public, unauthenticated read endpoints
  workers/
    run.py             # single process running all loops below
    outbox_worker.py
    reservation_expiry.py
    reconcile_job.py
  ops_agent/           # Phase 4
  procurement/         # Phase 4
ops/
  migrate.py           # tiny migration runner (schema_migrations table)
  migrations/002_platform_core.sql, 003_..., ...
  seed_platform_demo.py
```
Mount the new routers in `backend/main.py` under `/api/...` prefixes (§8). This is the only legacy-file edit allowed in Phases 0–3.

### 4.2 Database access (new code)
- **Postgres only** for the new platform. SQLite isn't supported for new modules because we need `SELECT ... FOR UPDATE`, `SKIP LOCKED`, RLS, `pg_trgm` and tsvector.
- `backend/core/db.py` provides:
  ```python
  @contextmanager
  def transaction(tenant_id: str | None = None, bypass_rls: bool = False):
      """Yields a psycopg2 connection with RealDictCursor rows.
      BEGIN ... COMMIT; ROLLBACK on exception.
      If tenant_id is given: SET LOCAL app.tenant_id = %s.
      If bypass_rls: SET LOCAL app.bypass_rls = 'on' (workers / platform admin only)."""
  ```
- Use `%s` placeholders directly. Never use the legacy `PostgresCursorWrapper`.
- Use a connection pool (`psycopg2.pool.ThreadedConnectionPool`), sized by an env var.
- The legacy `backend/db.py` stays as it is for legacy modules.

### 4.3 Migrations
- `ops/migrate.py` reads `ops/migrations/*.sql` in lexical order, skips files already recorded in `schema_migrations(filename, applied_at, checksum)`, and applies each file in its own transaction. A checksum mismatch on an applied file means an error, not a silent re-run.
- `001_initial_schema.sql` (legacy) is left alone. New files start at `002`.
- Enable extensions in `002`: `pg_trgm`, `pgcrypto` (optional). PostGIS is **not** required; distance uses a haversine SQL function with a bounding-box prefilter.

### 4.4 Workers
- A single `python -m backend.workers.run` process runs these loops on intervals:
  - outbox worker every 1s
  - reservation expiry every 30s
  - reconciliation nightly at 03:00 IST
  - ops agent (Phase 4) every 15 min
- Each loop claims work with `FOR UPDATE SKIP LOCKED`, so running two worker processes is safe.
- Add a `worker` service to `docker-compose.yml` that uses the same image.
- Dev convenience: with `ENABLE_INPROCESS_WORKERS=true`, `main.py` startup launches the loops in background threads. The default is false.

### 4.5 Frontend
Keep the single Vite app in `cartpilot-merchant/`. Add new route groups. Legacy `/merchant`, `/buyer` and `/pay` stay until Phase 5.
- **Public marketplace:** `/`, `/search`, `/s/:slug`, `/p/:productId`, `/cart`, `/checkout`, `/orders/:id`, `/login`
- **Store admin:** `/store-admin/*` (onboarding wizard, dashboard, products and listings, inventory, orders board, POS, counts, settings; agent inbox and procurement in Phase 4)
- **Platform admin** (minimal): `/platform-admin` to approve tenants and review pending master products

Put shared API client code in `client/src/lib/api/`. Use the existing UI components in `client/src/components` (shadcn-style) and don't add a new UI library.

---

## 5. Data model (Phase 1–3 tables)

All tenant-owned tables have `tenant_id` (denormalized) for RLS. Ids are text with prefixes (`ten_`, `sto_`, `usr_`, `cus_`, `prd_`, `cat_`, `mov_`, `res_`, `ord_`, `pos_`, `imp_`). Every table gets `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, plus `updated_at` where rows are mutable.

### 5.1 Tenancy and identity
```sql
tenants(id PK, name, legal_name, gstin NULL, status TEXT CHECK (status IN ('pending','active','suspended')), created_at)

users(id PK, email UNIQUE NULL, phone UNIQUE NULL, password_hash NULL, name, is_platform_admin BOOL DEFAULT false, created_at)
-- staff/owners. Customers are separate (below).

memberships(id PK, user_id FK, tenant_id FK, store_id FK NULL, role TEXT CHECK (role IN ('owner','manager','staff')), created_at,
            UNIQUE(user_id, tenant_id, store_id))
-- store_id NULL = applies to all stores of the tenant.

customers(id PK, phone UNIQUE NOT NULL, name NULL, email NULL, default_address JSONB NULL, created_at)

otp_codes(phone, code_hash, expires_at, attempts INT DEFAULT 0, created_at)   -- customer login

stores(id PK, tenant_id FK, slug UNIQUE, name, phone,
       address_line, city, state, pincode, lat DOUBLE PRECISION, lng DOUBLE PRECISION,
       timezone TEXT DEFAULT 'Asia/Kolkata',
       opening_hours JSONB,          -- {"mon":[["09:00","21:00"]], ...}
       fulfillment_modes JSONB,      -- ["pickup","delivery","reserve"]
       delivery_radius_km NUMERIC NULL, delivery_fee_paise BIGINT DEFAULT 0, min_order_paise BIGINT DEFAULT 0,
       status TEXT CHECK (status IN ('draft','live','paused','closed')) DEFAULT 'draft',
       settings JSONB NOT NULL DEFAULT '{}',   -- see 5.6
       created_at, updated_at)
```

### 5.2 Master catalog
```sql
categories(id PK, name, parent_id NULL FK, restricted BOOL DEFAULT false,  -- tobacco, alcohol, pharma
           default_online_buffer INT DEFAULT 1, few_left_threshold INT DEFAULT 5)

products(id PK, ean TEXT UNIQUE NULL, name, brand NULL, category_id FK,
         unit TEXT CHECK (unit IN ('piece','g','ml')),  -- base unit for qty
         pack_size INT NULL,                             -- e.g. 500 (g)
         images JSONB DEFAULT '[]', description NULL, attributes JSONB DEFAULT '{}',
         embedding TEXT NULL,                            -- reuse existing MiniLM format
         status TEXT CHECK (status IN ('verified','pending_review')) DEFAULT 'pending_review',
         created_by_tenant_id NULL, normalized_key TEXT,  -- lower(brand|name|pack_size|unit) for exact fuzzy match
         created_at, updated_at)
CREATE INDEX ON products USING gin (name gin_trgm_ops);
CREATE INDEX ON products (normalized_key);
```
`products` and `categories` are **global** (no RLS). Tenants can create `pending_review` products. A platform admin can verify or merge them.

### 5.3 Store products and listings
```sql
store_products(tenant_id, store_id FK, product_id FK,
   store_sku TEXT NULL,
   price_paise BIGINT NOT NULL,          -- counter price
   mrp_paise BIGINT NULL,
   cost_paise BIGINT NULL,               -- needed for margin / dead-stock value (Phase 4)
   tax_rate_bps INT DEFAULT 0,
   -- listing control (owner-decided)
   listed BOOL NOT NULL DEFAULT false,
   online_price_paise BIGINT NULL,       -- NULL = use price_paise
   max_online_qty INT NULL,              -- NULL = no cap
   online_buffer INT NULL,               -- NULL = category default / store default
   -- replenishment (used Phase 4)
   reorder_point INT NULL, reorder_qty INT NULL, preferred_supplier_id NULL,
   active BOOL NOT NULL DEFAULT true,    -- false = discontinued at this store
   created_at, updated_at,
   PRIMARY KEY (store_id, product_id))
```
Quantities are integers in the product's base unit. For loose items sold by weight (`unit='g'`), quantities are grams. MVP: weighed items are sold through POS only and can't be listed online (validate this in the listing endpoint).

### 5.4 Inventory
```sql
stock_levels(tenant_id, store_id, product_id,
   on_hand INT NOT NULL DEFAULT 0,       -- may go negative (I4)
   reserved INT NOT NULL DEFAULT 0 CHECK (reserved >= 0),
   version BIGINT NOT NULL DEFAULT 0,
   updated_at,
   PRIMARY KEY (store_id, product_id))

stock_movements(id PK, tenant_id, store_id, product_id,
   qty_delta INT NOT NULL CHECK (qty_delta <> 0),
   type TEXT NOT NULL CHECK (type IN ('OPENING','RECEIPT','SALE_POS','SALE_ONLINE','RETURN',
        'ADJUSTMENT_COUNT','DAMAGE','EXPIRED','TRANSFER_OUT','TRANSFER_IN')),
   batch_id NULL,                         -- Phase 4
   unit_cost_paise BIGINT NULL,
   ref_type TEXT NULL, ref_id TEXT NULL,  -- e.g. ('order', ord_x), ('pos_sale', pos_x), ('import', imp_x)
   reason TEXT NULL,
   actor_type TEXT CHECK (actor_type IN ('user','customer','agent','system','pos')),
   actor_id TEXT NULL,
   idempotency_key TEXT NOT NULL,
   prev_hash TEXT NOT NULL, hash TEXT NOT NULL,
   created_at,
   UNIQUE (store_id, idempotency_key))
CREATE INDEX ON stock_movements (store_id, product_id, created_at);
CREATE INDEX ON stock_movements (store_id, type, created_at);
-- Revoke UPDATE/DELETE on stock_movements from the app role (I8).

reservations(id PK, tenant_id, store_id, order_id, product_id, qty INT CHECK (qty > 0),
   status TEXT CHECK (status IN ('active','converted','released','expired')),
   expires_at TIMESTAMPTZ NOT NULL, created_at, updated_at)
CREATE INDEX ON reservations (status, expires_at);
CREATE INDEX ON reservations (order_id);
```

### 5.5 Orders, POS, outbox, webhooks, search
```sql
orders(id PK, tenant_id, store_id, customer_id NULL,
   channel TEXT CHECK (channel IN ('web','mcp_agent')),
   fulfillment TEXT CHECK (fulfillment IN ('pickup','delivery','reserve')),
   status TEXT NOT NULL,                       -- see 9.2
   subtotal_paise, delivery_fee_paise, discount_paise, total_paise BIGINT,
   payment_status TEXT CHECK (payment_status IN ('unpaid','paid','refund_pending','refunded','pay_at_store')),
   razorpay_order_id NULL, razorpay_payment_id NULL,
   pickup_code TEXT NULL,                      -- 6 digits, shown to customer, verified at counter
   delivery_address JSONB NULL, slot_start TIMESTAMPTZ NULL, slot_end TIMESTAMPTZ NULL,
   expires_at TIMESTAMPTZ NULL,                -- payment / hold deadline
   idempotency_key TEXT NOT NULL, UNIQUE (customer_id, idempotency_key),
   created_at, updated_at)

order_items(id PK, order_id FK, tenant_id, product_id, name_snapshot, qty INT, unit_price_paise BIGINT, line_total_paise BIGINT)

order_events(id BIGSERIAL PK, order_id, tenant_id, from_status NULL, to_status, actor_type, actor_id NULL, note NULL, created_at)

pos_sales(id PK, tenant_id, store_id, cashier_user_id, client_txn_id TEXT NOT NULL,
   total_paise BIGINT, payment_mode TEXT CHECK (payment_mode IN ('cash','upi','card')),
   order_id NULL,                               -- set when this POS sale completes a 'reserve' order
   created_at, UNIQUE (store_id, client_txn_id))
pos_sale_items(id PK, pos_sale_id FK, tenant_id, product_id, qty, unit_price_paise, line_total_paise)

outbox(id BIGSERIAL PK, aggregate_type, aggregate_id, event_type, payload JSONB,
   created_at, processed_at NULL, attempts INT DEFAULT 0, last_error NULL)
CREATE INDEX ON outbox (processed_at) WHERE processed_at IS NULL;

processed_webhooks(provider TEXT, event_id TEXT, received_at, PRIMARY KEY (provider, event_id))

import_jobs(id PK, tenant_id, store_id, status TEXT, source TEXT, filename, total_rows, summary JSONB, created_at, updated_at)
import_rows(id PK, job_id FK, tenant_id, row_no, raw JSONB,
   match_type TEXT CHECK (match_type IN ('ean','exact_key','suggested','new','error')),
   matched_product_id NULL, suggestions JSONB NULL, resolution TEXT NULL, error NULL)

listing_search(store_id, product_id, tenant_id,
   store_slug, store_name, store_lat, store_lng, store_status,
   product_name, brand, category_id, category_name, image_url,
   price_paise BIGINT,                  -- effective online price
   availability TEXT CHECK (availability IN ('in_stock','few_left','out_of_stock')),
   available_qty INT,                   -- NOT exposed publicly; used for ranking/caps
   visible BOOL,                        -- final "show on site" flag
   search_tsv TSVECTOR, updated_at,
   PRIMARY KEY (store_id, product_id))
CREATE INDEX ON listing_search USING gin (search_tsv);
CREATE INDEX ON listing_search USING gin (product_name gin_trgm_ops);
CREATE INDEX ON listing_search (visible, category_id);
```
`listing_search` is a **read model**. Only `marketplace/listing_index.py` writes to it, driven by the outbox. It holds no secrets, only what's safe to show publicly, so it has no RLS.

### 5.6 Store settings (`stores.settings` JSONB, with defaults)
```json
{
  "default_online_buffer": 1,
  "few_left_threshold": 5,
  "hide_out_of_stock_online": false,
  "auto_list_on_import": true,
  "payment_ttl_minutes": 15,
  "reserve_hold_minutes": 120,
  "allow_restricted_categories": false
}
```
Validate settings with a Pydantic model so unknown keys are rejected and defaults are filled in.

### 5.7 Row-Level Security
- Enable RLS on every table that has `tenant_id`.
- Policy: `USING (current_setting('app.bypass_rls', true) = 'on' OR tenant_id = current_setting('app.tenant_id', true))`. Use the same expression for `WITH CHECK`.
- The app connects as a non-superuser role `cartpilot_app`, so RLS actually applies (superusers bypass it). Document this in the report, and provide SQL to create the role in a migration or a setup note.
- RLS is **defense in depth**. The primary check is still the app-level membership check (§6.3). Both must exist.

---

## 6. Auth and access control

### 6.1 Staff and owners
- Email + password, hashed with `bcrypt` (add `bcrypt` and `PyJWT` to `requirements.txt`).
- `POST /api/auth/signup` creates a user and a tenant (status `pending`, or `active` if `AUTO_APPROVE_TENANTS=true` for dev) with an `owner` membership.
- `POST /api/auth/login` returns a JWT access token (12h) containing `sub` and `kind: "staff"`. Memberships are **not** put in the token. They're loaded per request so revocation works immediately.
- Staff invites (Phase 2): an owner creates a staff user with a temporary password and gives them a store-scoped `staff` or `manager` membership.

### 6.2 Customers
- Phone OTP: `POST /api/auth/otp/request {phone}` and `POST /api/auth/otp/verify {phone, code}` return a JWT with `kind: "customer"`.
- No SMS provider in this plan. With `OTP_DEV_MODE=true`, the code is logged and `123456` is always accepted. Leave an `SmsSender` interface with a `LogSmsSender` implementation.
- Rate-limit OTP requests to 5 per phone per hour, and allow at most 5 verify attempts per code.

### 6.3 FastAPI dependencies (in `core/auth.py`)
```python
current_staff() -> StaffContext            # 401 if missing/invalid
current_customer() -> CustomerContext
require_store_access(store_id, roles={"owner","manager","staff"}) -> StoreContext
    # loads membership; 404 (not 403) if the user has no membership for that store's tenant (don't leak existence)
    # opens transaction(tenant_id=store.tenant_id) for the request
require_platform_admin()
```
Rules:
- Staff endpoints take `store_id` from the **path**, then check membership. Never trust `tenant_id` or `store_id` from the request body.
- Role matrix:
  - `staff`: POS, view stock, the orders board (transitions only), counts
  - `manager`: everything staff can do, plus listings, prices, adjustments and settings
  - `owner`: everything a manager can do, plus stores, members and go-live/pause

---

## 7. Inventory service — the heart of the system

File: `backend/inventory/service.py`. Every function takes an open connection from `transaction()` and **doesn't commit**. The caller owns the transaction, which lets a POS sale or order transition be atomic together with its stock effects.

### 7.1 `record_movement`
```python
def record_movement(conn, *, tenant_id, store_id, product_id, qty_delta: int, type: str,
                    idempotency_key: str, actor_type: str, actor_id: str | None,
                    ref_type=None, ref_id=None, reason=None, unit_cost_paise=None,
                    batch_id=None, allow_negative: bool = False) -> Movement:
```
Steps, in this order:
1. If a movement with `(store_id, idempotency_key)` exists, **return it unchanged** (I5). Use `INSERT ... ON CONFLICT (store_id, idempotency_key) DO NOTHING RETURNING`. If nothing comes back, select the existing row and return it.
   - Do the idempotency check *before* touching `stock_levels`. Simplest approach: lock first (step 2), then check the existing key, then insert.
2. Lock or create the stock row: `INSERT INTO stock_levels(...) VALUES (..., 0, 0) ON CONFLICT DO NOTHING;` then `SELECT ... FROM stock_levels WHERE store_id=%s AND product_id=%s FOR UPDATE`.
3. Compute `new_on_hand = on_hand + qty_delta`. If `new_on_hand < 0` and `not allow_negative`, raise `InsufficientStock`. POS sales and count adjustments pass `allow_negative=True`; when that leads to a negative balance, emit an outbox event `stock.negative`.
4. Compute the hash chain:
   - `prev_hash` is the hash of the store's latest movement (lock with `SELECT ... ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE`, or keep a `store_chain_heads(store_id, last_hash)` row locked `FOR UPDATE`; the second option is preferred because it's cheaper and race-free).
   - `hash = sha256(prev_hash + canonical_json(movement_fields))`
5. Insert the movement. Update `stock_levels SET on_hand = new_on_hand, version = version + 1, updated_at = now()`.
6. `outbox.emit(conn, 'stock', f'{store_id}:{product_id}', 'stock.changed', {...})`.

Add the `store_chain_heads(store_id PK, tenant_id, last_hash, last_movement_id)` table to migration 002.

### 7.2 `reserve_items` (all-or-nothing)
```python
def reserve_items(conn, *, tenant_id, store_id, order_id, items: list[tuple[product_id, qty]],
                  ttl: timedelta) -> list[Reservation]:
```
1. **Sort items by `product_id`** before locking. A consistent lock order prevents deadlocks.
2. For each item, run a single conditional update:
   ```sql
   UPDATE stock_levels sl
      SET reserved = reserved + %(qty)s, version = version + 1, updated_at = now()
     FROM store_products sp
    WHERE sl.store_id = %(store)s AND sl.product_id = %(pid)s
      AND sp.store_id = sl.store_id AND sp.product_id = sl.product_id
      AND sp.listed AND sp.active
      AND (sl.on_hand - sl.reserved - %(buffer)s) >= %(qty)s
      AND (sp.max_online_qty IS NULL OR sl.reserved + %(qty)s <= sp.max_online_qty)
   RETURNING sl.*;
   ```
   Compute `buffer` with `availability.effective_buffer(store, store_product, category)`. **That function is the only place the buffer rule lives.**
   - Postgres re-evaluates the WHERE clause after acquiring the row lock (READ COMMITTED), so two concurrent requests for the last unit can't both succeed.
   - Note on `max_online_qty`: as written it caps *concurrently reserved* units. MVP interpretation: "at most N units can be held for online at once." Document this in the report.
3. If any item returns 0 rows, raise `InsufficientStock(unavailable=[...])`. The caller rolls back, so all-or-nothing works naturally.
4. Insert `reservations` rows (`status='active'`, `expires_at = now + ttl`), and emit `stock.changed` per item.

### 7.3 Other functions
```python
release_reservations(conn, *, order_id, to_status: 'released'|'expired', reason) -> None
    # lock active reservations of the order FOR UPDATE; reserved -= qty per item; set status; emit stock.changed
convert_reservations(conn, *, order_id, actor_type, actor_id) -> list[Movement]
    # for each active reservation: reserved -= qty, then record_movement(type='SALE_ONLINE', qty_delta=-qty,
    # idempotency_key=f"order:{order_id}:{product_id}:sale", ref=('order', order_id)); status='converted'
extend_reservations(conn, *, order_id, new_expires_at)
adjust_to_count(conn, *, store_id, product_id, counted_qty, actor..., count_session_id) -> Movement | None
    # delta = counted_qty - on_hand (locked). If 0, no movement. type='ADJUSTMENT_COUNT', allow_negative=True.
    # NOTE: counted_qty means physical units on the shelf, which still includes units reserved but not yet picked.
    # Store UI must tell staff to count reserved-but-not-picked items too. (Document this.)
record_pos_sale(...)  # lives in pos/service.py but calls record_movement per line with type='SALE_POS', allow_negative=True
```

### 7.4 Availability (single source of truth)
File: `backend/inventory/availability.py`
```python
def effective_buffer(store_settings, store_product, category) -> int:
    # store_product.online_buffer ?? category.default_online_buffer ?? store_settings.default_online_buffer

def compute_availability(store, store_product, category, stock_level) -> AvailabilityResult:
    available = stock_level.on_hand - stock_level.reserved - effective_buffer(...)
    if store_product.max_online_qty is not None:
        available = min(available, store_product.max_online_qty - stock_level.reserved)
    available = max(available, 0)
    state = 'out_of_stock' if available == 0 else ('few_left' if available <= few_left_threshold else 'in_stock')
    visible = (store.status == 'live' and store_product.listed and store_product.active
               and (not category.restricted or store.settings.allow_restricted_categories)
               and product.unit == 'piece'                   # MVP: no weighed items online
               and not (state == 'out_of_stock' and store.settings.hide_out_of_stock_online))
    return AvailabilityResult(available_qty=available, state=state, visible=visible)
```
`listing_index.refresh_listing`, the search endpoints and the store-admin listing table all use this. The SQL in `reserve_items` must match it, so add a test that asserts they agree on randomized inputs (§12).

### 7.5 Reconciliation (`inventory/reconcile.py` + nightly job)
For each store:
- Recompute `SUM(qty_delta)` per product and compare it with `on_hand` (I1).
- Recompute active reserved per product and compare it with `reserved` (I2).
- Verify the hash chain over the store's movements in order (I8).
- Write the results to a `reconciliation_runs(id, store_id, started_at, finished_at, ok BOOL, mismatches JSONB)` table (add it in migration 002). On a mismatch, emit an `inventory.mismatch` outbox event.
- **Never auto-fix.** Fixing is a deliberate admin action.

Expose this as `GET /api/stores/{id}/inventory/reconciliation/latest` and `POST .../run` (owner only).

### 7.6 Enforcement test
`tests/platform/test_inventory_single_writer.py` scans `backend/**/*.py` and fails if any file outside `backend/inventory/` contains `INSERT INTO stock_movements`, `UPDATE stock_levels`, `INSERT INTO stock_levels` or `UPDATE reservations` / `INSERT INTO reservations`. Match case-insensitively and collapse whitespace.

---

## 8. API surface (Phases 1–3)

All routes return JSON, and errors look like `{"error": {"code": "INSUFFICIENT_STOCK", "message": "...", "details": {...}}}`. Use Pydantic request and response models. Money fields are named `*_paise`.

### 8.1 Auth — `/api/auth`
| Method | Path | Who | Notes |
|---|---|---|---|
| POST | `/signup` | public | Creates a user, a tenant and an owner membership |
| POST | `/login` | public | Returns a staff JWT |
| POST | `/otp/request` | public | Customer OTP |
| POST | `/otp/verify` | public | Returns a customer JWT, creating the customer if needed |
| GET | `/me` | any token | Staff: user, memberships and stores. Customer: profile |

### 8.2 Tenancy — `/api/tenants`, `/api/stores`
| Method | Path | Role |
|---|---|---|
| POST | `/api/stores` | owner (of tenant in body, verified against memberships). Creates a draft store, slug auto-generated from name + city and made unique with a suffix |
| GET | `/api/stores/{id}` | staff+ |
| PATCH | `/api/stores/{id}` | manager+. Address, hours, modes, settings |
| POST | `/api/stores/{id}/go-live` | owner. Validates lat/lng, hours, at least one fulfillment mode and at least one listed product. Sets status to `live` and emits `store.changed` |
| POST | `/api/stores/{id}/pause` / `/resume` | owner |
| POST | `/api/stores/{id}/members` | owner. Invite staff or manager |
| GET | `/api/platform/tenants?status=pending` / POST `/api/platform/tenants/{id}/approve` | platform admin |

### 8.3 Catalog import and listings — `/api/stores/{id}/...`
| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `/import/template` | staff+ | CSV header: `ean,name,brand,category,unit,pack_size,price_rupees,mrp_rupees,cost_rupees,stock,store_sku,tax_rate_percent` |
| POST | `/import/csv` | manager+ | Creates an `import_job`. Processed synchronously for ≤ 2,000 rows; bigger files are processed by the worker. Returns the job |
| GET | `/import/jobs/{job_id}` | staff+ | Status and summary counts by `match_type` |
| GET | `/import/jobs/{job_id}/rows?match_type=suggested` | staff+ | For the review screen |
| POST | `/import/jobs/{job_id}/resolve` | manager+ | `[{row_id, action: 'accept_suggestion'|'create_new'|'skip', product_id?}]` |
| POST | `/import/jobs/{job_id}/commit` | manager+ | Applies the job (§10.2). Idempotent |
| GET | `/products?q=&category=&listed=&availability=&page=` | staff+ | Store's products with stock, availability and listing fields |
| PATCH | `/products/{product_id}` | manager+ | Price, online price, listed, caps, buffer, reorder fields |
| POST | `/products/bulk-listing` | manager+ | `{filter: {category_ids?, q?, availability?}, listed: bool}` returns the count changed. Emits one `listing.changed` per product |

### 8.4 Inventory — `/api/stores/{id}/inventory/...`
| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `/stock?q=&low_only=` | staff+ | on_hand, reserved, available, state |
| GET | `/movements?product_id=&type=&from=&to=` | staff+ | Paginated ledger |
| POST | `/adjustments` | manager+ | `{product_id, qty_delta, type: DAMAGE|EXPIRED|RETURN|RECEIPT, reason, idempotency_key}` (simple receiving before procurement exists) |
| POST | `/counts` | staff+ | Starts a count session `{product_ids? or category_id?}` |
| POST | `/counts/{session_id}/lines` | staff+ | `{product_id, counted_qty}` (saved, not applied) |
| POST | `/counts/{session_id}/apply` | manager+ | Calls `adjust_to_count` per line in one transaction. Returns the variances |

Add `count_sessions(id, tenant_id, store_id, status, created_by, created_at, applied_at)` and `count_lines(session_id, product_id, counted_qty, expected_on_hand_at_apply, delta)` to migration 002 or 003.

### 8.5 POS — `/api/stores/{id}/pos/...`
| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `/lookup?ean=` or `?q=` | staff+ | Product + counter price + on_hand |
| POST | `/sales` | staff+ | `{client_txn_id, items:[{product_id, qty, unit_price_paise?}], payment_mode, order_id?}`. One transaction: insert `pos_sales` (idempotent on `client_txn_id`, so a duplicate returns the original sale), then `record_movement(SALE_POS, allow_negative=True, idempotency_key=f"pos:{client_txn_id}:{product_id}")` per line. Price overrides need manager+ |

### 8.6 Marketplace (public) — `/api/market/...`
| Method | Path | Notes |
|---|---|---|
| GET | `/stores?lat=&lng=&radius_km=10` | Live stores sorted by distance, with open/closed state now |
| GET | `/stores/{slug}` | Store profile + categories that have visible items |
| GET | `/search?q=&lat=&lng=&radius_km=&store=<slug>&category=&in_stock_only=&page=` | Reads **only** `listing_search WHERE visible`. Groups by product when no store filter is given: `{product, offers:[{store, price_paise, availability, distance_km}]}`. When `store` is set: a flat list for that store. Ranking: `ts_rank` / trigram similarity, then availability (in_stock > few_left > out), then distance |
| GET | `/products/{product_id}` | Product + offers from nearby stores |
| GET | `/products/{product_id}/substitutes?store=<slug>` | Phase 3 nice-to-have: embedding-similar visible, in-stock items in the same store |

Never return `available_qty`, `cost_paise` or `on_hand` from public endpoints.

### 8.7 Orders — customer `/api/orders`, store `/api/stores/{id}/orders`
See §9.

---

## 9. Online ordering

### 9.1 Cart model
- The cart lives client-side (localStorage) **and is restricted to one store** in the MVP. Adding an item from a different store asks "Start a new cart from <store>?" Multi-store carts are out of scope.
- The server never trusts client prices. `POST /api/orders` recomputes everything from `store_products`.

### 9.2 Order state machine (`orders/state_machine.py`)
```
                    ┌──────────────(expired: worker)──────────────┐
pickup/delivery:  PENDING_PAYMENT ──paid──> CONFIRMED ──> PICKING ──> READY_FOR_PICKUP ──handover──> COMPLETED
                         │                     │            │     └─> OUT_FOR_DELIVERY ──delivered──> COMPLETED
                         └─cancel─> CANCELLED  └──cancel────┴──> CANCELLED (refund)
reserve:          RESERVED ──paid at counter (POS sale with order_id)──> COMPLETED
                     ├─(hold expired: worker)─> EXPIRED
                     └─cancel─> CANCELLED
late-payment edge: PENDING_PAYMENT expired, then payment.captured arrives ─> try re-reserve ─ ok ─> CONFIRMED
                                                                        └ fail ─> FAILED_STOCK (auto refund)
```
- Define transitions as a dict `{from_status: {to_status: allowed_actor_types}}`. `transition(conn, order, to, actor)` validates the move, updates the order, inserts `order_events` and emits `order.changed`, all in the caller's transaction.
- **Stock effects per transition** (in the same transaction):
  | Transition | Stock effect |
  |---|---|
  | create (PENDING_PAYMENT / RESERVED) | `reserve_items` with TTL = `payment_ttl_minutes` or `reserve_hold_minutes` |
  | PENDING_PAYMENT → CONFIRMED | extend reservation `expires_at` to NULL-equivalent (far future) or a store-level pick deadline. MVP: extend by 24h |
  | → READY_FOR_PICKUP | none (still reserved) |
  | READY_FOR_PICKUP → COMPLETED, CONFIRMED/PICKING → OUT_FOR_DELIVERY | `convert_reservations` (the goods leave the store at this point) |
  | RESERVED → COMPLETED | the POS sale with `order_id` converts the reservations (the POS service calls `convert_reservations` instead of writing separate SALE_POS lines for reserved items) |
  | → CANCELLED / EXPIRED (before conversion) | `release_reservations` |
  | OUT_FOR_DELIVERY → CANCELLED (delivery failed) | `record_movement(RETURN, +qty)` + refund |
- `pickup_code`: 6 random digits generated at CONFIRMED or RESERVED. The store must submit it with the handover transition.

### 9.3 `POST /api/orders` (customer)
Body: `{store_slug, fulfillment, items:[{product_id, qty}], delivery_address?, slot?, idempotency_key}`
1. Idempotency: if `(customer_id, idempotency_key)` exists, return that order.
2. Validate the store is live, open (or the slot is in opening hours), offers the mode, the delivery address is within radius (haversine), and `total >= min_order`.
3. Load `store_products` and recompute prices from `online_price_paise ?? price_paise`.
4. In one transaction: insert the order and items, run `reserve_items`, and transition to PENDING_PAYMENT (pickup/delivery) or RESERVED (reserve, `payment_status='pay_at_store'`).
5. For pickup/delivery, create the Razorpay order **after** commit using `payments.py`, which wraps `backend/integrations/razorpay_client.py` and puts `notes.order_id = <our id>` on it. Respect `BYPASS_RAZORPAY` the same way the legacy code does. Store `razorpay_order_id` in a second small transaction. If Razorpay creation fails, release the reservations and cancel the order with the reason recorded.
6. On `InsufficientStock`, return 409 with the unavailable product ids. The frontend shows them and offers substitutes.

### 9.4 Payment webhook
Update `backend/api/routes_webhook.py` minimally. This is an allowed legacy edit in Phase 3:
- Replace in-memory `_processed_event_ids` with an insert into `processed_webhooks` (`ON CONFLICT DO NOTHING`). If the row already existed, return 200 immediately.
- If `notes.order_id` starts with `ord_`, route to `orders.service.handle_payment_captured / handle_payment_failed`. Otherwise keep the legacy path unchanged.
- `handle_payment_captured`:
  - order in PENDING_PAYMENT → CONFIRMED
  - order already EXPIRED → re-reserve:
    - success: CONFIRMED
    - failure: FAILED_STOCK + issue a refund through the existing razorpay client
  - order CANCELLED → refund
- Verify the signature exactly as the current code does.

### 9.5 Workers for orders
- `reservation_expiry.py` runs every 30s:
  ```sql
  SELECT DISTINCT order_id FROM reservations
  WHERE status='active' AND expires_at < now()
  LIMIT 200 FOR UPDATE SKIP LOCKED
  ```
  For each order, in its own transaction: transition PENDING_PAYMENT → EXPIRED or RESERVED → EXPIRED, which releases the reservations.

### 9.6 Store orders board
- `GET /api/stores/{id}/orders?status=` (staff+)
- `POST /api/stores/{id}/orders/{oid}/transition {to, pickup_code?, note?}` (staff+). Only store-actor transitions are allowed.
- Cancellation by the store requires a reason and triggers a refund if paid.

---

## 10. Store onboarding and catalog import

### 10.1 Onboarding wizard (frontend `/store-admin/onboarding`)
1. Business details: name, legal name, GSTIN (optional)
2. Store details: name, address, pin a location on a map (Leaflet + OSM tiles is fine; lat/lng can also be typed in), hours, fulfillment modes, delivery radius and fee
3. Import inventory: download the template → upload CSV → see the match summary → review **suggested** matches (accept / create new / skip) → commit
4. Listing review: a table of all imported products with listing toggles, bulk "list all in category", and a default that follows `auto_list_on_import`. Restricted categories show a lock icon and can't be listed unless the setting allows it.
5. Go live: a checklist (location, hours, ≥1 mode, ≥1 listed) and a button. Show the public store URL `/s/<slug>`.

Each step saves through the API, so the wizard can be resumed.

### 10.2 Import matching and commit (`catalog/import_service.py`)
Per row:
1. Validate: price > 0, stock is an integer ≥ 0, unit is valid, and the category name maps to a `categories` row. Unknown category → `error` with a hint. Seed a reasonable Indian-retail category tree in migration: Grocery & Staples, Dairy, Beverages, Snacks, Personal Care, Household, Baby Care, Stationery, Electronics Accessories, Pharma (restricted), Tobacco (restricted), etc.
2. Match:
   - `ean` present and found → `match_type='ean'`
   - else `normalized_key` match → `exact_key`
   - else embedding top-3 with cosine ≥ 0.90 → `suggested` (store the suggestions JSON). Reuse the existing MiniLM model loader. If the model isn't available, skip this step and fall through to `new`.
   - else → `new`
3. Commit (after review), one transaction per 500 rows:
   - `new` and accepted `create_new` rows → insert into `products` (`status='pending_review'`, `created_by_tenant_id`)
   - upsert `store_products` (prices are converted from rupees to paise by multiplying by 100 and rounding half-up from a Decimal, never a float)
   - **Stock:**
     - first import of a product at this store → `record_movement(OPENING, qty=stock, idempotency_key=f"import:{job_id}:{product_id}")`
     - **re-import** → **never overwrite**. If `stock != on_hand`, record `ADJUSTMENT_COUNT` with `delta = stock - on_hand`, and list it in the job summary so the owner sees what changed
   - `listed` = `auto_list_on_import AND NOT category.restricted AND unit == 'piece'`, applied only to products new to this store. Re-import never changes existing listing choices.
   - emit `listing.changed` per product

---

## 11. Outbox and the marketplace read model

- `core/outbox.emit(...)` inserts into `outbox` **in the same transaction** as the business change.
- `outbox_worker` loop:
  ```sql
  SELECT * FROM outbox WHERE processed_at IS NULL ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED
  ```
  Dispatch by event type:
  | Event | Action |
  |---|---|
  | `stock.changed`, `listing.changed` | `refresh_listing(store_id, product_id)` |
  | `store.changed` | refresh all listings of that store (batch) |
  | `product.changed` | refresh that product across all stores |
  | `order.changed`, `stock.negative`, `inventory.mismatch` | Phase 3: no-op; Phase 4: notifications / agent inbox |

  Mark `processed_at`. On an exception, increment `attempts` and set `last_error`. After 10 attempts, leave it for manual review and log it.
- `refresh_listing` is idempotent. It recomputes the row from source tables using `compute_availability` and upserts `listing_search`.
- Also provide `python -m backend.marketplace.listing_index --rebuild [--store <id>]` to rebuild the read model from scratch.

---

## 12. Tests to write (Kshitij runs them)

Put them in `tests/platform/`. They need a real Postgres: use `TEST_DATABASE_URL`, and skip the module with a clear message if it isn't set. Each test module creates a fresh schema or truncates tables in a fixture, and applies the migrations through `ops/migrate.py`.

Required tests:
1. **Concurrency on the last unit:** on_hand = 1, buffer = 0. 20 threads call `reserve_items` for qty 1 at the same time. Exactly 1 succeeds, `reserved == 1`, and I2 holds.
2. **All-or-nothing reservation:** a 3-item order where item 3 is short leaves no reservation and no change to items 1–2.
3. **Deadlock safety:** two orders reserving [A, B] and [B, A] concurrently, 50 iterations, no deadlock errors.
4. **Idempotency:** the same POS `client_txn_id` posted twice gives one sale and one movement per line. The same webhook event id twice gives a single transition.
5. **Ledger invariant:** a random sequence of 500 operations (opening, POS sales, receipts, reserve, convert, release, counts) leaves I1 and I2 true for all products, and the hash chain verifies.
6. **Negative stock:** a POS sale beyond on_hand is allowed, on_hand goes negative and `stock.negative` is emitted. An online reservation in the same state fails.
7. **Expiry:** a reservation past `expires_at` gets released by the worker function, and the order becomes EXPIRED.
8. **Late payment:**
   - expired order + `payment.captured` + stock still available → CONFIRMED
   - expired order + `payment.captured` + stock gone → FAILED_STOCK + refund called (mock the razorpay client)
9. **Tenant isolation:**
   - staff of tenant A gets 404 on every store-scoped endpoint for tenant B's store
   - with RLS on and `app.tenant_id` set to A, a raw `SELECT * FROM stock_levels` returns only A's rows
10. **Availability parity:** for 1,000 random combinations of (on_hand, reserved, buffer, max_online_qty, listed, status), `compute_availability(...).available_qty >= qty` gives the same answer as whether the reservation SQL succeeds.
11. **Single writer** (§7.6).
12. **Import re-run:** importing the same CSV twice creates no duplicate products and no extra OPENING movements. Changing one stock value creates exactly one ADJUSTMENT_COUNT.
13. **Public endpoints don't leak:** search responses never contain `available_qty`, `cost_paise` or `on_hand`, and never include items from paused or draft stores or unlisted items.

---

## 13. Phases

Each phase ends with the report described in §0.3.

### Phase 0 — Foundations
- `backend/core/*` (config, db with `transaction()`, ids, money, errors, outbox, audit helper)
- `ops/migrate.py` and `002_platform_core.sql` containing **all tables in §5**, plus `store_chain_heads`, `reconciliation_runs`, `count_sessions`, `count_lines`, the category seed, RLS policies and the extensions
- Auth (§6) with signup, login, OTP and `/me`
- Mount the new routers in `main.py`. Add the `worker` service to `docker-compose.yml`. Add a `requirements.txt` update.

**Done when:** migrations apply on an empty DB; signup → login → `/me` works; customer OTP works in dev mode.

### Phase 1 — Multi-store + inventory core
- `tenancy/` routes for stores and members (§8.2)
- `inventory/service.py`, `availability.py`, `reconcile.py`, inventory routes (§8.4), count sessions
- `workers/run.py` with the outbox worker, reservation expiry (it can be a no-op until orders exist, but wire it up) and reconciliation
- `marketplace/listing_index.py` (`refresh_listing` + rebuild command)
- `ops/seed_platform_demo.py`: 1 tenant, 3 stores in one city with real-looking lat/lng, ~300 products from the existing `seed_catalog.json` mapped to the new categories, and 60 days of history **generated through the inventory service** (OPENING, weekly RECEIPTs, daily SALE_POS with day-of-week patterns, a few DAMAGE/EXPIRED, and some deliberately slow movers). This gives Phase 4 real data.
- Tests 1–7, 9 (the inventory half), 10 and 11

**Done when:** the seed runs; the movements ledger for any product reconciles; the reconciliation job reports ok; the concurrency test design is in place.

### Phase 2 — Onboarding, import, listings, POS
- Catalog import (§10.2) with the review flow, listing endpoints (§8.3) and bulk listing
- POS endpoints (§8.5)
- Frontend `/store-admin`:
  - onboarding wizard (§10.1)
  - products & listings table (inline toggles, online price, bulk actions, filter by availability)
  - inventory page (stock table + movement history drawer per product)
  - count session screen
  - **POS screen**: barcode input that autofocuses (a USB scanner acts as a keyboard), a typeahead fallback, a cart, a payment mode and a "Complete sale" button. It generates `client_txn_id` (crypto.randomUUID) per sale. **Offline queue:** if the POST fails because of the network, store the sale in IndexedDB and retry with the same `client_txn_id` when back online. Show a "N sales pending sync" badge.
  - settings page (store settings §5.6, hours, modes)
- Tests 4 (POS part), 6 and 12

**Done when:** a new owner can sign up, create a store, import a CSV, review matches, choose listings, make a POS sale (including offline then reconnect), and see the ledger update.

### Phase 3 — Marketplace website + online orders
- Marketplace endpoints (§8.6) and the orders module (§9) with the state machine, payments, webhook changes and the expiry worker
- Frontend public site:
  - **Home:** a location picker (browser geolocation or pincode/city search; store the chosen lat/lng in localStorage), nearby stores and a search bar
  - **Search results:** products grouped with "available at N stores" and per-store offer rows. Filters: **store** (chips/dropdown of nearby stores), category, in stock only. With a store selected, show a flat list and a header showing that store's open/closed state.
  - **Store page** `/s/:slug`: info, hours, categories and products with availability badges
  - **Product page:** offers across stores, sorted by availability, then distance
  - **Cart** (single store) → **Checkout:** fulfillment mode, address/slot, login by OTP if needed, place order → Razorpay (or the bypass flow; reuse the existing `FakeRazorpayCheckout` page pattern) → order page
  - **Order page:** status timeline from `order_events` (poll every 10s), pickup code, cancel button where allowed
  - On a 409 at checkout, show the unavailable items and offer substitutes or "try another store"
- Store admin **orders board:** columns by status, actions per card, pickup code entry at handover, polling every 10s, and a sound or visual cue for new orders
- Tests 7, 8, 9 (API part) and 13

**Done when:** a customer can find an item, filter by store, place a pickup order, pay (bypass mode), and the store can move it to COMPLETED. The ledger then shows SALE_ONLINE, and the site availability updates within a few seconds. The reserve-and-pay-in-store flow works end to end through POS.

### Phase 4 — Ops agent + procurement (plan only for now; detail it in a follow-up spec before building)
Scope to be expanded in `06_OPS_AGENT_SPEC.md` after Phase 3 review:
- Suppliers, supplier_products (cost, lead time, MOQ), purchase orders, goods receipts (each GRN line → a RECEIPT movement), and batches with expiry (movements get `batch_id`, FEFO consumption)
- Sales velocity from `stock_movements` of type `SALE_*` (fixes §2 issues 2 and 3), plus a day-of-week weighted 28-day moving average forecast
- Detectors:
  - stockout risk (days of cover < lead time + safety)
  - slow or dead stock (no sale in N days, with stock value at cost above a threshold)
  - near expiry
  - negative stock / count variance
  - high reservation no-show rate
- Actions: draft PO, propose a markdown (sets `online_price_paise` and/or the counter price within `max_markdown_pct`), delist, create a count task, create a transfer suggestion between stores
- Autonomy policy per store (reusing the guardrail pattern): auto-execute below thresholds, otherwise put the action in an **approval inbox**. Every agent action goes through the same services (inventory, listings, procurement), with `actor_type='agent'` and an explanation string.
- Razorpay Route payouts per store (behind a flag, if Route access is available)

### Phase 5 — Legacy migration and cleanup (separate spec later)
- Migrate the legacy demo `catalog` into a "Demo Store" tenant using the import service
- Make the MCP tools and buyer agent store-aware (`search_catalog` → marketplace search with location/store; `propose_cart`/`checkout` → orders API)
- Rescope recommendations/upsell per store, reading from the new tables
- Retire `/merchant` and `/buyer`, the growth agent's stagnation logic, the old `policy_config`, the SQLite path and the `?`-translation wrapper

---

## 14. Out of scope (for now)
- Multi-store carts and split orders
- Third-party delivery partners (the store does its own delivery and just marks the status)
- SSR/SEO for the marketplace
- Native mobile apps
- GST-compliant invoicing (we only store the tax rate)
- Loyalty and coupons (the legacy recovery-offer coupons are not ported)
- ML demand forecasting beyond a moving average
- Connectors for existing POS systems (Tally, Gofrugal, Marg, etc.). Leave a clean `POST /pos/sales` contract so a connector can call it later.

---

## 15. Environment variables (new)
```
DATABASE_URL=postgresql://cartpilot_app:...@localhost:5432/cartpilot
DATABASE_ADMIN_URL=postgresql://postgres:...@localhost:5432/cartpilot   # migrations only
DB_POOL_MAX=10
JWT_SECRET=change-me
JWT_TTL_HOURS=12
OTP_DEV_MODE=true
AUTO_APPROVE_TENANTS=true
ENABLE_INPROCESS_WORKERS=false
TEST_DATABASE_URL=postgresql://...cartpilot_test
# existing: RAZORPAY_*, BYPASS_RAZORPAY, GEMINI_API_KEY
```
Add them to `.env.example` with comments. Never put real secrets in any committed file.

---

## 16. Checklist for each phase report
- [ ] Files added/changed listed
- [ ] Migrations listed, and they apply cleanly on an empty DB (explain how you checked, or say you couldn't)
- [ ] Which invariants (§3) the phase's tests cover
- [ ] Manual verification steps with exact commands/URLs
- [ ] Deviations from this plan + reasons
- [ ] Open questions for Kshitij
