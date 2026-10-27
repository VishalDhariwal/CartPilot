# Track C5: Point of Sale (POS) Microservice Implementation Report

**Service:** Point of Sale Microservice (`pos`)  
**Port:** `8007`  
**Database Role:** `svc_pos`  
**Database Schema:** `pos`  
**Date:** 2026-10-26  
**Spec Reference:** Spec 17 (§2.1, §3.1, §4.3, §4.5, §4.6, §5, §6, Track C5)  
**Status:** **COMPLETED & VERIFIED**

---

## 1. Executive Summary

Track C5 successfully decoupled the complete Point of Sale (POS) counter billing domain out of `core` into an independent, sovereign POS microservice running on port `8007` under dedicated non-superuser PostgreSQL credentials (`svc_pos`).

The POS microservice owns real-time counter billing, authoritative bill quotation, cashier sales with exact price and round-off validation, client transaction idempotency, offline checkout synchronization with historical pricing validation, staff discount approval lifecycle, bill returns and voids with optional restock, and held bill state management.

Key architectural highlights per Spec 17 (§4.3, §4.5, §4.6):
1. **Decoupled Stock Writes:** POS transactions do NOT make direct mutations to stock tables. Instead, POS transactions emit `pos.sale_recorded` and `pos.return_recorded` events into `pos.outbox`. The background Inventory consumer (`services/workers/inventory_consumer.py`) authoritatively records `SALE_POS`, `RETURN`, and optional `DAMAGE` stock movements with `allow_negative=True` and `occurred_at=sold_at`.
2. **Authoritative Real-Time & Historical Pricing:** Live bills read prices and pack sizes from `catalog.v_store_prices`. Offline bills preserve the price used at the counter but verify each line against `catalog.v_price_history` at `sold_at`, automatically flagging discrepancies for store manager review (`needs_review=true`).
3. **Exact Price Match & Idempotency:** The sale creation endpoint rejects any tampered or stale total with a `409 Conflict` (`PRICE_CHANGED`). Retries with the same `client_txn_id` return the existing sale idempotently without duplicating financial records.
4. **Counter Approvals Integration:** Staff discount and bill cancellation approval requests are routed directly to POS (`/api/stores/{store_id}/approvals/requests*`). Approved requests are validated and atomically transitioned to `'used'` during sale completion.
5. **Strict Schema Isolation:** 5 tables (`pos_sales`, `pos_sale_items`, `pos_returns`, `pos_return_items`, `approval_requests`) were relocated from `core` to `pos`, along with a dedicated `pos.outbox`. `svc_pos` operates with strict `NOSUPERUSER` and `NOBYPASSRLS` privileges.

---

## 2. Deliverables & Architecture

### 2.1 Database Relocation & Role Isolation
- **Migration Applied:** [`ops/platform-migrations/024_pos_schema_and_roles.sql`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/ops/platform-migrations/024_pos_schema_and_roles.sql)
- **Role Created:** `svc_pos` (`NOSUPERUSER`, `NOBYPASSRLS`) with default search path `pos, catalog, inventory, core, identity, platform, sec, public`.
- **5 Tables Relocated from `core` to `pos`:**
  1. `pos.pos_sales` (counter sales, payment mode, totals, price source, review status)
  2. `pos.pos_sale_items` (bill line items, quantities, prices, taxes, discounts, returned quantities)
  3. `pos.pos_returns` (bill returns and voids, refund amounts, restock flags, reasons)
  4. `pos.pos_return_items` (returned item lines, quantities, and proportional refund paise)
  5. `pos.approval_requests` (counter approval requests, status, expiration, decision notes)
  6. `pos.outbox` (dedicated outbox table and index `idx_pos_outbox_unprocessed` for POS domain events)
- **Row-Level Security (RLS):** Enabled and forced on all relocated tables with `_service_isolation` policies granted to `svc_pos, svc_monolith, svc_core, cartpilot_app, cp_system`.
- **Default Privileges:** Configured in `ops/platform-migrations/024_pos_schema_and_roles.sql` granting `ALL` on tables and sequences in `pos` to `svc_pos` and `cp_system`.
- **Connection Routing:** [`packages/cartpilot_common/cartpilot_common/db.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/packages/cartpilot_common/cartpilot_common/db.py) and [`backend/core/db.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/db.py) route `CP_SERVICE=pos` to `DATABASE_POS_URL` with role `svc_pos`.

### 2.2 Published Contract Views
- **`pos.v_sales`**: Contract view providing sale summaries, client transaction IDs, totals, payment details, cashier IDs, and review flags.
- **`pos.v_sale_lines`**: Contract view providing line item details, quantities, prices, taxes, entered mode, and return counts.
- **`pos.v_returns`**: Contract view providing return records, refund amounts, modes, and restock flags.
- **Backward-Compatible Views:** Published `core.v_sales`, `core.v_sale_lines`, and `core.v_returns` in schema `core`.
- **Cross-Schema Grants:** Granted `svc_pos` `SELECT` privileges on `identity.v_store_profile`, `identity.v_public_stores`, `identity.v_staff_names`, `catalog.v_items`, `catalog.v_store_prices`, `catalog.v_price_history`, `inventory.v_stock_levels`, and `inventory.v_movements`.

### 2.3 Standalone Microservice (`services/pos/`)
- [`services/pos/pyproject.toml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/pos/pyproject.toml): Service metadata and dependencies.
- [`services/pos/README.md`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/pos/README.md): Microservice documentation.
- [`services/pos/app/config.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/pos/app/config.py): Pydantic Settings reading `DATABASE_POS_URL`, port `8007`, role `svc_pos`, and `OUTBOX_SCHEMA="pos"`.
- [`services/pos/app/main.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/pos/app/main.py): FastAPI app with `/healthz`, `/readyz` probes, context and access-logging middleware, and domain sub-routers.
- [`services/pos/app/service.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/pos/app/service.py): Core bill pricing engine (`price_bill`), historical price resolver (`price_at`), rounding rules, tax breakdowns, and full sale retrieval (`sale_with_items`).
- [`services/pos/app/routes_pos.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/pos/app/routes_pos.py):
  - Product lookup (`/lookup`, `/top-items`, `/config`)
  - Bill quote (`/quote`) with exact subtotal and GST breakdown
  - Counter sale creation (`/sales`) with `client_txn_id` idempotency and exact total match
  - Bill retrieval (`/sales/{id}`) and manager review (`/sales/{id}/review`)
  - Returns and voids (`/sales/{id}/returns`) with restock support
  - Held bills lifecycle (`/held-bills`)
  - Offline sync batching (`/sync`)
- [`services/pos/app/routes_approvals.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/pos/app/routes_approvals.py): Counter approval requests (`/api/stores/{store_id}/approvals/requests*`) for staff discount and cancellation approval polling.
- [`services/pos/app/internal_api.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/pos/app/internal_api.py): Internal service-to-service endpoints (`/internal/approvals/pending`, `/internal/approvals/{id}/decide`) for Store Ops aggregator integration.

### 2.4 Event-Driven Decoupling & Worker Ingestion
- **Event Producer (via `pos.outbox`):**
  - `pos.sale_recorded`: Emitted upon counter sale creation containing `{sale_id, store_id, sold_at, offline, cashier_user_id, lines: [{line_no, product_id, qty, cost_paise, cost_unit_qty}]}`.
  - `pos.return_recorded`: Emitted upon bill return/void containing `{return_id, store_id, sale_id, restock, lines: [{product_id, qty, cost_paise, cost_unit_qty}]}`.
- **Worker Dispatcher Integration:**
  - Added `database_pos_url` to [`services/workers/config.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/workers/config.py).
  - Outbox dispatcher in [`services/workers/dispatcher.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/workers/dispatcher.py) monitors lag and dispatches events across `pos.outbox`.
  - Background worker consumer in [`services/workers/inventory_consumer.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/workers/inventory_consumer.py) ingests `pos.sale_recorded` (records `SALE_POS` movement) and `pos.return_recorded` (records `RETURN` and optional `DAMAGE` movements).

### 2.5 Core Shims & Gateway Routing
- **Core Microservice Clean Up:**
  - Unmounted `platform_pos_router` in [`services/core/app/main.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/core/app/main.py).
  - Qualified `pos.approval_requests` and `pos.pos_sales` in [`services/core/app/storeapp/approvals.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/core/app/storeapp/approvals.py).
- **Gateway Dynamic Routing:**
  - Added `pos-svc` (`http://pos:8007`) in [`gateway/dynamic/routes.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/gateway/dynamic/routes.yml).
  - Added Traefik dynamic router `pos-router` (priority 85) matching:
    - `/api/stores/{store_id}/pos*`
    - `/api/stores/{store_id}/approvals/requests*`
  - Validated with `gateway/check_routes.py`: **100% (186/186) FastAPI routes covered by domain routers, 0 unrouted routes**.
- **Control Plane & Docker:**
  - Registered `pos` (port 8007, kind `web`) in [`entrypoint.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/entrypoint.py).
  - Added `pos` service container to [`docker-compose.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docker-compose.yml) with health check `http://localhost:8007/readyz`.
  - Configured `core` dependency on `pos` in `docker-compose.yml`.
  - Added port 8007, readiness probe, and `pos.outbox` lag monitoring to [`bootstrap.sh`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/bootstrap.sh).

---

## 3. Verification Suite Results

The comprehensive end-to-end verification suite in [`scratch/test_pos_service.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/scratch/test_pos_service.py) was executed and passed with 0 errors across all 12 checks:

```
===========================================================================
🚀 Running Track C5: POS Microservice Verification Suite
===========================================================================

[Check 1/12] Verifying svc_pos role, search_path, and schema access...
  • Connected as svc_pos with search_path: pos, catalog, inventory, core, identity, platform, sec, public
  • Verified SELECT access on pos.* views, catalog.* views, and identity.v_store_profile
  • Verified security boundary: svc_pos is blocked from sec.auth_users

[Check 2/12] Verifying relocation of 5 POS tables and pos.outbox...
  • All 6 tables present in pos schema: ['approval_requests', 'outbox', 'pos_return_items', 'pos_returns', 'pos_sale_items', 'pos_sales']
  • Verified no base tables remain in core schema

[Check 3/12] Verifying contract views and backward-compatibility views...
  • Contract views pos.v_sales, pos.v_sale_lines, pos.v_returns active
  • Backward-compatible views in core active

[Setup] Seeding test store (sto_c5_b0c6704c), product (prd_c5_b0c6704c), and initial stock...
  • Fixtures seeded: Store, Product @ ₹120/kg, Initial Stock = 50,000 g

[Check 4/12] Testing live bill quote endpoint (POST /api/stores/{store_id}/pos/quote)...
  • Authoritative Quote: Items total = ₹240.00, Discount = ₹10.00, Final Total = ₹230.00

[Check 5/12] Testing sale creation & exact price match validation...
  • Verified exact match check: tampered expected_total_paise rejected with 409 Conflict
  • Created Sale pos_01a174bb7771757896ae5ac5c4e03f35: client_txn_id=pos_txn_b0c6704c, Total=₹230.00, Status=completed

[Check 6/12] Testing client_txn_id idempotency on sale creation...
  • Idempotency verified: re-submitting same client_txn_id returned existing sale pos_01a174bb7771757896ae5ac5c4e03f35

[Check 7/12] Verifying decoupled stock writes & pos.sale_recorded in pos.outbox...
  • Verified decoupling: POS transaction made NO direct writes to inventory.stock_movements
  • Emitted event into pos.outbox: id=14, type=pos.sale_recorded

[Check 8/12] Testing Inventory worker ingestion of pos.sale_recorded event...
  • Inventory consumer recorded SALE_POS movement: qty_delta=-2000, new on_hand=48000 g

[Check 9/12] Testing offline bill sync and historical price verification...
  • Case A: Offline bill with matching historical price synced cleanly (needs_review=false)
  • Case B: Price mismatch flagged for review: sale=pos_01a174bb779c72c39d6bad34b9262dcd, reason='Heritage Basmati Rice: offline bill used ₹99.00 but the price list at that time was ₹120.00'
  • Manager reviewed flagged bill: needs_review cleared to false

[Check 10/12] Testing counter approvals workflow (/api/stores/{store_id}/approvals/requests)...
  • Staff requested approval: id=appr_01a174bb77a775b3a222a5139e27a54c, kind=discount_over_limit, amount=₹50.00
  • Manager decided: Approved by Owner Alice
  • Approval consumed in sale and marked 'used' with timestamp

[Check 11/12] Testing bill returns, restock, and pos.return_recorded emission...
  • Recorded return: id=ret_01a174bb77bc72b7a88966a5fa84c0ad, sale_status=partially_returned, refund_paise=11500
  • Emitted pos.return_recorded into pos.outbox: id=18
  • Inventory consumer recorded RETURN movement: qty_delta=+1000, restocked balance=49000 g

[Check 12/12] Testing held bills lifecycle, health/ready probes & outbox lag...
  • Created held bill: id=held_b0c6704c
  • Held bills CRUD lifecycle validated (Create -> List -> Clear)
  • /healthz returned 200: {'status': 'ok', 'service': 'pos', 'port': 8007}
  • /readyz returned 200 (role=svc_pos, sales_view_count=17)
  • Outbox lag tracking: 18 pending events in pos.outbox

===========================================================================
✅ ALL 12 TRACK C5 POS MICROSERVICE CHECKS PASSED PERFECTLY!
===========================================================================
```

---

## 4. Invariant Compliance Checklist

- [x] **Invariant I1 (Monolith Never Overrides Domain Authority):** Counter billing, sales, returns, and approvals are owned solely by `services/pos/` on port `8007`. Core routes unmounted.
- [x] **Invariant I2 (Role Isolation):** `svc_pos` has `NOSUPERUSER` and `NOBYPASSRLS`. Cannot access unauthorized tables (e.g. `sec.auth_users`).
- [x] **Invariant I3 (Decoupled Stock Writes):** POS does NOT write directly to stock tables. Stock mutations are event-driven via `pos.outbox` (`pos.sale_recorded` and `pos.return_recorded`) ingested by `worker-inventory-consumer`.
- [x] **Invariant I4 (No Financial/Price Formula Alterations):** Half-up rounding, GST breakdown formulas, pack size calculations, and round-to-rupee rules strictly preserved.
- [x] **Invariant I5 (Zero CORS Middleware on Microservices):** CORS handled exclusively at the Traefik Gateway.
- [x] **Invariant I6 (No Store Existence Leaks):** Missing store or unauthorized access returns `404 Not Found`.
- [x] **Invariant I7 (Single Docker Image):** Microservice runs identically from `cartpilot:<git-sha>` with `CP_SERVICE=pos`.
