# Track C1 Plan: Inventory Microservice

**Date:** 2026-10-25  
**Service:** `inventory` (`services/inventory/`)  
**Port:** `8006`  
**Role:** `svc_inventory`  
**Schema:** `inventory`  
**Spec:** [17_SPLIT_STORE_CORE_PLAN.md](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docs/specs/17_SPLIT_STORE_CORE_PLAN.md) §6 Track C1  
**Status:** **IN PROGRESS**  

---

## 1. Objectives

Track C1 extracts the Inventory domain out of Store Core (`services/core`) into a dedicated standalone microservice running on port 8006 under the dedicated database role `svc_inventory`.

Inventory becomes **THE SOVEREIGN & SOLE WRITER OF STOCK** (`record_movement`) and the single calculator of stock availability. All other services interact with stock synchronously only for online reservations, and via asynchronous events for sales, returns, receipts, and count fixes.

---

## 2. Scope & Invariants

1. **Schema & Tables Ownership:**
   - Migrate 8 stock tables from `core` to `inventory`:
     - `stock_levels`
     - `stock_movements`
     - `store_chain_heads`
     - `reservations`
     - `batches`
     - `count_sessions`
     - `count_lines`
     - `reconciliation_runs`
   - Create local mirror table `inventory.sellable_rules`:
     - Populated from `catalog.store_product.updated` and `identity.store.updated` events.
     - Backfilled once from `core.store_products`, `core.products`, `core.categories`, and `identity.stores`.
     - Completely eliminates SQL joins on `catalog.*` during the synchronous reservation protocol.
   - Create `inventory.outbox` table.
   - Create published views:
     - `inventory.v_stock_levels` (for POS, Catalog, Store Ops, Copilot)
     - `inventory.v_movements` (for Store Ops, Copilot)
   - Expose cross-schema read views for ledger labels (`core.v_sales`, `core.v_orders`, `core.v_receipts`).

2. **Dedicated Database Role (`svc_inventory`):**
   - `NOSUPERUSER`, `NOBYPASSRLS`.
   - `search_path = inventory, sec, public`.
   - Full CRUD on `inventory.*`, execute `sec.*`.
   - `SELECT` on contract views: `identity.v_store_profile`, `identity.v_public_stores`, `identity.v_staff_names`, `core.v_store_prices`.
   - Row-Level Security (RLS) policies enforcing tenant isolation.

3. **Internal Synchronous Reservation API (§4.1):**
   - `POST /internal/reservations`: All-or-nothing reserve, idempotent by `order_id`. Returns 200 or 409 `{unavailable: [...]}`.
   - `POST /internal/reservations/{order_id}/hold`: Extends or makes hold open-ended.
   - `POST /internal/reservations/{order_id}/release`: Releases active holds idempotently.
   - `GET /internal/availability`: Returns availability state and quantities.

4. **Background Sweeper & Event Consumers (§4.3):**
   - 30-second hold sweeper: sweeps expired holds past `hold_until` and emits `reservation.expired`.
   - Worker event consumers ingesting into Inventory:
     - `pos.sale_recorded` -> creates `SALE_POS` movements with `allow_negative=True`.
     - `pos.return_recorded` -> creates `RETURN` (+ `DAMAGE` if not restocked).
     - `orders.order_status_changed` -> converts holds to `SALE_ONLINE` or releases holds.
     - `procurement.goods_received` -> creates `RECEIPT` movements and batch rows.
     - `procurement.supplier_return_recorded` -> creates `RETURN_TO_SUPPLIER`.
     - `catalog.item_added` / `catalog.import_committed` -> creates `OPENING` or `ADJUSTMENT_COUNT`.
     - `catalog.store_product.updated` -> refreshes `inventory.sellable_rules`.

5. **External Client HTTP Routes & Gateway Routing:**
   - Routes mounted on Inventory (:8006):
     - `/api/stores/{store_id}/inventory/*`
     - `/api/stores/{store_id}/stock/overview`
     - `/api/stores/{store_id}/stock/fix`
     - `/api/stores/{store_id}/stock/movements/*`
     - `/api/stores/{store_id}/stock/batches/*`
     - `/api/stores/{store_id}/stock/ledger`
     - `/api/stores/{store_id}/counts/*`
   - Gateway routes added in `gateway/dynamic/routes.yml` directing stock traffic to `http://inventory:8006` with priority 85.

6. **Switch Store Ops Client to Remote:**
   - Configure `INVENTORY_CLIENT_MODE=remote` and `INVENTORY_SERVICE_URL=http://inventory:8006`.
   - Store Ops unmounts stock and inventory routes (delegating to Inventory service).

---

## 3. Step-by-Step Implementation Sequence

1. **Step 1: Database Migration 019** (`ops/platform-migrations/019_inventory_schema_and_roles.sql`):
   - Create schema `inventory` and role `svc_inventory`.
   - Move 8 stock tables from `core` to `inventory`.
   - Create `inventory.outbox` and `inventory.sellable_rules`.
   - Backfill `inventory.sellable_rules`.
   - Create views `inventory.v_stock_levels` and `inventory.v_movements`.
   - Configure permissions, RLS policies, and search paths.
2. **Step 2: Database Connection Mapping:**
   - Update `backend/core/db.py` to route `CP_SERVICE=inventory` and `CP_SERVICE_ROLE=svc_inventory` to `DATABASE_URL_INVENTORY`.
   - Add `DATABASE_URL_INVENTORY` to `.env`.
3. **Step 3: Build `services/inventory/` Package:**
   - `services/inventory/pyproject.toml`
   - `services/inventory/app/config.py`
   - `services/inventory/app/internal_api.py` (reservation endpoints)
   - `services/inventory/app/sweeper.py` (hold sweeper)
   - `services/inventory/app/routes.py` (stock, inventory, counts, ledger routes)
   - `services/inventory/app/main.py` (FastAPI app on port 8006 with /healthz and /readyz)
4. **Step 4: Update Workers Engine (`services/workers/`):**
   - Add inventory consumers for all events in §4.3.
5. **Step 5: Docker & Control Plane:**
   - Register `inventory` in `entrypoint.py`.
   - Add `inventory` container to `docker-compose.yml`.
   - Update `gateway/dynamic/routes.yml` with `inventory-stock-router` (priority 85).
   - Update `bootstrap.sh` (`status`, `doctor`, `SERVICES` list).
6. **Step 6: Switch `inventory_client` to Remote in Store Ops:**
   - Set `INVENTORY_CLIENT_MODE=remote` in `docker-compose.yml` for `core`.
   - Unmount inventory and stock routes from `services/core/app/main.py`.
7. **Step 7: Verification Suite (`scratch/test_inventory_service.py`):**
   - Healthz & Readyz on port 8006.
   - Synchronous reservation protocol (all-or-nothing, 409 conflict, hold, release).
   - Event-driven stock ingestion from `pos.sale_recorded` and `procurement.goods_received`.
   - Gateway route verification (`check_routes.py`).
8. **Step 8: Produce Report (`svc-c1-REPORT.md`) & Await Owner OK.**
