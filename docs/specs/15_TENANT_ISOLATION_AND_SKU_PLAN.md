# 15 — Tenant Isolation Hardening & SKU Codes

**For:** the implementing agent
**Two parts:**
- **Part A:** make every business (tenant) a sealed box in the database, with `tenant_id` as the key that decides which box a request can see.
- **Part B:** give every item a readable SKU like `FLO-001-5KG`, unique within the tenant.

Read section 0, then all of Part A before touching code. Part A changes how every query gets its permissions.

---

## 0. Ground rules

1. **Don't commit or push anything.** The owner handles git.
2. **Don't run test suites without the owner's permission.** Write the isolation tests (A9); the owner runs them. `tsc --noEmit` and Python `ast.parse` checks are fine.
3. Every schema change goes in idempotent migrations: `015_tenant_isolation.sql` (Part A) and `016_sku_codes.sql` (Part B). Seed data and backfills are separate scripts with a **dry-run mode** that prints what would change.
4. **No downtime-unsafe steps.** Add columns nullable → backfill → add NOT NULL / constraints → switch code → remove old paths. Each step is its own migration section.
5. Keep all existing behaviour working: counter, online orders, marketplace, Ask CartPilot, workers.

---

# Part A — Tenant isolation

## A1. Words

- **Tenant:** one business (one owner's company). It has one or more **stores**.
- **`tenant_id`:** the unique, permanent, non-guessable id of that business, e.g. `tnt_01JB…`. Every row that belongs to a business carries it.
- **Store scope:** inside a tenant, staff of one store must not see another store's data (already the rule since migration 007). Owners can see all their stores.
- **Platform data:** things shared by everyone on purpose: shopper accounts, the master product catalog, categories, the public marketplace read model.

## A2. Where we are today (checked in the code)

What's already good:
- Row-level security (RLS) with FORCE on tenant tables, a policy on `tenant_id` + `store_id` (migration 007), a non-superuser app role (`cartpilot_app`), and a startup check that the role can't bypass RLS.
- Ask CartPilot runs on a separate read-only role over `copilot.*` views.

The gaps this plan closes:

| # | Gap | Risk |
|---|---|---|
| G1 | **The bypass switch is a session setting.** Policies allow everything when `app.bypass_rls = 'on'`, and the app role itself can set that (`SET LOCAL app.bypass_rls`). Any SQL injection anywhere could flip it and read every tenant. | **High** |
| G2 | **The tenant/store context is also just a session setting** (`app.tenant_id`, `app.store_id`). SQL injected through the app role could set another tenant's id. | **High** |
| G3 | **58 code paths use `bypass_rls=True`** (customer orders, marketplace, auth, addresses, MCP server, webhooks, workers). Each one is a place where isolation depends on hand-written `WHERE` clauses. | High |
| G4 | **Child tables have `tenant_id` but no `store_id`** (`pos_sale_items`, `order_items`, `order_events`, `po_items`, `grn_items`, `count_lines`, `import_rows`). A staff member of store A can read store B's bill lines inside the same tenant. | Medium |
| G5 | **No composite foreign keys.** A row could point to another tenant's store or order (e.g. `order_items.order_id` from tenant B inserted with tenant A's id) if code ever passes a wrong id. | Medium |
| G6 | **Legacy demo tables** (`catalog`, `cart_mandates`, `growth_*`, `audit_log`, `historical_orders`, …) have no tenant column at all and live in the same schema the app role can read. | Medium |
| G7 | **In-process caches** (Today, Ask, search) must include `tenant_id`/`store_id` in every key. Most do, but nothing checks it. | Low–Med |
| G8 | **No automated cross-tenant test suite**, and no guard against a new table shipping without RLS. | Medium |

## A3. Target design (decision)

**Pooled by default, siloed on demand:**
- All tenants share one Postgres database and schema. Isolation is enforced by the database (RLS on `tenant_id` + `store_id`) and by roles. The app never relies on its own `WHERE` clauses for isolation. This is the right default for thousands of small kirana tenants (one schema to migrate, cheap, fast).
- A **tenant registry** decides which database cluster a tenant lives on (`tenants.db_cluster`, default `'main'`). All tenant queries go through one connection router keyed by `tenant_id`. Later, a big chain can be moved to its own database (a "silo") by copying its rows and changing one registry value; no code changes.
- **Platform data** (shopper accounts, master catalog, categories, marketplace read model) stays in the main database. Silo tenants publish their public listings to it through the existing outbox.

Don't build database-per-tenant now. Build the router so it's possible (A8).

## A4. Database roles (replaces the bypass switch)

Create these roles in `015_tenant_isolation.sql`. Passwords never go in migrations; a setup script (`ops/scripts/setup_roles.py`) sets them from env, the way the copilot role works.

| Role | Login | What it can do | Used by |
|---|---|---|---|
| `cp_migrator` | yes | Owns all tables; DDL. Never used by the running app. | Migrations only |
| `cartpilot_app` | yes | DML on tenant tables **only through RLS**. NOBYPASSRLS. No access to `legacy` schema. | API (store app, POS, staff) |
| `cp_customer` | yes | Shopper-side endpoints. RLS policies scoped by `customer_id`. SELECT on the public views. | API customer routes |
| `cp_public` | yes | SELECT only on `public_api.*` views (marketplace listings, public store info, categories). Nothing else. | Marketplace, MCP read tools |
| `cp_system` | yes | Workers and webhooks. Has its **own** policies (`TO cp_system`), not a settable switch. | `workers/run.py`, the Razorpay webhook |
| `cartpilot_copilot` | yes | (exists) read-only `copilot.*` views | Ask CartPilot |

**Every policy is attached to specific roles** (`CREATE POLICY … TO cartpilot_app USING (…)`). `cp_system` gets a separate permissive policy `TO cp_system USING (true)`. That makes bypass a question of **which credentials connected**, which SQL injection through the app connection can't change.

**Delete `app.bypass_rls` from every policy** and from `core/db.py`.

`core/db.py` gets one pool per role:
- `transaction(tenant_ctx=…)`: `cartpilot_app`
- `customer_transaction(customer_id=…)`: `cp_customer`
- `public_transaction()`: `cp_public`
- `system_transaction()`: `cp_system`

The old `transaction(bypass_rls=True)` signature **raises** after migration, so no call site is silently left behind.

## A5. Tamper-proof request context (signed context)

Problem G2: a custom setting like `app.tenant_id` can be changed by any SQL running on the connection. Fix it with a **signed context that only the database can verify**.

1. Migration creates a schema `sec`, owned by `cp_migrator`, and a table `sec.context_keys(version int PK, key bytea, created_at, retired_at)` that **no app role can read**. Insert key v1 from `ops/scripts/setup_roles.py` (32 random bytes, from env `CONTEXT_HMAC_KEY` or generated, stored in the secret manager).
2. The app builds a context string per request:
   ```
   v1|tenant=<tenant_id>|store=<store_id or ->|user=<user_id>|role=<role>|exp=<unix_ts+300>|sig=<hex hmac_sha256(key, everything before |sig=)>
   ```
   It sets it once with `SELECT set_config('app.ctx', %s, true)` (transaction-local).
3. `sec.ctx_tenant()`, `sec.ctx_store()`, `sec.ctx_user()`, `sec.ctx_role()` are `STABLE SECURITY DEFINER` SQL/plpgsql functions owned by `cp_migrator` with `SET search_path = sec, pg_temp`. They:
   - parse `current_setting('app.ctx', true)`;
   - recompute the HMAC with `pgcrypto.hmac()` using the key version in the string;
   - compare in constant time;
   - check `exp` > now;
   - return the field, or **NULL** on any failure (missing, bad signature, expired, unknown key).
   `EXECUTE` is granted to the app roles; the key table is never readable by them.
4. **Policies call them wrapped in a sub-select** so Postgres evaluates them once per query (an InitPlan), not per row:
   ```sql
   USING (
     tenant_id = (SELECT sec.ctx_tenant())
     AND ( (SELECT sec.ctx_store()) IS NULL OR store_id IS NULL OR store_id = (SELECT sec.ctx_store()) )
   )
   WITH CHECK ( same expression )
   ```
   NULL context means **no rows** (fail closed).
5. The HMAC key lives in the app's secret store (env var). An attacker who can run SQL as `cartpilot_app` can't forge a context for another tenant without that key, and can't read it from the database.
6. **Store-scope rule:**
   - `store` is `-` (NULL) only for owner-level requests (owner listing their stores, tenant settings, onboarding).
   - Staff and manager tokens **always** carry a store. The app's `require_store_access` builds the context from the verified membership, never from the URL alone.
7. **Key rotation:** add v2, sign new contexts with v2, keep accepting v1 for 10 minutes, then set `retired_at` on v1. Document this in `docs/ops/key-rotation.md`.
8. **Performance check:** add an `EXPLAIN` note in the hand-over. Policies with InitPlans should add < 0.1 ms per query.

Keep setting `app.tenant_id` / `app.store_id` too, for logging and for the copilot views (they're read-only and also protected by RLS), but **no policy may trust them**.

## A6. Schema hardening

1. **`tenant_id NOT NULL` on every tenant-owned table**, with a check that it matches the format (`CHECK (tenant_id ~ '^tnt_[0-9a-f]{32}$')`). Move to UUIDv7/ULID-based ids for new tenants (`new_id` in `core/ids.py` gets a time-ordered random id; keep the `tnt_` prefix).
2. **Add `store_id` to child tables** (G4):
   - `pos_sale_items`, `pos_return_items` (if missing), `order_items`, `order_events`, `po_items`, `grn_items`, `count_lines`, `import_rows`;
   - backfill from the parent row;
   - set NOT NULL, add `(store_id, …)` indexes;
   - they then get the store-level policy automatically (A5 step 4).
3. **Composite foreign keys (G5):**
   - add `UNIQUE (tenant_id, id)` on parents (`stores`, `orders`, `pos_sales`, `purchase_orders`, `goods_receipts`, `count_sessions`, `suppliers`, `store_products` where applicable);
   - change child FKs to `(tenant_id, parent_id) REFERENCES parent (tenant_id, id)`;
   - for store-level children also `(tenant_id, store_id) REFERENCES stores (tenant_id, id)`.
   A row can then never point across tenants, even if code passes a wrong id.
4. **Defaults + guard trigger:**
   - `tenant_id DEFAULT (SELECT sec.ctx_tenant())` and `store_id` likewise where it applies;
   - a generic `BEFORE INSERT OR UPDATE` trigger `sec.enforce_tenant()` raises `cross-tenant write blocked` if `NEW.tenant_id <> sec.ctx_tenant()` (skipped for `cp_system`);
   - `tenant_id` and `store_id` become **immutable**: the trigger rejects UPDATEs that change them.
5. **Legacy tables (G6):**
   - move every table not used by the store platform into a `legacy` schema (`ALTER TABLE … SET SCHEMA legacy`) and revoke all access for `cartpilot_app`, `cp_customer` and `cp_public`;
   - code under `backend/api/routes_*` that still uses them keeps working only when `ENABLE_LEGACY_API=true`, through a separate legacy connection;
   - list what moved in the migration header.
6. **Platform tables** (`customers`, `otp_codes`, `customer_addresses`, `users`, `products`, `categories`, `listing_search`):
   - `customers`, `customer_addresses`, `otp_codes`: RLS for `cp_customer` on `id/customer_id = (SELECT sec.ctx_customer())`. The customer context is a signed `app.ctx` too, with `cust=` instead of tenant. Auth flows (OTP request/verify, staff login) use **`SECURITY DEFINER` functions** that return only the needed fields (`auth.find_staff_by_email(email)`, `auth.find_or_create_customer(phone)`, …) instead of bypassing RLS.
   - `listing_search`: written only by `cp_system` (the outbox worker). Readable by `cp_public` via the view `public_api.listings`, which exposes **only** public columns (no `tenant_id`, no stock numbers beyond the availability label, no cost).
   - `users`: staff can read only users who share a membership with them (a policy via `memberships`). A user's own row is always readable.
7. **Guard against new holes (G8):** a startup check, also run by `/readyz`, that fails if:
   - any table in `public` with a `tenant_id` column lacks `relrowsecurity` **and** `relforcerowsecurity`, or has no policy for `cartpilot_app`;
   - any policy text contains `bypass_rls`;
   - `cartpilot_app`, `cp_customer` or `cp_public` has `rolbypassrls` or `rolsuper`, or owns any table;
   - `cp_public` can SELECT anything outside `public_api`.
   On failure: log CRITICAL and refuse to serve store routes (503), so a bad migration can't silently open data.

## A7. Replace the 58 `bypass_rls=True` call sites (G3)

Classify every call site and move it to the right role. Make a table in the hand-over note: file:line → new path.

| Today | New |
|---|---|
| `marketplace/routes.py`, `marketplace/search.py`, `marketplace/assistant.py`, MCP read tools | `public_transaction()` over `public_api.*` views |
| `orders/routes_customer.py`, `customers/addresses.py`, customer parts of `mcp_server.py` | `customer_transaction(customer_id)` + customer RLS. Creating an order runs the tenant part (reserve stock, insert order) inside a **tenant context of the order's store**, built server-side from the store slug after checks. |
| `auth/routes.py`, `core/auth.py` lookups | `auth.*` SECURITY DEFINER functions (minimal columns) |
| `api/routes_webhook.py`, `workers/*`, `marketplace/listing_index.py`, `recommendations/lift_engine.py` | `system_transaction()` (cp_system). Workers that act for one store set a tenant context too, so triggers/defaults still apply, and log which tenant they touched. |
| `tenancy/routes.py` (signup, platform admin tenant approval) | signup → `auth.create_tenant_with_owner(...)` SECURITY DEFINER; platform admin → `system_transaction()` behind `is_platform_admin`, every call written to `sec.admin_audit` |
| `main.py` startup checks | `system_transaction()` |

After this, `grep -rn "bypass_rls" backend` must return nothing.

## A8. Tenant router (silo-ready)

- `tenants` gets `db_cluster TEXT NOT NULL DEFAULT 'main'` and `isolation_tier TEXT NOT NULL DEFAULT 'pooled' CHECK IN ('pooled','silo')`.
- `core/db.py`: `get_tenant_pool(tenant_id)` looks up the cluster (cached 60 s) and returns the pool for `DATABASE_URL_<CLUSTER>` (default `main`). All `transaction(tenant_ctx)` calls go through it.
- **Cross-tenant code paths are only allowed in `system_transaction()`**, and they iterate tenants explicitly (workers do this per tenant).
- `ops/scripts/move_tenant.py --tenant tnt_… --to cluster2 --dry-run`:
  1. copy all rows with that `tenant_id` (in FK order) into the target database;
  2. verify row counts and hash-chain heads;
  3. flip `db_cluster`;
  4. keep the old rows read-only for 7 days;
  5. delete them.
  **Write the script and the docs, but don't run it.**
- Silo tenants' public listings: their outbox worker writes to the main `listing_search` through `cp_system` on the main cluster.

## A9. Tests (write; the owner runs them)

`tests/isolation/` with two tenants (A and B), two stores in A (A1 and A2), and roles owner, manager and staff.

1. **SQL level:**
   - For every RLS table, with an A1 staff context, `SELECT count(*)` for B's ids is 0 and for A2's store rows is 0.
   - An INSERT with B's `tenant_id` is rejected.
   - An UPDATE moving a row to another tenant is rejected.
2. **Forged context:**
   - `set_config('app.ctx', <A's string with tenant changed to B>, true)` → 0 rows;
   - expired → 0 rows;
   - unsigned → 0 rows;
   - `set_config('app.tenant_id','B')` → still A's rows only (policies ignore it).
3. **Role checks:**
   - `cp_public` can't read `orders`, `stock_movements`, `customers`;
   - `cartpilot_app` can't read `legacy.*` or `sec.context_keys`;
   - `cp_customer` sees only its own orders.
4. **API level:** for every `/api/stores/{store_id}/…` GET route (generated from the FastAPI route table), call it with a token for tenant A against store B → 404. Staff of A1 against store A2 → 404.
5. **Composite FKs:** inserting an `order_items` row whose order belongs to B, with A's tenant, fails.
6. **The startup guard** fails when a test table with `tenant_id` and no RLS is created.
7. **Caches:** call the Today and Ask endpoints for A then B and assert different payloads (no cache bleed).

## A10. Operations

- **Logging:** every request log line has `tenant_id`, `store_id` and `user_id` (no PII). Errors are tagged the same way.
- **Per-tenant limits:** the rate limiter keys store routes by `tenant_id` too (e.g. 2,000 req/min per tenant), so one tenant can't starve others.
- **Backups:**
  - nightly full backup + point-in-time recovery (managed Postgres);
  - plus `ops/scripts/export_tenant.py --tenant …` that writes one tenant's data to a zip (CSV per table + manifest), for "give me my data" requests and for checking restores.
- **Tenant offboarding:** `tenants.status = 'closing'` → read-only for 30 days → `ops/scripts/purge_tenant.py` (dry-run first) deletes all rows with that `tenant_id` in FK order and writes a purge record to `sec.admin_audit`.
- **Platform admin access:** no standing access to tenant data. A "break-glass" endpoint issues a 30-minute system context for one tenant with a required reason, logged in `sec.admin_audit` (who, tenant, reason, start, end).
- **Secrets:** the DB passwords for each role and `CONTEXT_HMAC_KEY` live only in env/secret manager. Add them to `.env.example` with placeholder values and to docker-compose.

## A11. Build order (Part A)

1. Roles + `sec` schema + key table + context functions (no policy changes yet). App starts signing `app.ctx` alongside the old settings.
2. Child-table `store_id` columns + backfill + indexes.
3. Composite unique keys + composite FKs (validate with `NOT VALID` then `VALIDATE CONSTRAINT`).
4. Guard trigger, defaults, immutability.
5. New policies per role using `sec.ctx_*()`. Remove the `bypass_rls` branches.
6. Move call sites to the role-specific transactions (A7), module by module, then make `bypass_rls=True` raise.
7. Legacy schema move.
8. Startup guard + `/readyz` wiring.
9. Tenant router + move/export/purge scripts (not run).
10. Isolation tests + hand-over note (call-site table, EXPLAIN note, setup steps).

---

# Part B — SKU codes

## B1. Format

```
{CATEGORY}-{PRODUCT_CODE}-{VARIANT}
```

- **CATEGORY:** 3 capital letters from the category code list (B2).
- **PRODUCT_CODE:** a 3-digit number, zero-padded (`001`…`999`; it grows to 4 digits after 999). It identifies **one product family** (same brand and same product, any size) **within this tenant and category**.
- **VARIANT:**
  - `LOOSE` for items sold by weight/volume from bulk (unit g/ml);
  - packed items: the **pack size** as number + unit, no spaces. Use `G`, `KG`, `ML`, `L` or `PC`, written in the shortest whole form:

    | Pack size | Variant |
    |---|---|
    | 500 g | `500G` |
    | 1000 g | `1KG` |
    | 1500 g | `1500G` (not `1.5KG`) |
    | 5000 g | `5KG` |
    | 200 ml | `200ML` |
    | 1000 ml | `1L` |
    | 12 pieces | `12PC` |

  - Multi-packs: `{count}X{size}`, e.g. `6X200ML`.
  - An **optional** flavour/colour tag at the end, max 8 letters/digits, when a family has two items of the same size: `SNK-003-52G-MASALA`.

Validation regex:

```
^[A-Z]{3}-[0-9]{3,4}-(LOOSE|[0-9]+(G|KG|ML|L|PC)|[0-9]+X[0-9]+(G|KG|ML|L|PC))(-[A-Z0-9]{1,8})?$
```

**Note on the format line:** the brief writes `{SKU}-{CATEGORY}-…`, but all the examples are `CATEGORY-CODE-VARIANT` with no extra prefix. **Implement the examples' format.**

Examples (from the owner; these must come out exactly like this):

| Product | SKU |
|---|---|
| Aashirvaad Atta 5 kg | `FLO-001-5KG` |
| Aashirvaad Atta 1 kg | `FLO-001-1KG` |
| Loose wheat flour | `FLO-002-LOOSE` |
| Tata Salt 1 kg | `GRO-001-1KG` |
| Loose sugar | `GRO-002-LOOSE` |
| Sugar packet 1 kg | `GRO-002-1KG` |
| Toor Dal sold loose | `DAL-001-LOOSE` |
| Toor Dal packet 500 g | `DAL-001-500G` |
| Amul Butter 100 g | `DAI-001-100G` |
| Loose basmati rice | `RIC-001-LOOSE` |
| Basmati rice packet 5 kg | `RIC-001-5KG` |

**Family rule** (what shares a PRODUCT_CODE):
- Same brand + same product = same family, whatever the size: Aashirvaad Atta 1 kg and 5 kg are both `FLO-001`.
- A shop's **loose item and its own packets of that same item** share the family: loose sugar and the shop's 1 kg sugar packet are both `GRO-002`; loose toor dal and the 500 g packet are both `DAL-001`.
- A different brand, or branded vs unbranded, is a different family: Aashirvaad Atta `FLO-001` vs loose wheat flour `FLO-002`.

## B2. Category codes

Store them in the platform table `sku_categories(code CHAR(3) PK, name, sort)`. Each row in `categories` gets a `sku_code` column mapping to it.

From the owner's list:

| Code | Category |
|---|---|
| `FLO` | Flour and atta |
| `GRO` | General grocery and staples |
| `DAI` | Dairy |
| `SNK` | Snacks |
| `BIS` | Biscuits |
| `CLN` | Cleaning products |
| `PER` | Personal care |
| `BEV` | Beverages |

Used in the examples but not in the list (add them):

| Code | Category |
|---|---|
| `DAL` | Pulses and dals |
| `RIC` | Rice |

Suggested extra codes, so everything in a kirana has a home (the owner can rename or remove them before seeding):

| Code | Category |
|---|---|
| `OIL` | Edible oils and ghee |
| `SPI` | Spices and masala |
| `DRY` | Dry fruits |
| `INS` | Instant food (noodles, ready mixes) |
| `BAK` | Bread and bakery |
| `FRZ` | Frozen |
| `BAB` | Baby care |
| `HOM` | Home and kitchen |
| `OTH` | Other |

Map the existing `categories` rows to codes in the seed script (name keyword matching + a manual override list printed in dry-run). Anything unmapped goes to `OTH` and appears in the dry-run report.

## B3. Data model (tenant-scoped; RLS like Part A)

- **`product_families`:** `id, tenant_id, category_code, family_no INT, name TEXT, brand TEXT NULL, created_at`.
  - `UNIQUE (tenant_id, category_code, family_no)`
  - `UNIQUE (tenant_id, category_code, lower(coalesce(brand,'')), normalized_name)`, where `normalized_name` is the name with sizes/units/pack words removed, lower-cased and trimmed.
- **`sku_counters`:** `tenant_id, category_code, next_no INT`, PK `(tenant_id, category_code)`. It hands out family numbers with `UPDATE … SET next_no = next_no + 1 RETURNING next_no - 1` (row lock, so concurrent adds can't collide).
- **`tenant_skus`:** `tenant_id, sku TEXT, product_id, family_id, variant TEXT, created_at, retired_at NULL`.
  - `UNIQUE (tenant_id, sku)` (case-insensitive: store upper-case and check the regex)
  - `UNIQUE (tenant_id, product_id) WHERE retired_at IS NULL`: one live SKU per product per tenant.
- **`sku_aliases`:** `tenant_id, alias TEXT, product_id`. Holds old `store_sku` values and renamed SKUs, so scanning or searching an old code still works.
- `store_products.store_sku` becomes a **read-only mirror** of the tenant SKU, kept in sync by a trigger, so old code keeps working. New code reads `tenant_skus`.

SKUs are **per tenant**: the same code means the same item in every store of that business. Two different tenants can both have `FLO-001-5KG` for different items; that's fine because they never see each other.

## B4. How SKUs get made

`backend/catalog/sku.py`:
- **`normalize_family_name(name)`:**
  - remove sizes (`5kg`, `500 g`, `1L`, `12 pcs`), the words "loose", "packet", "pack", "pouch", and brackets;
  - collapse spaces;
  - map spelling variants with the Ask CartPilot synonym table (`backend/copilot/fuzzy.py` `SYNONYMS`; move that table to `backend/core/synonyms.py` and import it from both places), so "toor daal" and "Toor Dal" land in one family.
- **`variant_for(unit, pack_size_g_or_ml, pieces, multipack_count, tag)`:** applies the rules in B1.
- **`assign_sku(conn, tenant_id, product_id)`:**
  1. find the category code;
  2. find or create the family (match on tenant + category + brand + normalized name);
  3. build the variant;
  4. if that SKU exists for another product, add the tag from the product name (e.g. flavour) or return a conflict for the owner to resolve;
  5. insert into `tenant_skus`.
  All of it runs in one transaction.
- **Called from:** add single item (spec 13 §1), CSV import commit, and the backfill.
- **CSV import:** a new optional `sku` column. If given, it must match the regex and be free in the tenant; otherwise one is generated. The import preview shows the SKU that will be used.

## B5. Owner controls

- **Item panel → Details:**
  - shows the SKU with a copy button;
  - **Edit SKU** (owner/manager): checked against the regex and uniqueness. The old code goes to `sku_aliases`, and the change is logged in `store_activity`;
  - **Move to family:** merge two families, e.g. when the system made two codes for the same product.
- **Settings → SKU codes:**
  - the category code list (rename labels; add codes, 3 capital letters);
  - "Regenerate SKUs for items without one".
  Never automatically renumber items that already have SKUs.

## B6. Where SKUs show and work

- **Stock list and item panel:** SKU under the name.
- **Stock ledger** (page + Excel): new column "SKU" after Date/Time.
- **Billing:** search matches SKU and aliases (exact match first). The SKU also prints on the receipt line in small text (Settings toggle, default off).
- **Buying:** the shopping-list WhatsApp message includes SKUs only if the owner turns it on (suppliers use their own codes).
- **Ask CartPilot:** add `item_sku` to `copilot.items`, `copilot.counter_bill_lines`, `copilot.online_order_lines`, `copilot.stock_changes` and `copilot.goods_received`, and add metadata + a prompt rule ("SKU codes look like FLO-001-5KG; match with `=` after upper-casing, or `LIKE 'FLO-001-%'` for a whole family").
- **Exports and data downloads:** SKU column everywhere items appear.

## B7. Backfill

`ops/scripts/backfill_skus.py --tenant <id|all> [--dry-run]`:
1. For each tenant, take items in a stable order: category code → brand → normalized name → pack size (loose first, then smallest to largest).
2. Assign families and SKUs with the rules above.
3. Keep every existing `store_sku` as an alias.
4. **Dry run** prints a table per tenant: product name → proposed SKU, plus the conflicts (same family + same size) and the unmapped categories. The owner reviews it before the real run.
5. Re-runnable: it skips products that already have a live SKU.

## B8. Build order (Part B)

1. `016_sku_codes.sql`: tables, RLS (Part A style), constraints, `categories.sku_code`, `store_products.store_sku` sync trigger.
2. Seed `sku_categories` + category mapping script (dry-run).
3. `catalog/sku.py` + shared synonyms module.
4. Hook into add-item and CSV import.
5. Backfill script (dry-run first).
6. UI: item panel SKU + edit/move family, Settings → SKU codes, Stock list, Ledger + Excel, POS search and aliases.
7. Ask CartPilot views/metadata/prompt.
8. Unit tests for `variant_for` and `normalize_family_name`, including **every example in B1, which must produce exactly the SKUs shown**, plus concurrency (two parallel adds in one category get different numbers).

---

## Acceptance checklist

**Part A**
- [ ] `grep -rn "bypass_rls" backend ops/migrations/015*` finds nothing in policies or code paths.
- [ ] Each app path connects as its own role. `cartpilot_app`, `cp_customer` and `cp_public` have NOBYPASSRLS, aren't superusers and own no tables.
- [ ] Policies trust only `sec.ctx_*()`. A forged, unsigned or expired `app.ctx` returns 0 rows, and setting `app.tenant_id` directly changes nothing.
- [ ] Child tables carry `store_id`. Staff of store A1 can't read A2's bill lines.
- [ ] Composite FKs stop cross-tenant references. `tenant_id`/`store_id` can't be updated.
- [ ] Legacy tables are in `legacy` and unreadable by app roles.
- [ ] The startup guard blocks serving if any tenant table lacks RLS/FORCE/policy.
- [ ] Tenant router in place; move/export/purge scripts written (dry-run), not run.
- [ ] Isolation test suite written for SQL, forged context, roles, every store route, FKs, guard, and caches.

**Part B**
- [ ] All 11 examples produce exactly the listed SKUs.
- [ ] SKUs are unique per tenant, the same across that tenant's stores, and validated by the regex.
- [ ] Old codes still scan and search (aliases).
- [ ] The SKU appears in Stock, the item panel, the ledger + Excel, POS search and Ask CartPilot.
- [ ] The backfill dry-run report is reviewed before the real run.

**Process**
- [ ] No commits/pushes. No test suites run without the owner's OK. `tsc --noEmit` passes. Python files parse.
