# Track C4: Orders Microservice Plan

**Service:** Orders Microservice (`orders`)  
**Port:** `8008`  
**Database Role:** `svc_orders`  
**Database Schema:** `orders`  
**Date:** 2026-10-26  
**Spec Reference:** Spec 17 (§2.1, §4.1, §4.2, §4.3, §4.5, §5, §6, Track C4)  
**Status:** **IN PROGRESS**

---

## 1. Overview & Objectives

Track C4 extracts the Orders domain from `core` into an independent, sovereign Orders microservice running on port `8008` under dedicated non-superuser PostgreSQL role `svc_orders`.

The Orders service owns:
- Customer order lifecycle (placement, authoritative pricing, payments, tracking, cancellations).
- Merchant store order operations (inbox summary, order live board, picking, packing, handover with 6-digit pickup verification, delivery dispatch).
- Customer problem/issue reporting (`order_issues`).
- Payment provider webhooks (`processed_webhooks`) with durable deduplication.
- Synchronous reservation protocol ownership (Spec 17 §4.2) interacting with Inventory (:8006).
- State machine event emissions (`orders.order_status_changed`, `order.changed`, `order.placed`) triggering inventory conversions, hold releases, and merchant push notifications.

---

## 2. Database Schema & Tables

### 2.1 Schema & Role
- **Schema:** `orders`
- **Role:** `svc_orders` (`NOSUPERUSER`, `NOBYPASSRLS`)
- **Default Search Path:** `orders, catalog, inventory, core, identity, market, copilot, platform, sec, public`

### 2.2 Relocated Tables (from `core` to `orders`)
1. `orders.orders` (online and scheduled orders, fulfillment mode, status, financial totals, pickup code)
2. `orders.order_items` (order lines, product snapshots, quantities, unit prices, tax breakdown)
3. `orders.order_events` (immutable state transition audit log)
4. `orders.order_issues` (customer problem reports, photo proofs, resolution workflow)
5. `orders.processed_webhooks` (payment webhook deduplication table)
6. `orders.outbox` (dedicated outbox table and index)
- Relocated sequence: `orders.order_events_id_seq`

### 2.3 Published Contract Views
- **`orders.v_orders`**: Store Ops, Copilot, and Inventory read-only view of orders (id, store_id, tenant_id, customer_id, channel, fulfillment, status, total_paise, subtotal_paise, delivery_fee_paise, discount_paise, created_at, updated_at, slot_start, slot_end, payment_method, customer_name, customer_phone).
- **`orders.v_order_lines`**: Store Ops, Copilot, and Inventory read-only view of order items (id, order_id, store_id, tenant_id, product_id, name_snapshot, qty, unit_price_paise, line_total_paise, tax_paise, price_unit_qty, pack_label, cost_paise, cost_unit_qty, created_at).
- Backward-compatible views in `core`: `core.v_orders`, `core.v_order_lines`.

### 2.4 Cross-Schema Grants
- `svc_orders` receives `SELECT` on:
  - `identity.v_store_profile`, `identity.v_public_stores`, `identity.v_staff_names`, `identity.customers`, `identity.customer_addresses`
  - `catalog.v_store_prices`, `catalog.v_items`
  - `inventory.v_stock_levels`
  - Execute on `sec` functions.
- `svc_core` and `cartpilot_copilot` receive `SELECT` on `orders.v_orders`, `orders.v_order_lines`, and underlying tables for analytics.

---

## 3. Reservation Protocol & Event Invariant Compliance (Spec 17 §4.2 & §4.3)

1. **Order Placement (Synchronous):**
   - Authoritative pricing and active listing checks read from `catalog.v_store_prices`.
   - Calls `inventory_client.reserve` (`POST http://inventory:8006/internal/reservations`) with `hold_until = now + ttl`.
   - On `409 Conflict`, aborts immediately without writing to `orders`.
   - On `200 OK`, inserts order + items + event in a single transaction.
2. **Order Confirmation:**
   - On `CONFIRMED`, calls `inventory_client.hold` (`POST /internal/reservations/{order_id}/hold`) with `hold_until: null` (open-ended).
   - Emits `orders.order_status_changed` and `order.status_changed`.
3. **Dispatch & Completion:**
   - On `OUT_FOR_DELIVERY` or `COMPLETED`, emits `orders.order_status_changed`.
   - `worker-inventory-consumer` converts holds to `SALE_ONLINE` movements.
4. **Cancellation / Expiry:**
   - On `CANCELLED` or `EXPIRED`, emits `orders.order_status_changed`.
   - `worker-inventory-consumer` releases holds or records `RETURN` movements if cancelled post-dispatch.
5. **Sweeper Expiry Handling:**
   - When Inventory sweeper emits `reservation.expired {order_id}`, Orders transitions still-pending orders to `EXPIRED`.

---

## 4. Endpoints & Gateway Routing

Port: **`8008`**

### 4.1 Endpoints Moved to Orders
- Customer Orders:
  - `POST /api/orders` (place order)
  - `GET /api/orders` (customer order history)
  - `GET /api/orders/{id}` (track order)
  - `POST /api/orders/{id}/cancel` (customer cancel)
  - `POST /api/orders/{id}/pay` (initiate payment)
  - `POST /api/orders/{id}/verify-payment` (verify signature)
  - `POST /api/orders/{id}/issues` (report issue)
  - `GET /api/orders/{id}/issues` (view issues)
- Store Orders:
  - `GET /api/stores/{store_id}/orders/inbox-summary` (alert counts)
  - `GET /api/stores/{store_id}/orders` (orders board)
  - `GET /api/stores/{store_id}/orders/{order_id}` (order details)
  - `POST /api/stores/{store_id}/orders/{order_id}/transition` (state machine)
  - `POST /api/stores/{store_id}/orders/{order_id}/cancel` (store cancel)
- Store Order Issues:
  - `GET /api/stores/{store_id}/issues` (list reported issues)
  - `PATCH /api/stores/{store_id}/issues/{issue_id}` (update resolution)
- Webhooks:
  - `POST /webhook/razorpay` and `POST /api/payments/webhook` (idempotent via `processed_webhooks`)
- Health Probes:
  - `GET /healthz`
  - `GET /readyz`

### 4.2 Gateway Routing (`gateway/dynamic/routes.yml`)
- Service: `orders-svc` (`http://orders:8008`)
- Routers:
  - `orders-stores-router` (priority 85): `PathRegexp('^/api/stores/[^/]+/(orders|issues)(/.*)?$')`
  - `orders-customer-router` (priority 80): `PathPrefix('/api/orders')` (while `market-ratings-router` at priority 85 handles `/api/orders/[^/]+/rat(e|ing)`)
  - `orders-webhook-router` (priority 60): `PathPrefix('/webhook') || PathPrefix('/api/payments/webhook')`

---

## 5. Verification Checklist

1. [x] Role `svc_orders` and schema `orders` created.
2. [x] 5 tables + outbox relocated to `orders`.
3. [x] Sequence `order_events_id_seq` relocated to `orders`.
4. [x] Contract views `orders.v_orders` and `orders.v_order_lines` published and accessible.
5. [x] `orders` service built in `services/orders/` with clean decoupling and zero CORS.
6. [x] Customer order placement using authoritative pricing from `catalog.v_store_prices` and atomic reservation via Inventory.
7. [x] Pickup verification code required and validated on order completion.
8. [x] Event emission on status transitions consumed by Inventory and Notifier.
9. [x] Gateway routes validated with `gateway/check_routes.py` (100% matched).
10. [x] Control plane configured (`entrypoint.py`, `docker-compose.yml`, `bootstrap.sh`).
11. [x] Comprehensive test suite in `scratch/test_orders_service.py` passes all checks.
12. [x] Final report `svc-c4-REPORT.md` written and `SERVICES_STATUS.md` updated.
