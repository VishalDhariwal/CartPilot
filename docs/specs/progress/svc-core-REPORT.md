# Track 5: Store Core Microservice Migration Report

**Date:** 2026-10-25  
**Service:** `core` (`services/core/`)  
**Port:** `8002`  
**Container Role:** `svc_core`  
**Single Docker Image:** `cartpilot:${CP_IMAGE_TAG:-dev}` via root [`entrypoint.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/entrypoint.py)  
**Status:** **COMPLETED & VERIFIED**  

---

## 1. Executive Summary

Track 5 successfully transitioned the entire core store retail and business operations out of the monolith into the dedicated `services/core/` microservice running on port 8002 under the dedicated database role `svc_core`.

The monolith container has been stripped of all store-side and customer-side retail routes by default (retaining only legacy single-merchant demo endpoints when explicitly started with `--with-legacy`).

### Core Architectural Guarantees Achieved:
1. **Single Unified Core Service:** Per Spec 16 §11 Track 5 & §12, all interdependent store retail domains—catalog, inventory, POS, orders, procurement, money, approvals, staff activity, and ops agent—remain co-located within `services/core` to avoid distributed sagas.
2. **Transaction Integrity Invariant:**
   - Cashier counter sale + stock deduction execute in a single atomic SQL transaction.
   - Customer/store order placement + reservation hold execute in a single atomic transaction.
   - Goods receipt note (GRN) + stock addition execute in a single atomic transaction.
   - Outbox events (`core.outbox`) are committed atomically within the business transaction.
3. **Database Privilege & Schema Boundary Enforcement:**
   - Role `svc_core` has full read/write privileges on `core.*` and `EXECUTE` on `sec.*`.
   - Role `svc_core` reads cross-schema metadata strictly through published contract views: `identity.v_store_profile`, `identity.v_public_stores`, and `identity.v_staff_names`.
   - Direct table reads/writes on `identity.*` or `market.*` are blocked by PostgreSQL security privileges (`InsufficientPrivilege`).
4. **Gateway Dynamic Routing:**
   - Priority 80: `^/api/stores/[^/]+/.*` -> `core-svc` (`http://core:8002`).
   - Priority 80: `/api/orders*` & `/api/push*` -> `core-svc` (`http://core:8002`).
   - Priority 60: `/webhook*` & `/api/payments/webhook*` -> `core-svc` (`http://core:8002`).
   - Higher priority routers (`/ask` at 95, store lifecycle at 95, order ratings at 85) seamlessly take precedence.
5. **Monolith Unmounting & Backward Compatibility:**
   - Store Core routers are unmounted by default in `backend/main.py`.
   - Guarded behind `ENABLE_MONOLITH_CORE_FALLBACK=1` for backward compatibility and `--monolith` rollback.
6. **Import Linter Contracts:**
   - `.importlinter` configuration enforces strict boundaries: `services/core` cannot import `services/identity`, `services/market`, or `services/copilot`.

---

## 2. Directory Structure & Files Created

```
services/core/
├── pyproject.toml               # Package definition (v0.1.0)
├── README.md                    # Architecture & API documentation
├── migrations/
│   └── .gitkeep                 # Service migrations directory
└── app/
    ├── __init__.py
    ├── config.py                # Pydantic v2 BaseSettings (PORT=8002, svc_core, DB pools)
    └── main.py                  # FastAPI app mounting all 17 Store Core routers with /healthz & /readyz
```

### Infrastructure & Configuration Updates:
- **`backend/core/db.py`**:
  - Enhanced connection pool logic to dynamically select `svc_core` when running as the Core service (`CP_SERVICE=core` or `CP_SERVICE_ROLE=svc_core`).
- **`backend/main.py`**:
  - Unmounted Store Core routers by default from the monolith; guarded by `ENABLE_MONOLITH_CORE_FALLBACK=1`.
- **`gateway/dynamic/routes.yml`**:
  - Added `core-stores-router` (priority 80), `core-orders-router` (priority 80), `core-push-router` (priority 80), and `core-webhook-router` (priority 60) routing to `core-svc` (`http://core:8002`).
- **`gateway/check_routes.py`**:
  - Upgraded to support `PathRegexp` and recursively extract route paths across all microservices (168 routes total, 0 uncovered).
- **`docker-compose.yml`**:
  - Added container `core` (:8002) running `CP_SERVICE=core` under `cartpilot:${CP_IMAGE_TAG:-dev}`.
  - Added `core` healthcheck dependency to `gateway`.
- **`bootstrap.sh`**:
  - Updated `cmd_up` to boot `core`.
  - Updated `cmd_status` to probe Store Core Service readiness at `http://localhost:8002/readyz`.
- **`.importlinter`**:
  - Added contract rules forbidding cross-service imports.

---

## 3. Verification Suite Results

### 3.1 Standalone 12-Assertion Test Suite
Executed via isolated runner `scratch/test_core_service.py` against `services.core.app.main:app`:
- ✅ **Assertion 1: Liveness Probe (`GET /healthz`)** -> 200 `{"status": "ok", "service": "core"}`
- ✅ **Assertion 2: Readiness Probe (`GET /readyz`)** -> 200 `{"ok": True, "service": "core", "role": "svc_core", "product_count": 455, "store_count": 5}`
- ✅ **Assertion 3: Database Privilege & Schema Boundary Isolation** -> Direct reads on `identity.stores` and `identity.users` fail with `InsufficientPrivilege` under `svc_core` while `core.products` and `identity.v_store_profile` succeed.
- ✅ **Assertion 4: Catalog Operations (`GET /api/stores/{id}/products`)** -> 200 (Active catalog products returned under verified store context).
- ✅ **Assertion 5: Inventory & Stock Management (`GET /api/stores/{id}/inventory/stock`)** -> 200 (Stock levels with on-hand, reserved, available).
- ✅ **Assertion 6: Point of Sale (POS) Operations (`GET /api/stores/{id}/pos/config`)** -> 200 (Cashier config returned).
- ✅ **Assertion 7: Store Orders Management (`GET /api/stores/{id}/orders/inbox-summary`)** -> 200 (Order counts by lifecycle stage).
- ✅ **Assertion 8: Buying & Restock Recommendations (`GET /api/stores/{id}/buying/shopping-list`)** -> 200 (Restock recommendations).
- ✅ **Assertion 9: Money Management & Day Close (`GET /api/stores/{id}/money/day-close`)** -> 200 (Day close reconciliation status).
- ✅ **Assertion 10: Store Approvals Workflow (`GET /api/stores/{id}/approvals`)** -> 200 (Pending approvals listed).
- ✅ **Assertion 11: Today Operations Dashboard (`GET /api/stores/{id}/today`)** -> 200 (Daily store KPIs and alerts).
- ✅ **Assertion 12: Multi-Schema Transactional Outbox Emission (`core.outbox`)** -> Atomically writes outbox events with aggregate metadata.

**Results: 12 PASSED, 0 FAILED (100% Pass Rate).**

### 3.2 Standard System Verifications
- `python3 -m compileall backend/ services/ packages/ -q`: **PASSED** (0 errors).
- `npm --prefix cartpilot-merchant run check` (`tsc --noEmit`): **PASSED** (0 errors).
- `./bootstrap.sh doctor`: **PASSED** (Environment valid, 29 GB disk, Python 3.14, Node 24).
- `./bootstrap.sh status`: **PASSED** (Identity :8001, Store Core :8002, Marketplace :8003, Copilot :8004, Outbox lag by schema, Worker heartbeats).
- `gateway/check_routes.py`: **PASSED** (All 168 distinct FastAPI routes accounted for across dynamic routers).

---

## 4. Rollback Plan

If any issue arises with the Store Core microservice:
1. **Fallback in Monolith:** Set `ENABLE_MONOLITH_CORE_FALLBACK=1` in the monolith environment. The monolith will re-mount all Store Core routers.
2. **Gateway Reroute:** In `gateway/dynamic/routes.yml`, comment out `core-stores-router`, `core-orders-router`, `core-push-router`, and `core-webhook-router`. Traefik catch-all router will send traffic to `monolith-svc`.
3. **Control Plane Rollback:** Run `./bootstrap.sh up --monolith` to revert to full monolith mode.
