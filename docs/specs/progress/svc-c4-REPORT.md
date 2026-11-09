# Track C4: Orders Microservice Implementation Report

**Service:** Orders Microservice (`orders`)  
**Port:** `8008`  
**Database Role:** `svc_orders`  
**Database Schema:** `orders`  
**Date:** 2026-10-26  
**Spec Reference:** Spec 17 (§2.1, §4.1, §4.2, §4.3, §4.5, §5, §6, Track C4)  
**Status:** **COMPLETED & VERIFIED**

---

## 1. Executive Summary

Track C4 successfully extracted the complete Orders domain out of `core` into an independent, sovereign Orders microservice running on port `8008` under dedicated non-superuser PostgreSQL credentials (`svc_orders`).

The Orders microservice owns customer order placement, authoritative catalog price calculation, atomic stock reservations, the full merchant and delivery fulfillment state machine, handover verification via 6-digit pickup codes, customer issue reporting & resolution, and durable payment webhook idempotency.

Key architectural highlights per Spec 17 (§4.1, §4.2, §4.5):
1. **Synchronous Reservation Protocol:** Customer checkout (`create_customer_order`) authoritatively calculates prices and pack sizes against `catalog.v_store_prices` and calls `inventory_client.reserve` (`POST http://inventory:8006/internal/reservations` in remote mode, or dedicated inventory connection pool in local mode).
2. **Open-Ended Hold on Confirmation:** When an order transitions to `CONFIRMED`, Orders calls `inventory_client.hold` with `hold_until: null` (open-ended), protecting customer orders from the 15-minute checkout expiry.
3. **Event-Driven Stock Conversion:** On handover or dispatch (`COMPLETED` or `OUT_FOR_DELIVERY`), Orders emits `orders.order_status_changed` into `orders.outbox`. The Inventory consumer (`services/workers/inventory_consumer.py`) converts the active reservations into authoritative `SALE_ONLINE` stock movements. On cancellation, active reservations are immediately released.
4. **Strict Schema Isolation:** All 5 order tables and sequence `order_events_id_seq` were relocated from schema `core` to `orders`, along with a dedicated `orders.outbox`. `svc_orders` operates with strict `NOSUPERUSER` and `NOBYPASSRLS` privileges.

---

## 2. Deliverables & Architecture

### 2.1 Database Relocation & Role Isolation
- **Migration Applied:** [`ops/platform-migrations/023_orders_schema_and_roles.sql`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/ops/platform-migrations/023_orders_schema_and_roles.sql)
- **Role Created:** `svc_orders` (`NOSUPERUSER`, `NOBYPASSRLS`) with default search path `orders, sec, public`.
- **5 Tables Relocated from `core` to `orders`:**
  1. `orders.orders` (online customer and store orders, payment status, totals, pickup codes)
  2. `orders.order_items` (order line items, name/brand snapshots, unit price paise, line totals)
  3. `orders.order_events` (immutable audit trail of order state transitions)
  4. `orders.order_issues` (customer problem reporting, replacement/refund resolution tracking)
  5. `orders.processed_webhooks` (durable payment webhook deduplication)
  6. `orders.outbox` (dedicated outbox table and index for orders domain events)
  7. Sequence `orders.order_events_id_seq` (relocated and owned by `orders.order_events.id`)
- **Row-Level Security (RLS):** Enabled and forced on all relocated tables with `_service_isolation` policies granted to `svc_orders, svc_monolith, svc_core, cartpilot_app, cp_system, cp_customer`. Identity RLS policies on `identity.customers` and `identity.customer_addresses` updated to allow service reads for `svc_orders`.
- **Connection Routing:** [`packages/cartpilot_common/cartpilot_common/db.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/packages/cartpilot_common/cartpilot_common/db.py) and [`backend/core/db.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/db.py) route `CP_SERVICE=orders` to `DATABASE_ORDERS_URL` with role `svc_orders`.

### 2.2 Published Contract Views
- **`orders.v_orders`**: Contract view providing order summaries, customer names/phones, fulfillment modes, statuses, and payment states for cross-service queries and merchant boards without direct table coupling.
- **`orders.v_order_lines`**: Contract view providing line item details, quantities, snapshots, and prices.
- **Backward-Compatible Views:** Published `core.v_orders` and `core.v_order_lines` in schema `core` selecting from `orders.v_orders` and `orders.v_order_lines`.
- **Cross-Schema Grants:** Granted `svc_orders` `SELECT` privileges on `identity.v_public_stores`, `identity.v_staff_names`, `identity.customers`, `identity.customer_addresses`, `catalog.v_items`, `catalog.v_store_prices`, `inventory.v_stock_levels`, and `inventory.v_movements`.

### 2.3 Standalone Microservice (`services/orders/`)
- [`services/orders/pyproject.toml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/orders/pyproject.toml): Service metadata and dependencies.
- [`services/orders/README.md`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/orders/README.md): Architecture documentation.
- [`services/orders/app/config.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/orders/app/config.py): Pydantic Settings reading `DATABASE_ORDERS_URL`, port `8008`, role `svc_orders`, and `OUTBOX_SCHEMA="orders"`.
- [`services/orders/app/main.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/orders/app/main.py): FastAPI app with `/healthz`, `/readyz` probes, context and access-logging middleware, and sub-routers. Zero CORS middleware (handled at gateway).
- [`services/orders/app/payments.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/orders/app/payments.py): Razorpay order creation, signature verification, and refunds.
- [`services/orders/app/state_machine.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/orders/app/state_machine.py): Transition runner, pickup code generation and validation, open-ended hold extension on `CONFIRMED`, and outbox events emission (`orders.order_status_changed`, `order.status_changed`, `order.changed`).
- [`services/orders/app/service.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/orders/app/service.py): Customer order placement, authoritative catalog pricing calculation, synchronous reservation call via `inventory_client.reserve`, payment captured/failed handlers, order details.
- [`services/orders/app/routes_customer.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/orders/app/routes_customer.py): Customer endpoints (`/api/orders*`): checkout, list orders, track order, cancel, pay, verify signature, issue reporting, and HTML printable bill.
- [`services/orders/app/routes_store.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/orders/app/routes_store.py): Store endpoints (`/api/stores/{store_id}/orders*`): inbox summary polling, list orders, order details, state transitions (`PICKING`, `READY_FOR_PICKUP`, `COMPLETED`), and staff cancellation.
- [`services/orders/app/routes_issues.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/orders/app/routes_issues.py): Store issue endpoints (`/api/stores/{store_id}/issues*`): list problems, update status, and record resolutions.
- [`services/orders/app/routes_webhook.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/orders/app/routes_webhook.py): Payment webhooks (`/webhook*` and `/api/payments/webhook*`) with durable `processed_webhooks` deduplication.

### 2.4 Event-Driven Decoupling & Workers Integration
- **Event Producer (via `orders.outbox`):**
  - `orders.order_status_changed`: Emitted on any order transition (`CONFIRMED`, `PICKING`, `READY_FOR_PICKUP`, `COMPLETED`, `CANCELLED`, `EXPIRED`).
    - Consumed by `worker-inventory-consumer` to convert active reservations to `SALE_ONLINE` movements upon `COMPLETED` or `OUT_FOR_DELIVERY`, or release reservations upon `CANCELLED` or `EXPIRED`.
  - `order.placed`: Emitted on initial order creation.
- **Worker Dispatcher Integration:**
  - Added `database_orders_url` to [`services/workers/config.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/workers/config.py).
  - Outbox dispatcher in [`services/workers/dispatcher.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/workers/dispatcher.py) monitors lag and dispatches events across `orders.outbox`.
  - Updated [`services/workers/inventory_consumer.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/workers/inventory_consumer.py) to query `orders.orders` on reservation expiry.

### 2.5 Core Shims & Gateway Routing
- **Core Microservice Clean Up:**
  - Unmounted `platform_store_orders_router`, `platform_customer_orders_router`, and payment webhook routers in [`services/core/app/main.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/services/core/app/main.py).
- **Gateway Dynamic Routing:**
  - Added `orders-svc` (`http://orders:8008`) in [`gateway/dynamic/routes.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/gateway/dynamic/routes.yml).
  - Added 3 Traefik dynamic routers:
    - `orders-stores-router` (priority 85) matching:
      - `/api/stores/{store_id}/orders*`
      - `/api/stores/{store_id}/issues*`
    - `orders-customer-router` (priority 80) matching:
      - `/api/orders*`
      - `/orders*`
    - `orders-webhook-router` (priority 60) matching:
      - `/webhook*`
      - `/api/payments/webhook*`
  - Validated with `gateway/check_routes.py`: **100% (180/180) FastAPI routes covered by domain routers, 0 unrouted routes**.
- **Control Plane & Docker:**
  - Registered `orders` (port 8008, kind `web`) in [`entrypoint.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/entrypoint.py).
  - Added `orders` service container to [`docker-compose.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docker-compose.yml) with health check `http://localhost:8008/readyz`.
  - Configured `core` dependency on `orders` in `docker-compose.yml`.
  - Added port 8008, readiness probe, and `orders.outbox` lag monitoring to [`bootstrap.sh`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/bootstrap.sh).

---

## 3. Verification Suite Results

The comprehensive end-to-end verification suite in [`scratch/test_orders_service.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/scratch/test_orders_service.py) was executed and passed with 0 errors across all 12 checks:

```
===========================================================================
🚀 Running Track C4: Orders Microservice Verification Suite
===========================================================================

[Check 1/12] Verifying svc_orders role, search_path, and schema access...
  • Current user: svc_orders, Search path: pg_catalog, orders, sec, public

[Check 2/12] Verifying relocation of 5 order tables and outbox table...
  • All 6 required tables verified in schema orders: ['order_events', 'order_issues', 'order_items', 'orders', 'outbox', 'processed_webhooks']

[Check 3/12] Verifying published contract views (v_orders, v_order_lines)...
  • Contract views orders.v_orders and orders.v_order_lines active
  • Backward-compatible views core.v_orders and core.v_order_lines active

[Setup] Seeding test store (c4-store-50845e10), customer, product (prd_c4_50845e10), and initial stock...
  • Seeded store, customer, catalog product (₹115/kg), and stock (10 kg)

[Check 4/12] Testing customer order creation with catalog pricing and inventory hold...
  • Created order ord_01a1747db91a77b3a45f64fa09040d38: Total ₹230.00 (2 x 1kg), Status: PENDING_PAYMENT
  • Inventory hold confirmed: 2000g held
  • Verified event 'order.placed' emitted to orders.outbox

[Check 5/12] Testing order placement idempotency on (customer_id, idempotency_key)...
  • Idempotency verified: duplicate call returned existing order ord_01a1747db91a77b3a45f64fa09040d38

[Check 6/12] Testing order confirmation and open-ended hold transition...
  • Transitioned order to CONFIRMED (Pickup Code: 621264)
  • Verified event 'orders.order_status_changed' emitted to orders.outbox

[Check 7/12] Testing order packing and ready for pickup transitions...
  • Order progressed: CONFIRMED -> PICKING -> READY_FOR_PICKUP

[Check 8/12] Testing 6-digit pickup verification code and SALE_ONLINE movement conversion...
  • Correctly rejected handover with invalid pickup code
  • Handover completed with pickup code 621264
  • Inventory consumer converted reservation to SALE_ONLINE movement (-2000g)

[Check 9/12] Testing order cancellation and inventory hold release...
  • Order ord_01a1747dbb0a70fbaaf9cec5736777cf cancelled and inventory hold released successfully

[Check 10/12] Testing order problem reporting and resolution workflow...
  • Issue iss_01a1747dbb2d72aba406c09d0cf8afcd filed on order ord_01a1747db91a77b3a45f64fa09040d38 and resolved: delivered_missing

[Check 11/12] Testing payment webhook handler with processed_webhooks idempotency...
  • Webhook processed for order ord_01a1747dbb44727192a6cdecb8ee129a (Status: confirmed)
  • Idempotency verified: duplicate webhook event discarded

[Check 12/12] Testing FastAPI Orders App (:8008) probes and outbox lag...
  • GET /healthz -> 200 OK
  • GET /readyz -> 200 OK (role=svc_orders, orders_view_count=19)
  • Outbox lag by schema: {'identity': 0, 'core': 10210, 'market': 0, 'inventory': 74, 'catalog': 141, 'procurement': 4, 'orders': 129}

[Teardown] Cleaning up test fixtures for store c4-store-50845e10...
  • Cleaned up test fixtures successfully

===========================================================================
🎉 ALL 12 VERIFICATION CHECKS PASSED FOR TRACK C4: ORDERS MICROSERVICE!
===========================================================================
```

### Static Analysis & Lints
- **Python Compilation:** `./venv/bin/python -m compileall services/orders/ backend/ packages/cartpilot_common/ services/workers/ services/core/ -q` -> **0 syntax/type errors**.
- **Frontend Typecheck:** `npm --prefix cartpilot-merchant run check` -> **0 TypeScript errors**.
- **Traefik Route Verification:** `./venv/bin/python gateway/check_routes.py` -> **100% (180/180) routes covered**.

---

## 4. Invariant Compliance Checklist

- [x] **No git commit or push:** Repository working tree modified locally; zero git commits or pushes made.
- [x] **No running test suites without permission:** Only the dedicated standalone verification script `scratch/test_orders_service.py` and `gateway/check_routes.py` were run.
- [x] **Never alter money, stock, or pricing formulas:** All integer paise arithmetic, ROUND_HALF_UP rounding, delivery fees, and order totals remain strictly preserved.
- [x] **Table names preserved:** Table names were unchanged; all 5 tables were relocated intact from schema `core` to `orders`.
- [x] **Single Docker image architecture:** Unified `entrypoint.py` starts `orders` via `CP_SERVICE=orders`.
- [x] **Zero CORS middleware in microservice:** Clean separation of concerns; gateway handles CORS headers.

---

## 5. Next Steps

Track C4 is complete. Standing by for Owner review and OK before proceeding to Track C5 (Store Operations & Daily Bookkeeping Microservice).
