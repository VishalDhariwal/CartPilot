# Track C0 Plan: Make Core Real & Add Seams

**Date:** 2026-10-25  
**Spec:** [17_SPLIT_STORE_CORE_PLAN.md](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docs/specs/17_SPLIT_STORE_CORE_PLAN.md)  
**Status:** **IN PROGRESS**  

---

## 1. Objectives

Track C0 sets up the structural and architectural foundation for splitting Store Core into 5 independent microservices (`catalog`, `inventory`, `pos`, `orders`, `procurement`) + `storeops`. No new external service containers or port exposures are introduced in this track; all code continues to execute under `services/core` on port 8002.

### Deliverables:
1. **Physical Code Reorganization:** Move Store Core domain code from `backend/` into `services/core/app/`:
   - `services/core/app/catalog/` (`import_service.py`, `routes.py`, `sku.py`)
   - `services/core/app/inventory/` (`routes.py`, `service.py`, `reconcile.py`, `availability.py`)
   - `services/core/app/pos/` (`routes.py`)
   - `services/core/app/orders/` (`routes_customer.py`, `routes_store.py`, `service.py`, `state_machine.py`)
   - `services/core/app/procurement/` (`routes.py`, `service.py`)
   - `services/core/app/storeapp/` (`approvals.py`, `buying.py`, `export.py`, `issues_ratings.py`, `ledger.py`, `money.py`, `push.py`, `staff.py`, `stock.py`, `today.py`)
   - `services/core/app/ops/` (`routes.py`, `service.py`, `prompts.py`, `tools.py`)
   - Re-export shims in `backend/` to guarantee 100% backward compatibility for `--monolith` rollback.
2. **Remove Service-Level CORS Middleware:**
   - Remove `CORSMiddleware` from `services/core`, `services/identity`, `services/market`, and `services/copilot`. Gateway manages CORS centrally.
3. **Branch by Abstraction (In-Process Clients):**
   - Create `services/core/app/clients/`:
     - `inventory_client.py`: abstracts `reserve`, `hold`, `release`, `record_movement`, `get_availability`.
     - `catalog_client.py`: abstracts `get_prices`, `apply_price_change`.
     - `pos_client.py`: abstracts `get_pending_approvals`.
   - Each client implements `mode = "local" | "remote"` (defaults to `"local"`).
   - Replace all direct calls to `record_movement`, `reserve_items`, `release_reservations`, `convert_reservations`, `extend_reservations` outside `inventory/`.
4. **Outbox Event Producers (§4.3, §4.4):**
   - Implement outbox emissions for:
     - `pos.sale_recorded` and `pos.return_recorded`
     - `orders.order_status_changed`
     - `procurement.goods_received` and `procurement.supplier_return_recorded`
     - `catalog.item_added`, `catalog.import_committed`, `catalog.store_product.updated`, `catalog.listing_updated`
     - `inventory.availability_changed`
5. **Activity & Availability in `cartpilot_common`:**
   - Formalize `cartpilot_common.activity.emit()` to write both `activity.logged` outbox events and maintain `store_activity` rows.
   - Verify `cartpilot_common.availability`.

---

## 2. Step-by-Step Implementation Steps

1. **Step 1:** Create `cartpilot_common.activity` with `emit` function.
2. **Step 2:** Remove `CORSMiddleware` from `services/{core,identity,market,copilot}/app/main.py`.
3. **Step 3:** Establish `services/core/app/clients/` (`inventory_client.py`, `catalog_client.py`, `pos_client.py`).
4. **Step 4:** Move domain code into `services/core/app/{catalog,inventory,pos,orders,procurement,storeapp,ops}/` with backward-compatible forwarding shims in `backend/`.
5. **Step 5:** Wire all stock and reservation call sites across catalog, ops, orders, pos, procurement, storeapp to use `inventory_client`.
6. **Step 6:** Add event producer emissions to POS, Orders, Procurement, Catalog, and Inventory.
7. **Step 7:** Update `services/core/app/main.py` to mount routers from `services.core.app.*`.
8. **Step 8:** Run static verification (compilation, ast.parse, tsc, scratch test).
9. **Step 9:** Produce `docs/specs/progress/svc-c0-REPORT.md` and await owner OK.
