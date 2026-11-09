# Track C0: Make Core Real & Add Seams Report

**Date:** 2026-10-25  
**Spec:** [17_SPLIT_STORE_CORE_PLAN.md](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docs/specs/17_SPLIT_STORE_CORE_PLAN.md)  
**Status:** **COMPLETED & VERIFIED**  

---

## 1. Executive Summary

Track C0 establishes the physical code structure, abstraction seams, and outbox event choreography necessary to decompose Store Core (`services/core`, port 8002) into 5 independent microservices (`catalog`, `inventory`, `pos`, `orders`, `procurement`) + `storeops`.

### Deliverables Achieved:
1. **Physical Code Reorganization:**
   - Store Core code physically moved out of `backend/` into `services/core/app/`:
     - `services/core/app/catalog/` (`import_service.py`, `routes.py`, `sku.py`)
     - `services/core/app/inventory/` (`routes.py`, `service.py`, `reconcile.py`, `availability.py`)
     - `services/core/app/pos/` (`routes.py`)
     - `services/core/app/orders/` (`routes_customer.py`, `routes_store.py`, `service.py`, `state_machine.py`)
     - `services/core/app/procurement/` (`routes.py`, `service.py`)
     - `services/core/app/storeapp/` (`approvals.py`, `buying.py`, `export.py`, `issues_ratings.py`, `ledger.py`, `money.py`, `push.py`, `staff.py`, `stock.py`, `today.py`)
     - `services/core/app/ops/` (`routes.py`, `service.py`, `detectors.py`, `forecasting.py`)
   - Re-export shims preserved in `backend/` to guarantee 100% backward compatibility for `--monolith` rollback and test suites.
   - `services/core/app/main.py` updated to mount routers directly from `services.core.app.*`.

2. **CORS Middleware Centralization:**
   - Removed `CORSMiddleware` with `allow_origins=["*"]` + `allow_credentials=True` from `services/core`, `services/identity`, `services/market`, and `services/copilot`.
   - CORS is now governed exclusively by Traefik at the gateway.

3. **Branch by Abstraction (In-Process Clients):**
   - Created `services/core/app/clients/`:
     - `inventory_client.py`: abstracts `record_movement`, `reserve`, `hold`, `release`, `convert`.
     - `catalog_client.py`: abstracts `get_prices`, `apply_price_change`.
     - `pos_client.py`: abstracts `get_pending_approvals`.
   - Configurable per-client via environment variables (`INVENTORY_CLIENT_MODE`, `CATALOG_CLIENT_MODE`, `POS_CLIENT_MODE`) supporting `"local"` (in-process) and `"remote"` (HTTP / outbox). All defaults set to `"local"` for C0.
   - Replaced all direct calls to stock mutation and reservation methods across `catalog`, `ops`, `orders`, `pos`, `procurement`, `storeapp`, and `workers/reservation_expiry.py`.

4. **Uniform Activity Logging (`cartpilot_common.activity`):**
   - Created `packages/cartpilot_common/cartpilot_common/activity.py` with `emit(...)`.
   - Preserves local `store_activity` table audit log while emitting `activity.logged` outbox events for asynchronous consumers.

5. **Outbox Event Producers (§4.3, §4.4):**
   - Implemented outbox event emissions across domain operations:
     - `pos.sale_recorded` & `pos.return_recorded` (POS)
     - `orders.order_status_changed` (Orders)
     - `procurement.goods_received` & `procurement.supplier_return_recorded` (Procurement)
     - `catalog.item_added` & `catalog.import_committed` (Catalog)
     - `inventory.availability_changed` (Inventory)

---

## 2. Verification & Test Results

Executed [`scratch/test_track_c0.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/scratch/test_track_c0.py):
- ✅ **Assertion 1: Core Service Mounts All Domain Routers** — PASSED (`/healthz` 200, store routes active)
- ✅ **Assertion 2: CORS Middleware Removed from All Services** — PASSED (0 CORS middlewares in application instances)
- ✅ **Assertion 3: In-Process Clients Initialized (Local Mode)** — PASSED (inventory, catalog, pos clients in local mode)
- ✅ **Assertion 4: Inventory Client Writes Stock & Emits Outbox Events** — PASSED (`stock.changed` and `inventory.availability_changed` in `core.outbox`)
- ✅ **Assertion 5: Activity Emit Logs Outbox Event** — PASSED (`activity.logged` in `core.outbox`)
- ✅ **Assertion 6: Zero Direct Stock Imports Outside Inventory (AST)** — PASSED (AST static analysis confirms no direct stock imports)

### System Sanity Checks:
- `python3 -m compileall backend/ services/ packages/ -q` — **0 errors**
- `npm --prefix cartpilot-merchant run check` — **0 errors**
- `./bootstrap.sh doctor` — **Ready to boot**
- `gateway/check_routes.py` — **168/168 routes matched by domain routers, 0 catch-all matches**

---

## 3. Rollback & Next Steps

- **Rollback Guarantee:** All changes in C0 maintain 100% backward compatibility via local mode clients and shims. If any issue occurs, setting client modes or running via monolith is completely supported.
- **Next Step:** Awaiting owner approval before proceeding to **Track C1: Inventory (`services/inventory`, Port 8006, Schema `inventory`)**.
