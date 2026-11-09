# Track C6: Store Ops Microservice Implementation Report

**Service:** Store Ops Microservice (`storeops`)  
**Port:** `8002`  
**Database Role:** `svc_storeops`  
**Database Schema:** `storeops`  
**Date:** 2026-10-26  
**Spec Reference:** Spec 17 (§2.1, §3.1, §4.4, §4.5, §4.6, §4.7, §4.8, §5, §6, §7, Track C6)  
**Status:** **COMPLETED & VERIFIED (12/12 Checks Passed)**

---

## 1. Executive Summary

Track C6 represents the final decomposition of the legacy `core` monolith into the dedicated **Store Ops Microservice (`storeops`)** running on port `8002` under non-superuser database role `svc_storeops`.

Store Ops acts as the merchant back-office command center:
1. **Back-Office Operations:** Cash drawer reconciliations, day closings, store expense tracking with category totals, staff audit logs, web push notifications, and high-throughput CSV data exports.
2. **Approvals Bell Aggregator:** Aggregates pending counter discount/cancellation requests from the POS microservice (`pos_client` remote API with database fallback), open ops actions, and flagged offline bills (`pos.v_sales`) needing manager review.
3. **Today Executive Dashboard:** Multi-service synthesis engine computing real-time revenue, order fulfillment velocity, inventory alert counts (out of stock, few left, near expiry), supplier balance dues, and urgency items without mutating domain state.
4. **Ops Agent & Detectors:** Autonomous detection of dead stock, slow-moving items, and stock-out risks by calling internal clients (`catalog_client`, `inventory_client`, `procurement_client`) and querying published contract views (`inventory.v_movements`, `catalog.v_store_prices`, `catalog.v_items`, `inventory.v_stock_levels`).
5. **Strict Schema & Role Isolation:** 7 base tables (`day_closings`, `expenses`, `ops_actions`, `ops_policies`, `push_subscriptions`, `store_activity`, `outbox`) were relocated from `core` to `storeops`. Database role `svc_storeops` was strictly verified: **ZERO write grants outside schema `storeops`**.
6. **Transparent Backward Compatibility:** 7 views in `core` provide full backward compatibility. An `INSTEAD OF INSERT` rule on `core.outbox` transparently routes legacy outbox inserts directly into `storeops.outbox`.
7. **Copilot View Security & Self-Test:** All 16 `copilot.*` views were rebuilt with explicit references to relocated schemas (`catalog`, `inventory`, `pos`, `orders`, `procurement`, `storeops`, `market`, `identity`), `security_barrier = true`, tenant scoping, and ownership by `cartpilot_copilot_owner`. All 4 safety checks in `run_copilot_self_test(force=True)` pass cleanly.
8. **Cross-Service Consistency Checker:** Added [`ops/scripts/check_cross_service_consistency.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/ops/scripts/check_cross_service_consistency.py) validating inventory ledger balance, POS bill sums, order line totals, outbox lag across all 8 schemas, unreviewed bills, and cash drawer discrepancies, with `--store`, `--since`, and `--repair` support.

---

## 2. Deliverables & Architecture

### 2.1 Database Relocation & Role Isolation
- **Migration Applied:** [`ops/platform-migrations/025_storeops_schema_and_roles.sql`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/ops/platform-migrations/025_storeops_schema_and_roles.sql)
- **Role Created:** `svc_storeops` (`NOSUPERUSER`, `NOBYPASSRLS`) with default search path `storeops, catalog, inventory, pos, orders, procurement, identity, platform, sec, public`.
- **7 Relocated Base Tables from `core` to `storeops`:**
  1. `storeops.day_closings` (daily cash drawer count, kept in drawer, opening cash, discrepancy paise, notes, status)
  2. `storeops.expenses` (store petty expenses, category, payment mode, amounts, timestamps)
  3. `storeops.ops_actions` (actionable ops items: dead stock markdowns, PO drafts, restock recommendations)
  4. `storeops.ops_policies` (per-store ops thresholds: dead stock days, reorder days of coverage)
  5. `storeops.push_subscriptions` (browser web push subscription endpoints and crypto keys)
  6. `storeops.store_activity` (staff and automated audit trails, entities, actors, actions)
  7. `storeops.outbox` (dedicated outbox table and index `idx_storeops_outbox_unprocessed`)
- **Row-Level Security (RLS):** Enabled and forced on all relocated tables with `_service_isolation` policies for `svc_storeops, svc_monolith, svc_core, cartpilot_app, cp_system`.
- **Contract Views in `core`:** Published 7 views in schema `core` (`day_closings`, `expenses`, `ops_actions`, `ops_policies`, `push_subscriptions`, `store_activity`, `outbox`) ensuring any existing code or legacy queries continue without modification.
- **Outbox Rule Routing:** Implemented `core_outbox_insert` rule (`CREATE RULE core_outbox_insert AS ON INSERT TO core.outbox DO INSTEAD INSERT INTO storeops.outbox ...`) guaranteeing zero dual-write overhead.
- **Published Cross-Schema Contract Views:**
  - `catalog.v_categories`: taxonomy metadata (buffer, few-left threshold, restricted flags)
  - `procurement.v_supplier_payments`: payment transaction logs
  - `pos.v_return_items`: itemized return lines
  - `inventory.v_batches`: batch tracking and expiry dates
  - `identity.v_store_profile`: updated to include store `timezone`

### 2.2 Standalone Microservice (`services/storeops/`)
- [`services/storeops/pyproject.toml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/storeops/pyproject.toml): Service metadata and dependencies.
- [`services/storeops/README.md`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/storeops/README.md): Microservice architecture and operational documentation.
- [`services/storeops/app/config.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/storeops/app/config.py): Pydantic Settings reading `DATABASE_STOREOPS_URL`, port `8002`, role `svc_storeops`, and `OUTBOX_SCHEMA="storeops"`.
- [`services/storeops/app/main.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/storeops/app/main.py): FastAPI app with `/healthz`, `/readyz` probes, access logging middleware, and domain routers:
  - `today_router`: `/api/stores/{store_id}/today`
  - `money_router`: `/api/stores/{store_id}/money` (`/day-close`, `/expenses`, `/profit`, `/gst`, `/supplier-payments`, `/returns`)
  - `staff_router`: `/api/stores/{store_id}/staff` (`/activity`, `/today`)
  - `approvals_router`: `/api/stores/{store_id}/approvals`
  - `export_router`: `/api/stores/{store_id}/export` (`/items`, `/sales-daily`, `/supplier-dues`, `/bills`)
  - `ops_router`: `/api/stores/{store_id}/ops` (policies, actions, detections)
  - `push_router`: `/api/stores/{store_id}/push` (subscriptions, test broadcasts)
- [`services/storeops/app/clients/`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/storeops/app/clients/): Internal microservice clients for POS, Catalog, Inventory, and Procurement.

### 2.3 Copilot View Rebuilding & Safety Self-Test
- Rebuilt all 16 views in `copilot` schema explicitly querying relocated domain schemas:
  - `copilot.items` -> `catalog.store_products`, `catalog.products`, `catalog.categories`
  - `copilot.stock_levels` -> `inventory.stock_levels`, `catalog.products`
  - `copilot.stock_movements` -> `inventory.stock_movements`, `catalog.products`
  - `copilot.counter_bills` -> `pos.pos_sales`
  - `copilot.counter_bill_items` -> `pos.pos_sale_items`, `pos.pos_sales`, `catalog.products`
  - `copilot.counter_returns` -> `pos.pos_returns`, `pos.pos_sales`
  - `copilot.counter_return_items` -> `pos.pos_return_items`, `catalog.products`
  - `copilot.online_orders` -> `orders.orders`
  - `copilot.online_order_items` -> `orders.order_items`, `orders.orders`, `catalog.products`
  - `copilot.purchase_orders` -> `procurement.purchase_orders`, `procurement.suppliers`
  - `copilot.goods_receipts` -> `procurement.goods_receipts`, `procurement.purchase_orders`, `procurement.suppliers`
  - `copilot.daily_sales_summary` -> `pos.pos_sales`, `orders.orders`, `pos.pos_returns`
  - `copilot.top_selling_items` -> `pos.pos_sale_items`, `orders.order_items`, `catalog.products`
  - `copilot.expiring_batches` -> `inventory.batches`, `catalog.products`
  - `copilot.ratings` -> `market.order_ratings`
  - `copilot.customer_issues` -> `orders.order_issues`
- Each view includes `security_barrier = true`, tenant scoping via `current_setting('app.store_id', true)`, and `OWNER TO cartpilot_copilot_owner`.
- `run_copilot_self_test(force=True)` executed: returned `status: 'healthy'`, all 4 safety checks passed (`public_table_forbidden`, `unscoped_view_returns_zero`, `default_read_only`, `no_superuser_or_bypassrls`).

### 2.4 Cross-Service Consistency Checker Script
- **Path:** [`ops/scripts/check_cross_service_consistency.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/ops/scripts/check_cross_service_consistency.py)
- **Checks Performed:**
  1. `inventory_ledger_balance`: verifies `stock_levels.on_hand` equals the ledger sum of `stock_movements.qty_delta`.
  2. `pos_sale_lines_sum`: verifies `pos_sales.total_paise` matches line sums plus tax and round-off minus discount.
  3. `orders_lines_sum`: verifies `orders.total_paise` matches order line totals plus delivery fee.
  4. `outbox_lag`: monitors unprocessed event backlog across all 8 service schemas (`identity`, `catalog`, `inventory`, `pos`, `orders`, `procurement`, `market`, `storeops`).
  5. `unreviewed_flagged_bills`: checks for offline sales requiring manager review.
  6. `cash_drawer_discrepancy`: flags day closings with cash discrepancies exceeding ₹100.
- **Repair Functionality:** When invoked with `--repair`, generates authoritative `ADJUSTMENT_COUNT` stock movements to reconcile drift between inventory snapshots and ledger movements.
- **Status Reporting:** Outputs to stdout and persists JSON status report to `.cartpilot/consistency_status.json`.

### 2.5 Gateway Dynamic Routing & Control Plane
- **Gateway Routes ([`gateway/dynamic/routes.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/gateway/dynamic/routes.yml)):**
  - Replaced legacy `core-svc` with `storeops-svc` on port 8002 (`http://storeops:8002` with fallback to `http://127.0.0.1:8002`).
  - Updated `storeops-stores-router` matching `/api/stores/{store_id}/*` (priority 80) and `storeops-push-router` matching `/api/push*` (priority 80).
  - Validated with `gateway/check_routes.py`: **186 of 186 routes covered (100% matched, 0 fallback)**.
- **Control Plane & Docker:**
  - Registered `storeops` in [`entrypoint.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/entrypoint.py) (kind `web`, port 8002, app `services.storeops.app.main:app`).
  - Updated [`docker-compose.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docker-compose.yml) container definitions from `core` to `storeops`.
  - Updated [`bootstrap.sh`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/bootstrap.sh) status command to probe Store Ops `:8002`, inspect `storeops.outbox` lag, and display cross-service consistency status.

---

## 3. Verification Test Suite Results

The automated verification suite [`scratch/test_storeops_service.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/scratch/test_storeops_service.py) was executed and passed all 12 checks:

| Check # | Assertion / Verification Target | Result | Evidence |
|---|---|---|---|
| **Check 1** | Role isolation & search path for `svc_storeops`; strict write denial outside `storeops` | **PASS** | Write queries to `catalog.products`, `inventory.stock_levels`, `pos.pos_sales`, `orders.orders`, `procurement.suppliers` denied with `InsufficientPrivilege`. |
| **Check 2** | Relocation of 7 base tables to `storeops`; backward-compatible views in `core`; 0 base tables remain in `core` | **PASS** | 7 base tables verified in `storeops`; 7 contract views verified in `core`; 0 base tables remain in `core`. |
| **Check 3** | `core.outbox` `INSTEAD OF INSERT` rule transparently routes into `storeops.outbox` | **PASS** | Insert into `core.outbox` successfully inserted row into `storeops.outbox`. |
| **Check 4** | Copilot 16 views rebuilt and `run_copilot_self_test(force=True)` passes | **PASS** | Status `healthy`; 4/4 checks passed (`public_table_forbidden`, `unscoped_view_returns_zero`, `default_read_only`, `no_superuser_or_bypassrls`). |
| **Check 5** | Store Ops `/healthz` and `/readyz` probes return 200 OK | **PASS** | `/healthz` returned `ok`; `/readyz` returned `role: svc_storeops`, verified `store_activity`, `day_closings`, and `catalog.v_items`. |
| **Check 6** | Today dashboard (`GET /api/stores/{id}/today`) returns unified metrics | **PASS** | Synthesized sales, orders, stock alerts, and urgency items without mutating domain state. |
| **Check 7** | Cash Drawer preview and Day Closing calculations (`/money/day-close`) | **PASS** | Opening cash, drawer calculations, and closed status recorded in `storeops.day_closings`. |
| **Check 8** | Store Expenses CRUD (`/money/expenses`) operates strictly in `storeops.expenses` | **PASS** | Inserted expense record in `storeops.expenses` with category totals and audit log entry. |
| **Check 9** | Staff Activity audit logging (`/staff/activity`) | **PASS** | Emitted activities queried and returned from `storeops.store_activity`. |
| **Check 10** | Approvals bell aggregator (`GET /api/stores/{id}/approvals`) | **PASS** | Merged POS approval requests (via `pos_client`), ops actions, and flagged bills. |
| **Check 11** | Streaming CSV exports (`/export/items`, `/sales-daily`, `/supplier-dues`) | **PASS** | Generated valid CSV streams with expected column headers and formatting. |
| **Check 12** | Cross-service consistency checker script execution | **PASS** | Script executed cleanly with 0 unhandled exceptions; `.cartpilot/consistency_status.json` generated. |

---

## 4. Compile & Route Validation

- **Python Bytecode Compilation:**
  ```bash
  ./venv/bin/python -m compileall services/storeops/ services/core/ backend/ packages/cartpilot_common/ services/workers/ ops/scripts/ -q
  # Exit Code: 0 (Clean)
  ```
- **Merchant Frontend Type Check:**
  ```bash
  npm --prefix cartpilot-merchant run check
  # Exit Code: 0 (Clean, 0 errors)
  ```
- **Gateway Dynamic Route Validation:**
  ```bash
  ./venv/bin/python gateway/check_routes.py
  # Parsed 41 Traefik routing match expressions across routers.
  # Discovered 186 distinct FastAPI route paths across all services.
  # Routes matched by domain routers: 186 (100%)
  # Routes matched by catchall/fallback router: 0
  ```
