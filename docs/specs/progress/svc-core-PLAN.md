# Track 5: Store Core Microservice (`services/core/`) Implementation Plan

**Date:** 2026-10-25  
**Service:** `core` (`services/core/`)  
**Port:** `8002`  
**Container Role:** `svc_core`  
**Single Docker Image:** `cartpilot:${CP_IMAGE_TAG:-dev}` via root [`Dockerfile`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/Dockerfile) and [`entrypoint.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/entrypoint.py)  
**Parent Specification:** [`docs/specs/16_SERVICES_ARCHITECTURE_PLAN.md`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docs/specs/16_SERVICES_ARCHITECTURE_PLAN.md) §2.1, §2.2, §3.3, §4.1, §11 Track 5  

---

## 1. Objectives & Architectural Requirements

Track 5 transitions all remaining store business logic from the monolith into the dedicated `services/core/` microservice running on port 8002 under the dedicated database role `svc_core`:

1. **Move as One Unified Core Service (Spec 16 §11 Track 5 & §12):**
   - Catalog & SKUs (`platform_catalog_router`)
   - Inventory & Stock levels (`platform_inventory_router`)
   - Point of Sale & Returns (`platform_pos_router`)
   - Store Orders (`platform_store_orders_router`)
   - Customer Order Placement (`platform_customer_orders_router`)
   - Procurement & Supplier buying (`platform_procurement_router`)
   - Operations Agent (`platform_ops_agent_router`)
   - Today Dashboard (`storeapp_today_router`)
   - Money & Day Closing (`storeapp_money_router`)
   - Stock counts & management (`storeapp_stock_router`)
   - Buying & Reorder recommendations (`storeapp_buying_router`)
   - Approvals (`storeapp_approvals_router`)
   - Staff Activity Log (`storeapp_staff_router`)
   - Issues & Resolution (`storeapp_issues_ratings_router`)
   - Web Push Subscriptions (`storeapp_push_router`)
   - Export utilities (`storeapp_export_router`)
   - Inventory Ledger (`storeapp_ledger_router`)
   - Payments webhook (`routes_webhook.router`)

2. **Transaction Integrity Invariant (Correctness Requirement):**
   - Single atomic transactions for sale + stock deduction, order + reservation hold, and goods receipt + stock increment are preserved identically inside Core.
   - Outbox events emitted atomically within the same database transaction.

3. **Database Privilege & Schema Isolation:**
   - Role `svc_core` has full read/write on schema `core.*` and `EXECUTE` on schema `sec.*`.
   - Role `svc_core` has read-only access to published contract views: `identity.v_store_profile`, `identity.v_public_stores`, and `identity.v_staff_names`.
   - Direct cross-schema table access (e.g. `identity.stores`, `identity.users`) is strictly forbidden and blocked by PostgreSQL permissions.

4. **Gateway Dynamic Routing:**
   - Priority 80: `^/api/stores/[^/]+/.*` -> `core-svc` (`http://core:8002`) (excluding higher priority `/ask`, `/members`, `/go-live`, `/pause`, `/resume`).
   - Priority 80: `/api/orders*` & `/api/push*` -> `core-svc` (`http://core:8002`) (excluding higher priority `/rate`, `/rating`).
   - Priority 60: `/webhook` & `/api/payments/webhook*` -> `core-svc` (`http://core:8002`).

5. **Monolith Unmounting & Fallback:**
   - In `backend/main.py`, Store Core routers unmounted by default from monolith mode, leaving monolith with legacy routes.
   - Guarded by `ENABLE_MONOLITH_CORE_FALLBACK=1` for backward compatibility and `--monolith` rollback.

6. **Import Linter Contracts:**
   - `.importlinter` configuration created to enforce that `services/core` cannot import `services/market`, `services/identity`, or `services/copilot`.

---

## 2. Work Breakdown & Implementation Steps

### Phase 1: Package Creation (`services/core/`)
- Create `services/core/pyproject.toml` (package definition `cartpilot-svc-core` v0.1.0).
- Create `services/core/README.md` (architecture, port 8002, contracts).
- Create `services/core/migrations/.gitkeep` (service migrations directory).
- Create `services/core/app/config.py` (Pydantic BaseSettings for Core service).
- Create `services/core/app/main.py` (FastAPI app mounting all 17 Core routers, `/healthz`, `/readyz`, structured JSON access logging).

### Phase 2: Gateway & Compose Integration
- Update `gateway/dynamic/routes.yml` to define:
  - `core-stores-router` (priority 80)
  - `core-orders-router` (priority 80)
  - `core-push-router` (priority 80)
  - `core-webhook-router` (priority 60)
  - Upstream `core-svc` -> `http://core:8002`
- Update `docker-compose.yml` to add container `core` and include in `gateway` `depends_on`.
- Update `gateway/check_routes.py` to validate Core routing coverage.

### Phase 3: Monolith Unmounting
- Update `backend/main.py` to guard Core routers with `ENABLE_MONOLITH_CORE_FALLBACK=1`.

### Phase 4: Import Linter Configuration
- Create `.importlinter` specifying boundary contracts.

### Phase 5: Verification & Testing
- Create standalone test runner `scratch/test_core_service.py` with 12 assertions covering all Core domains and isolation guarantees.
- Run `python3 -m compileall backend/ services/ packages/ -q`.
- Run `npm --prefix cartpilot-merchant run check`.
- Run `./bootstrap.sh doctor` & `./bootstrap.sh status`.
- Run `python3 gateway/check_routes.py`.

### Phase 6: Reporting & Completion
- Update `docs/specs/progress/SERVICES_STATUS.md`.
- Generate `docs/specs/progress/svc-core-REPORT.md`.
- Wait for user confirmation.
