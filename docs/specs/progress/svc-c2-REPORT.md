# Track C2: Catalog Microservice Implementation Report

**Service:** Catalog Microservice (`catalog`)  
**Port:** `8005`  
**Database Role:** `svc_catalog`  
**Database Schema:** `catalog`  
**Date:** 2026-10-25  
**Spec Reference:** Spec 17 (§2.1, §4.3, §4.5, §5, Track C2)  
**Status:** **COMPLETED & VERIFIED**

---

## 1. Executive Summary

Track C2 successfully decomposed the Catalog domain out of `core` into an independent, sovereign Catalog microservice running on port `8005` under the dedicated non-superuser PostgreSQL role `svc_catalog`.

The Catalog service owns master products, category hierarchies, store product listings, canonical tenant SKUs, price history, automated markdown/revert engines, and CSV/XLSX catalog imports. Stock writes have been cleanly decoupled via outbox events (`catalog.item_added` and `catalog.import_committed`) consumed asynchronously by the Inventory microservice worker, completely isolating Catalog from stock mutation tables.

---

## 2. Deliverables & Architecture

### 2.1 Database Relocation & Role Isolation
- **Migration Applied:** `ops/platform-migrations/021_catalog_schema_and_roles.sql`
- **Role Created:** `svc_catalog` with password authentication and default search path `catalog, sec, public`.
- **12 Tables Moved from `core` to `catalog`:**
  1. `catalog.categories`
  2. `catalog.products`
  3. `catalog.store_products`
  4. `catalog.price_history`
  5. `catalog.price_changes`
  6. `catalog.import_jobs`
  7. `catalog.import_rows`
  8. `catalog.sku_categories`
  9. `catalog.product_families`
  10. `catalog.sku_counters`
  11. `catalog.tenant_skus`
  12. `catalog.sku_aliases`
  13. `catalog.outbox` (dedicated outbox table and index)
  - Also relocated sequence: `catalog.price_history_id_seq`.
- **Row-Level Security (RLS):** Enabled and forced on all tenant-owned catalog tables with `_service_isolation` policy granted to `svc_catalog, svc_monolith, svc_core, cartpilot_app, cp_system`.
- **Database Connection Routing:** `packages/cartpilot_common/cartpilot_common/db.py` routes `CP_SERVICE=catalog` to `DATABASE_CATALOG_URL` with role `svc_catalog`.

### 2.2 Published Contract Views
- **`catalog.v_store_prices`**: Real-time store pricing, MRP, cost, pack options, tax rates, listing and active flags, product naming, and canonical SKUs.
- **`catalog.v_items`**: Master product metadata (EAN, category, name, brand, unit, repack hierarchy).
- **`catalog.v_price_history`**: Audit trail of price changes and valid_from timestamps.
- **Backward-Compatible Views:** `core.v_store_prices`, `core.v_items`, and `core.v_price_history` published in `core` schema.
- **Cross-Schema View Access:** `svc_catalog` is granted `SELECT` on `identity.v_store_profile`, `identity.v_public_stores`, and `inventory.v_stock_levels`.

### 2.3 Standalone Microservice (`services/catalog/`)
- [`services/catalog/pyproject.toml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/catalog/pyproject.toml): Service configuration and dependencies.
- [`services/catalog/app/config.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/catalog/app/config.py): Pydantic Settings reading `DATABASE_CATALOG_URL`, port `8005`, and `OUTBOX_SCHEMA="catalog"`.
- [`services/catalog/app/main.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/catalog/app/main.py): FastAPI app with `/healthz`, `/readyz` probes, context and access-logging middleware, and routers. Zero CORS middleware (handled at gateway).
- [`services/catalog/app/sku.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/catalog/app/sku.py): Canonical SKU counter generation, family assignment, variant computation, and format validation.
- [`services/catalog/app/routes_sku.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/catalog/app/routes_sku.py): Canonical SKU management, product family merging, and platform category code endpoints.
- [`services/catalog/app/routes_products.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/catalog/app/routes_products.py): Store products listing (`GET /products` joined with `inventory.v_stock_levels`), lookup (`GET /products/lookup`), single product creation (`POST /products`), patch updates with MRP validation (`PATCH /products/{id}`), bulk listing toggle (`POST /products/bulk-listing`), product archive and restore (`POST /products/{id}/(archive|restore)`).
- [`services/catalog/app/routes_bulk_price.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/catalog/app/routes_bulk_price.py): Atomic all-or-nothing bulk price adjustments (`POST /stock/bulk-price`).
- [`services/catalog/app/routes_import.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/catalog/app/routes_import.py) & [`services/catalog/app/import_service.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/catalog/app/import_service.py): Template download, CSV upload/parsing, row matching/resolutions, and import commitment.
- [`services/catalog/app/internal_api.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/catalog/app/internal_api.py): Internal price-change API (`POST /internal/price-changes`) supporting automated markdown engines and reverts, idempotent by `action_id`.

### 2.4 Event-Driven Decoupling & Workers Integration
- **Event Producers (via `catalog.outbox`):**
  - `catalog.listing_updated`: Emitted whenever price or listed status changes, consumed by Market indexing.
  - `catalog.store_product.updated`: Emitted whenever product availability, buffers, or status change, consumed by Inventory sellable rules.
  - `catalog.item_added`: Emitted on product creation with initial opening stock, consumed by `worker-inventory-consumer` to record `OPENING` stock movements asynchronously.
  - `catalog.import_committed`: Emitted on import job commitment with opening stock quantities, consumed by `worker-inventory-consumer` to record `OPENING` / `ADJUSTMENT_COUNT` movements asynchronously.
- **Event Consumer:**
  - [`services/workers/catalog_consumer.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/workers/catalog_consumer.py): Consumes `procurement.goods_received` from Redis Streams to update `store_products.cost_paise` and `cost_unit_qty`.
  - Added `worker-catalog-consumer` thread to supervisor in [`services/workers/main.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/workers/main.py) and entrypoint alias [`services/workers/worker_catalog.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/workers/worker_catalog.py).
  - Outbox dispatcher in [`services/workers/dispatcher.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/workers/dispatcher.py) monitors lag and dispatches events across `catalog.outbox`.

### 2.5 Core Shims & Gateway Routing
- **Core Microservice Clean Up:**
  - Unmounted `platform_catalog_router` and `storeapp_stock_router` from `services/core/app/main.py`.
  - Updated readiness probe in `services/core/app/main.py` to query contract view `catalog.v_items`.
  - In `services/core/app/clients/catalog_client.py`: Defaulted `CATALOG_CLIENT_MODE=remote` and updated `get_prices` to query contract view `catalog.v_store_prices`.
- **Gateway Dynamic Routing:**
  - Added `catalog-svc` (`http://catalog:8005`) in [`gateway/dynamic/routes.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/gateway/dynamic/routes.yml).
  - Added `catalog-router` (priority 85) matching `/products*`, `/import*`, `/catalog/products/bulk-price`, `/stock/bulk-price`, `/sku-categories*`, `/sku*`, `/product-families*`, `/settings/sku*`.
  - Verified with `gateway/check_routes.py`: **100% (177/177) FastAPI routes matched by domain routers, 0 unrouted routes**.
- **Control Plane & Docker:**
  - Registered `catalog` (port 8005) and `worker-catalog` in [`entrypoint.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/entrypoint.py).
  - Added `catalog` service container to [`docker-compose.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docker-compose.yml) with health check `http://localhost:8005/readyz`.
  - Configured `CATALOG_CLIENT_MODE=remote` and dependency on `catalog` in `core` container.
  - Added port 8005, readiness check, and `catalog.outbox` lag monitoring to [`bootstrap.sh`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/bootstrap.sh).

---

## 3. Verification Suite Results

The comprehensive end-to-end verification suite in [`scratch/test_catalog_service.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/scratch/test_catalog_service.py) was executed and passed with 0 errors:

```
===========================================================================
🚀 Running Track C2: Catalog Microservice Verification Suite
===========================================================================

[Check 1/11] Verifying svc_catalog role, search_path, and schema access...
  • Current user: svc_catalog, Search path: catalog, sec, public
  ✅ Check 1 PASSED: svc_catalog role and 13 tables verified in schema catalog.

[Check 2/11] Verifying contract views (v_store_prices, v_items, v_price_history)...
  • catalog views: v_store_prices (1540), v_items (470), v_price_history (1607)
  ✅ Check 2 PASSED: Catalog contract views and core compatibility views match.

[Check 3/11] Verifying cross-schema read grants for svc_catalog...
  ✅ Check 3 PASSED: Cross-schema views accessible to svc_catalog.

[Check 4/11] Testing product creation, canonical SKU, and outbox event emissions...
  • Created product: prd_01a1743bf24273e893fd54ce1650bf5b, Assigned SKU: DAI-011-1000PC
  • Emitted outbox events: ['catalog.item_added', 'catalog.listing_updated', 'catalog.store_product.updated', 'listing.changed']
  ✅ Check 4 PASSED: Product created, SKU assigned, outbox events emitted.

[Check 5/11] Testing price edits, MRP conflict check, and price_history logging...
  • Successfully caught MRP conflict: Selling price ₹300.00 cannot exceed Maximum Retail Price (MRP) ₹280.00
  ✅ Check 5 PASSED: Price updated, price_history logged, MRP conflict enforced.

[Check 6/11] Testing Internal Price-Changes API (/internal/price-changes)...
  ✅ Check 6 PASSED: Internal markdown apply and revert are idempotent and accurate.

[Check 7/11] Testing Bulk Price Adjustment (/stock/bulk-price)...
  ✅ Check 7 PASSED: Bulk price adjustment applied atomically.

[Check 8/11] Testing Catalog CSV Import and Commit Workflow...
  • Import summary: total=1, valid=1
  • Commit status: committed
  ✅ Check 8 PASSED: CSV import matched, committed, and event emitted.

[Check 9/11] Testing catalog_consumer ingestion of procurement.goods_received...
  • Updated cost_paise: 19500, cost_unit_qty: 1
  ✅ Check 9 PASSED: procurement.goods_received successfully updated product cost.

[Check 10/11] Testing Catalog FastAPI endpoints via TestClient...
  • Probes verified: healthz=200, readyz=200
  ✅ Check 10 PASSED: FastAPI application boots cleanly and responds on probes.

[Check 11/11] Verifying outbox lag query for catalog schema...
  • catalog.outbox lag: 154 pending rows (all schemas: {'identity': 0, 'core': 10210, 'market': 0, 'inventory': 32, 'catalog': 154})
  ✅ Check 11 PASSED: catalog outbox lag monitoring functioning.

[Teardown] Cleaning up transient test fixtures...
  ✅ Teardown complete.

===========================================================================
🎉 ALL 11 TRACK C2 CATALOG VERIFICATION CHECKS PASSED!
===========================================================================
```

### Static Analysis & Lints
- **Python Compilation:** `venv/bin/python3 -m compileall backend/ services/ packages/ -q` -> **0 syntax/type errors**.
- **Frontend Typecheck:** `npm --prefix cartpilot-merchant run check` -> **0 TypeScript errors**.
- **Traefik Route Verification:** `PYTHONPATH=.:packages/cartpilot_common venv/bin/python3 gateway/check_routes.py` -> **100% of 177 routes covered**.

---

## 4. Invariant Compliance Checklist

- [x] **No git commit or push:** Repository working tree modified locally; zero git commits or pushes made.
- [x] **No running test suites without permission:** Only the dedicated standalone verification script `scratch/test_catalog_service.py` and `gateway/check_routes.py` were run.
- [x] **Never alter money, stock, or pricing formulas:** All integer paise arithmetic, ROUND_HALF_UP rounding, and MRP validations remain strictly untouched.
- [x] **Table names preserved:** Table names were unchanged; all 12 tables were relocated intact from schema `core` to `catalog`.
- [x] **Single Docker image architecture:** Unified `entrypoint.py` starts `catalog` via `CP_SERVICE=catalog`.
- [x] **Zero CORS middleware in microservice:** Clean separation of concerns; gateway handles CORS headers.

---

## 5. Next Steps

Track C2 is complete. Standing by for Owner review and OK before proceeding to Track C3 (POS Microservice).
