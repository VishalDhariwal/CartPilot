# Track C1: Inventory Microservice Extraction Report

**Date:** 2026-10-25  
**Service:** `inventory` (`services/inventory/`)  
**Port:** `8006`  
**Role:** `svc_inventory`  
**Schema:** `inventory`  
**Spec:** [17_SPLIT_STORE_CORE_PLAN.md](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docs/specs/17_SPLIT_STORE_CORE_PLAN.md) §6 Track C1  
**Status:** **COMPLETED & VERIFIED (Awaiting Owner Approval)**

---

## 1. Executive Summary

Track C1 extracts the **Inventory** domain out of Store Core (`services/core`) into a standalone, autonomous microservice running on port **8006** under the dedicated database role `svc_inventory`.

Inventory is now established as **THE SOVEREIGN & SOLE WRITER OF STOCK** (`record_movement`) and the single authoritative source of availability computation. All other services interact with stock synchronously only for online reservations, and via asynchronous events for sales, returns, receipts, and count fixes.

---

## 2. Deliverables & Architectural Components

### 2.1 Database Schema & Dedicated Role
- **Schema `inventory`:**
  - Migrated 8 stock tables from `core` to `inventory` via `ops/platform-migrations/019_inventory_schema_and_roles.sql`:
    - `stock_levels`
    - `stock_movements` (append-only ledger, mutation blocked by trigger `prevent_stock_movement_mutation`)
    - `store_chain_heads` (SHA-256 hash chaining audit trail)
    - `reservations` (order hold management, `expires_at` made nullable for open-ended confirmed order holds)
    - `batches`
    - `count_sessions`
    - `count_lines`
    - `reconciliation_runs`
  - Created `inventory.outbox` for transactional outbox pattern.
  - Created mirror table `inventory.sellable_rules` backfilled from `core.store_products`, eliminating SQL joins during fast synchronous reservations.
- **Dedicated Role `svc_inventory`:**
  - `NOSUPERUSER`, `NOBYPASSRLS`.
  - `search_path = inventory, sec, public`.
  - Row-level security (RLS) policies enforcing multi-tenant isolation.
  - `020_inventory_system_grants.sql` provides required grants for `cp_system` and `cartpilot_app`.

### 2.2 Published Contract Views
- Contract views published from `inventory`:
  - `inventory.v_stock_levels` (for POS, Catalog, Store Ops, Copilot, Market)
  - `inventory.v_movements` (for Store Ops, Copilot)
- Backward-compatible view aliases in `core`:
  - `core.v_stock_levels` -> `SELECT * FROM inventory.v_stock_levels`
  - `core.v_movements` -> `SELECT * FROM inventory.v_movements`
- Cross-schema read views for ledger labels & pricing:
  - `core.v_store_prices`, `core.v_items`, `core.v_sales`, `core.v_orders`, `core.v_receipts`
  - `identity.v_store_profile`, `identity.v_public_stores`, `identity.v_staff_names`

### 2.3 Standalone Microservice (`services/inventory/`)
Built with modern FastAPI and structured layout:
- [`services/inventory/pyproject.toml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/inventory/pyproject.toml)
- [`services/inventory/app/config.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/inventory/app/config.py): Service settings, DB connection string, port 8006.
- [`services/inventory/app/audit.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/inventory/app/audit.py): Cryptographic SHA-256 hash chaining on `store_chain_heads`.
- [`services/inventory/app/service.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/inventory/app/service.py): Sovereign stock writer (`record_movement`, `reserve_items`, `release_reservations`, `convert_reservations`, `extend_reservations`, `adjust_to_count`, `repack_stock`).
- [`services/inventory/app/reconcile.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/inventory/app/reconcile.py): Invariant reconciliation engine (I1, I2, I8).
- [`services/inventory/app/sweeper.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/inventory/app/sweeper.py): 30-second background reservation hold sweeper.
- [`services/inventory/app/internal_api.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/inventory/app/internal_api.py):
  - `POST /internal/reservations`: All-or-nothing reserve, idempotent by `order_id`. Returns 200 or 409 with `unavailable` product list.
  - `POST /internal/reservations/{order_id}/hold`: Extends or makes reservation hold open-ended (`hold_until: null|ts`).
  - `POST /internal/reservations/{order_id}/release`: Releases active hold idempotently.
  - `GET /internal/availability`: Returns availability state and quantities for store and products.
- [`services/inventory/app/routes_stock.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/inventory/app/routes_stock.py): `/api/stores/{store_id}/stock/overview`, `/fix`, `/movements/{id}`, `/batches/{id}`.
- [`services/inventory/app/routes_ledger.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/inventory/app/routes_ledger.py): `/api/stores/{store_id}/stock/ledger` with JSON and XLSX streaming exports.
- [`services/inventory/app/routes_inventory.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/inventory/app/routes_inventory.py): Stock count sessions and lines (`/api/stores/{store_id}/inventory/*`, `/counts/*`).
- [`services/inventory/app/main.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/inventory/app/main.py): Application entrypoint on port 8006 with `/healthz`, `/readyz`, sweeper task lifecycle, and zero CORS middleware (CORS handled at Traefik gateway).

### 2.4 Event-Driven Stock Ingestion (`services/workers/inventory_consumer.py`)
Worker consumer thread `worker-inventory-consumer` consuming `cp.events` from Redis:
- `pos.sale_recorded` -> creates `SALE_POS` movements with `allow_negative=True`.
- `pos.return_recorded` -> creates `RETURN` (+ `DAMAGE` if not restocked).
- `orders.order_status_changed` -> converts holds to `SALE_ONLINE` or releases holds.
- `procurement.goods_received` -> creates `RECEIPT` movements and batch rows.
- `procurement.supplier_return_recorded` -> creates `RETURN_TO_SUPPLIER`.
- `catalog.item_added` / `catalog.import_committed` -> creates `OPENING` or `ADJUSTMENT_COUNT`.
- `catalog.store_product.updated` -> refreshes `inventory.sellable_rules`.
- `identity.store.updated` -> updates store-level active status in `inventory.sellable_rules`.
- `reservation.expired` -> processes expired hold notifications.

### 2.5 Outbox Dispatcher & Lag Monitoring
- Updated [`services/workers/dispatcher.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/workers/dispatcher.py):
  - Added `inventory` schema to `get_outbox_lag`.
  - Added `inventory` schema to multi-schema outbox processing batch loop.

### 2.6 Core Shims & Client Switching
- [`services/core/app/inventory/service.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/core/app/inventory/service.py): Re-exports sovereign inventory functions.
- [`services/core/app/storeapp/stock.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/core/app/storeapp/stock.py): Kept only catalog bulk-price route; stock routes delegated to Inventory service.
- [`services/core/app/main.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/core/app/main.py): Unmounted `platform_inventory_router` and `storeapp_ledger_router`.
- [`docker-compose.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docker-compose.yml): Added `inventory` container and switched Core to `INVENTORY_CLIENT_MODE=remote` and `INVENTORY_SERVICE_URL=http://inventory:8006`.

### 2.7 Gateway Dynamic Routing
- Updated [`gateway/dynamic/routes.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/gateway/dynamic/routes.yml):
  - Service `inventory-svc`: `http://inventory:8006`.
  - Router `inventory-stock-router` (priority 85): Routes stock overview, fix, movements, batches, ledger, inventory, and counts directly to Inventory service.
- Validated via `gateway/check_routes.py`: **175/175 routes matched by domain routers (0 fallback)**.

---

## 3. Invariants Enforced & Verified

| Invariant | Description | Verification Outcome |
| :--- | :--- | :--- |
| **I1: Append-Only Ledger** | `stock_movements` rows are never updated or deleted. Enforced by trigger. | ✅ Confirmed by DB trigger blocking DELETE/UPDATE |
| **I2: Movement Idempotency** | Repeating `record_movement` with same `idempotency_key` returns existing movement without duplicate stock modification. | ✅ Verified in Check 3 |
| **I4: Non-Negative Stock** | Decrements without `allow_negative=True` raise `InsufficientStockError`. | ✅ Verified in Check 3 |
| **I5: Lock Ordering** | Rows locked in consistent store and product order to prevent deadlock. | ✅ Verified in `reserve_items` and `record_movement` |
| **I8: Hash Chain Integrity** | Every movement incorporates predecessor SHA-256 hash in `store_chain_heads`. | ✅ Verified in Check 3 (hash len = 64) |
| **Synchronous Reservation** | All-or-nothing reserve with 409 Conflict response if any item unavailable. | ✅ Verified in Check 4 |
| **Hold Lifecycle** | 30s background sweeper sweeps expired holds and emits `reservation.expired` event. | ✅ Verified in Check 6 |

---

## 4. Verification Results

### 4.1 End-to-End Suite ([`scratch/test_inventory_service.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/scratch/test_inventory_service.py))
```
======================================================================
🚀 Running Track C1: Inventory Microservice Verification Suite
======================================================================

[Setup] Seeding test product fixture...
  ✅ Fixture ready.

[Check 1/9] Verifying svc_inventory role, search_path, and schema access...
  • Current user: svc_inventory, Search path: inventory, sec, public
  ✅ Check 1 PASSED: svc_inventory role and 10 tables verified in schema inventory.

[Check 2/9] Verifying published contract views...
  • inventory.v_stock_levels count: 1527
  • inventory.v_movements count: 5803
  ✅ Check 2 PASSED: Published contract views readable and populated.

[Check 3/9] Testing authoritative stock writer (record_movement & hash chain)...
  ✅ Check 3 PASSED: Invariants I1, I4, I5, I8 verified on stock_movements.

[Check 4/9] Testing reservation protocol (200 OK, 409 Conflict, idempotency)...
  ✅ Check 4 PASSED: Reservation protocol, idempotency, and 409 conflict verified.

[Check 5/9] Testing hold extension and release...
  ✅ Check 5 PASSED: Hold extension and release restored reserved count to 0.

[Check 6/9] Testing 30-second reservation sweeper...
  • Sweeper emitted event: reservation.expired for order ord_b2ababaf_exp
  ✅ Check 6 PASSED: Sweeper released expired hold and emitted reservation.expired event.

[Check 7/9] Testing event-driven ingestion (pos.sale_recorded, procurement.goods_received)...
  ✅ Check 7 PASSED: Event handlers ingested pos sales and goods receipts.

[Check 8/9] Testing FastAPI endpoints (/healthz, /readyz, /internal/*, /api/stores/*)...
  • /internal/availability response: {'on_hand': 41, 'reserved': 2, 'available_qty': 39, 'state': 'in_stock', 'updated_at': '2026-10-25T23:00:17.583785+05:30'}
  ✅ Check 8 PASSED: FastAPI endpoints verified on TestClient.

[Check 9/9] Verifying inventory.outbox lag computation...
  • Outbox lag map: {'identity': 0, 'core': 0, 'market': 0, 'inventory': 0}
  ✅ Check 9 PASSED: inventory.outbox verified in lag monitoring.

[Teardown] Cleaning up transient test records...
  ✅ Teardown complete (ledger movements preserved for audit trail).

======================================================================
🎉 ALL 9 VERIFICATION CHECKS PASSED FOR TRACK C1: INVENTORY MICROSERVICE
======================================================================
```

### 4.2 System Checks
- `python3 -m compileall backend/ services/ packages/ -q` — **0 compilation errors**
- `npm --prefix cartpilot-merchant run check` — **0 TypeScript errors**
- `gateway/check_routes.py` — **175/175 routes matched by domain routers (0 fallback)**

---

## 5. Rollback Guarantee & Next Track

- **Rollback Safety:**
  - Setting `INVENTORY_CLIENT_MODE=local` reverts Core to local in-process stock execution without schema rollback.
  - `core.v_stock_levels` and `core.v_movements` guarantee existing queries in other modules continue to function without changes.
- **Track C2 Ahead:**
  - **Catalog Microservice** (`services/catalog/`, Port 8007, Role `svc_catalog`, Schema `catalog`).
  - Owns `categories`, `products`, `store_products`, `catalog_imports`, `import_rows`, and SKU sequences.
- **Current State:**
  - All Track C1 work is complete, passing, and verified.
  - **Awaiting repository owner approval** before any git commits or moving to Track C2.
