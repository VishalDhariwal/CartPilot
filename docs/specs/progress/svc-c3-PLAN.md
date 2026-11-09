# Track C3 Plan: Procurement Microservice

**Date:** 2026-10-25  
**Service:** `procurement` (`services/procurement/`)  
**Port:** `8009`  
**Role:** `svc_procurement`  
**Schema:** `procurement`  
**Spec Reference:** [17_SPLIT_STORE_CORE_PLAN.md](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docs/specs/17_SPLIT_STORE_CORE_PLAN.md) §2, §3, §4.3, §4.5, §4.7, §5, §6 (Track C3)  
**Status:** **IN PROGRESS**  

---

## 1. Objectives

Track C3 extracts the Procurement domain out of Store Core (`services/core`) into a sovereign, independent microservice running on port **8009** under the dedicated non-superuser PostgreSQL role `svc_procurement`.

Procurement owns:
- Suppliers directory and terms (`suppliers`)
- Supplier product catalog mappings and bag/wholesale conversion units (`supplier_products`)
- Purchase order lifecycle (`purchase_orders`, `po_items`)
- Goods receipts / GRN records (`goods_receipts`, `grn_items`)
- Supplier dues and payment accounting (`supplier_payments`)
- Goods returns to suppliers (`supplier_returns`)
- Dedicated outbox pipeline (`procurement.outbox`)

### Stock and Cost Decoupling via Events:
- **No direct stock writes:** Procurement does NOT mutate `inventory.stock_movements` or `inventory.batches`. When a goods receipt is processed (`receive_goods_receipt`), it emits `procurement.goods_received` into `procurement.outbox`. `worker-inventory-consumer` consumes this event to record authoritative `RECEIPT` movements and upsert batches.
- **No direct product price/cost writes:** When goods are received, `worker-catalog-consumer` consumes `procurement.goods_received` and updates `store_products.cost_paise` and `cost_unit_qty` asynchronously.
- **No direct return stock writes:** When goods are returned to a supplier (`record_supplier_return`), it emits `procurement.supplier_return_recorded` into `procurement.outbox`. `worker-inventory-consumer` consumes this event to record `RETURN_TO_SUPPLIER` movements asynchronously.

---

## 2. Scope & Invariants

1. **Table Relocation (core -> procurement):**
   - 8 tables moved from `core` to `procurement`:
     1. `suppliers`
     2. `supplier_products`
     3. `purchase_orders`
     4. `po_items`
     5. `goods_receipts`
     6. `grn_items`
     7. `supplier_payments`
     8. `supplier_returns`
   - Dedicated outbox table: `procurement.outbox` with index on unprocessed events.

2. **Database Role & Security Isolation:**
   - Role `svc_procurement` created with `NOSUPERUSER NOBYPASSRLS`.
   - Default search path: `procurement, sec, public`.
   - Full CRUD on `procurement.*`, execute on `sec.*`.
   - RLS enabled and forced on all tenant-owned procurement tables with `_service_isolation` policy granted to `svc_procurement, svc_monolith, svc_core, cartpilot_app, cp_system`.
   - Cross-schema read grants:
     - `identity.v_store_profile`, `identity.v_public_stores`
     - `catalog.v_items`, `catalog.v_store_prices`
     - `inventory.v_stock_levels`, `inventory.v_movements`, `inventory.batches`
     - `core.ops_actions` (for shopping-list stockout risks)

3. **Published Contract Views:**
   - `procurement.v_receipts`: View exposing GRNs, purchase orders, receiving details, and supplier names.
   - `procurement.v_supplier_dues`: View exposing total received paise, total paid paise, total returned paise, and net outstanding dues per supplier and store.
   - Backward-compatible views in `core`: `core.v_receipts`, `core.v_supplier_dues`.

4. **Internal APIs (§4.7):**
   - `POST /internal/purchase-orders`: Allows Ops Agent and automated stockout risk remediators to create draft POs idempotently by `action_id`.

5. **External Endpoints Relocated to Procurement (:8009):**
   - `/api/stores/{store_id}/procurement/suppliers` (GET, POST)
   - `/api/stores/{store_id}/procurement/suppliers/{supplier_id}/products` (GET, POST)
   - `/api/stores/{store_id}/procurement/purchase-orders` (GET, POST)
   - `/api/stores/{store_id}/procurement/purchase-orders/{po_id}/issue` (POST)
   - `/api/stores/{store_id}/procurement/purchase-orders/{po_id}/receive` (POST)
   - `/api/stores/{store_id}/procurement/batches` (GET)
   - `/api/stores/{store_id}/buying/shopping-list` (GET)
   - `/api/stores/{store_id}/buying/deliveries` (GET)
   - `/api/stores/{store_id}/buying/suppliers-summary` (GET)
   - `/api/stores/{store_id}/buying/suppliers/{supplier_id}/returns` (POST)
   - `/api/stores/{store_id}/money/supplier-dues` (GET)
   - `/api/stores/{store_id}/money/supplier-payments` (GET, POST)

6. **Gateway Routing:**
   - Gateway router `procurement-router` (priority 85) directing:
     - `/api/stores/{id}/(procurement|buying|money/supplier-dues|money/supplier-payments)(/.*)?$`
     to `http://procurement:8009`.

---

## 3. Step-by-Step Execution Sequence

1. **Database Migration (`ops/platform-migrations/022_procurement_schema_and_roles.sql`):**
   - Create schema `procurement`.
   - Create role `svc_procurement`.
   - Move 8 tables to `procurement`.
   - Create `procurement.outbox` table and indexes.
   - Publish views `procurement.v_receipts` and `procurement.v_supplier_dues`.
   - Publish backward-compatible views `core.v_receipts` and `core.v_supplier_dues`.
   - Configure permissions, search paths, and RLS policies.
   - Apply migration via `DATABASE_ADMIN_URL`.

2. **Environment & Connection Pooling:**
   - Update `.env` to include `DATABASE_PROCUREMENT_URL`.
   - Update `packages/cartpilot_common/cartpilot_common/db.py` and `backend/core/db.py` to route `CP_SERVICE=procurement` to `svc_procurement`.

3. **Workers Outbox Dispatcher Integration:**
   - Update `services/workers/config.py` to add `database_procurement_url`.
   - Update `services/workers/dispatcher.py` to include `procurement` schema in lag calculation and outbox dispatch loops.

4. **Build Standalone Procurement Microservice (`services/procurement/`):**
   - `pyproject.toml`
   - `README.md`
   - `app/config.py`
   - `app/service.py` (decoupled PO, GRN receipt, and supplier returns emitting outbox events)
   - `app/routes_procurement.py` (suppliers, supplier catalog, POs, issue, receive, batches)
   - `app/routes_buying.py` (shopping list, deliveries, suppliers summary, supplier returns)
   - `app/routes_supplier_dues.py` (supplier dues calculation and supplier payments)
   - `app/internal_api.py` (`POST /internal/purchase-orders`)
   - `app/main.py` (FastAPI app, healthz/readyz, routers, CORS handled at gateway)

5. **Core Shims & Unmounting:**
   - Create `services/core/app/clients/procurement_client.py` for Ops Agent.
   - Unmount `platform_procurement_router` and `storeapp_buying_router` from `services/core/app/main.py`.
   - Unmount or forward supplier dues/payments routes from `services/core/app/storeapp/money.py`.

6. **Control Plane, Docker & Gateway:**
   - Register `procurement` (port 8009) in `entrypoint.py`.
   - Add `procurement` service to `docker-compose.yml`.
   - Add `procurement-svc` and `procurement-router` to `gateway/dynamic/routes.yml`.
   - Update `bootstrap.sh` (port 8009, readiness check, outbox lag).
   - Validate gateway routes with `gateway/check_routes.py` (100% matched).

7. **Verification & Testing (`scratch/test_procurement_service.py`):**
   - Verify `svc_procurement` role, search path, schema isolation.
   - Verify table relocation and contract views `v_receipts`, `v_supplier_dues`.
   - Verify supplier management and supplier product mapping.
   - Verify PO creation, PO issue, and internal draft PO API.
   - Verify GRN receipt and emission of `procurement.goods_received`.
   - Verify worker ingestion into Inventory (stock movement) and Catalog (cost update).
   - Verify supplier returns and emission of `procurement.supplier_return_recorded`.
   - Verify supplier dues calculation and supplier payments recording.
   - Verify `/healthz` and `/readyz` probes.

8. **Reporting & Stop:**
   - Compile and syntax checks (`python3 -m compileall`, `npm run check`).
   - Write `docs/specs/progress/svc-c3-REPORT.md`.
   - Update `docs/specs/progress/SERVICES_STATUS.md`.
   - Stop and wait for owner OK.
