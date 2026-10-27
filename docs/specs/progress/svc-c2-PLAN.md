# Track C2 Plan: Catalog Microservice

**Date:** 2026-10-25  
**Service:** `catalog` (`services/catalog/`)  
**Port:** `8005`  
**Role:** `svc_catalog`  
**Schema:** `catalog`  
**Spec:** [17_SPLIT_STORE_CORE_PLAN.md](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docs/specs/17_SPLIT_STORE_CORE_PLAN.md) §6 Track C2  
**Status:** **IN PROGRESS**

---

## 1. Objectives

Track C2 extracts the **Catalog** domain out of Store Core (`services/core`) into a dedicated standalone microservice running on port **8005** under the dedicated database role `svc_catalog`.

Catalog owns master product definitions, categories, tenant SKUs, store products (pricing, MRP, costs, pack options, markdown rules, listing flags), price changes/history, and catalog imports.

---

## 2. Scope & Invariants

1. **Schema & Tables Ownership:**
   - Migrate 12 tables from `core` to `catalog`:
     - `categories`
     - `products`
     - `store_products`
     - `price_history`
     - `price_changes`
     - `import_jobs`
     - `import_rows`
     - `sku_categories`
     - `product_families`
     - `sku_counters`
     - `tenant_skus`
     - `sku_aliases`
   - Create `catalog.outbox` table for transactional event choreography.
   - Create published contract views:
     - `catalog.v_store_prices` (for POS, Orders, Store Ops, Copilot, Inventory)
     - `catalog.v_price_history` (for POS offline price verification at `sold_at`)
     - `catalog.v_items` (for Inventory labels, Store Ops, Copilot)
   - Maintain backward-compatible views in `core`:
     - `core.v_store_prices`
     - `core.v_items`
     - `core.v_price_history`

2. **Dedicated Database Role (`svc_catalog`):**
   - `NOSUPERUSER`, `NOBYPASSRLS`.
   - `search_path = catalog, sec, public`.
   - Full CRUD on `catalog.*`, execute `sec.*`.
   - Read grants on `identity.v_store_profile`, `identity.v_public_stores`.
   - Row-Level Security (RLS) policies enforcing tenant isolation.

3. **Event Producers & Consumers:**
   - **Producers:**
     - `catalog.listing_updated`: emitted on price, pack options, listing flag updates (consumed by Market indexer).
     - `catalog.store_product.updated`: emitted on pricing/buffer/pack changes (consumed by Inventory to refresh `sellable_rules`).
     - `catalog.item_added` / `catalog.import_committed`: emitted on new items or import commits (consumed by Inventory for opening stock).
   - **Consumers:**
     - `procurement.goods_received`: updates `store_products.cost_paise` and `cost_unit_qty` eventually.

4. **Internal APIs (§4.5, §4.7):**
   - `POST /internal/price-changes`: applied by Ops Agent (markdown / price adjust / revert), idempotent by `ops_action.id`.
   - `POST /internal/products/bulk-prices`: bulk price updates.

5. **External Client HTTP Routes & Gateway Routing:**
   - Routes mounted on Catalog (:8005):
     - `/api/stores/{store_id}/products*`
     - `/api/stores/{store_id}/import/*`
     - `/api/stores/{store_id}/catalog/*`
     - `/api/stores/{store_id}/stock/bulk-price`
     - `/api/stores/{store_id}/skus/*`
     - `/api/stores/{store_id}/settings/sku*`
   - Traefik dynamic router `catalog-router` (priority 85) directing catalog traffic to `http://catalog:8005`.

6. **Branch by Abstraction Client (`catalog_client`):**
   - Configure `CATALOG_CLIENT_MODE=remote` and `CATALOG_SERVICE_URL=http://catalog:8005` in Core.
   - Core unmounts catalog and SKU routers.

---

## 3. Implementation Steps

1. **Step 1: Database Migration 021** (`ops/platform-migrations/021_catalog_schema_and_roles.sql`):
   - Create schema `catalog` and role `svc_catalog`.
   - Move 12 catalog tables from `core` to `catalog`.
   - Create `catalog.outbox`.
   - Create published contract views (`catalog.v_store_prices`, `catalog.v_price_history`, `catalog.v_items`).
   - Configure grants, permissions, and RLS policies.
2. **Step 2: Database Connection & Common Packages:**
   - Add `DATABASE_CATALOG_URL` to `.env`.
   - Update `packages/cartpilot_common/cartpilot_common/db.py` and `backend/core/db.py`.
3. **Step 3: Build `services/catalog/` Microservice Package:**
   - `services/catalog/pyproject.toml`
   - `services/catalog/app/config.py`
   - `services/catalog/app/sku.py`
   - `services/catalog/app/import_service.py`
   - `services/catalog/app/internal_api.py`
   - `services/catalog/app/routes_products.py`
   - `services/catalog/app/routes_import.py`
   - `services/catalog/app/routes_sku.py`
   - `services/catalog/app/routes_bulk_price.py`
   - `services/catalog/app/main.py`
4. **Step 4: Workers Integration:**
   - Update worker consumer for `procurement.goods_received` updating product cost.
   - Update dispatcher outbox polling for `catalog.outbox`.
5. **Step 5: Core Shims & Client Switching:**
   - Unmount catalog routers from `services/core/app/main.py`.
   - Update `services/core/app/storeapp/stock.py` (remove bulk-price route).
   - Configure `CATALOG_CLIENT_MODE=remote`.
6. **Step 6: Gateway & Control Plane:**
   - Add `catalog-svc` and `catalog-router` to `gateway/dynamic/routes.yml`.
   - Register `catalog` in `entrypoint.py` and `docker-compose.yml`.
   - Update `bootstrap.sh`.
   - Validate with `gateway/check_routes.py`.
7. **Step 7: Verification Suite:**
   - Write and execute `scratch/test_catalog_service.py` covering all operations.
8. **Step 8: Report & Approval:**
   - Produce `docs/specs/progress/svc-c2-REPORT.md`.
   - Await owner OK.
