# Track C5: POS Microservice Implementation Plan

**Service:** POS Microservice (`pos`)  
**Target Port:** `8007`  
**Database Role:** `svc_pos`  
**Database Schema:** `pos`  
**Date:** 2026-10-26  
**Spec Reference:** Spec 17 (§2.1, §3.1, §4.3, §4.5, §4.6, §5, §6, Track C5)

---

## 1. Objectives & Scope

Track C5 extracts the Point of Sale (POS) domain out of `services/core` into an independent, sovereign POS microservice running on port `8007` under dedicated non-superuser credentials (`svc_pos`).

### Scope of POS Microservice:
1. **Catalog & Pricing Integration:** Reads current live prices, tax rates, pack options, and cost snapshots authoritatively from `catalog.v_store_prices`. For offline bills, validates historical prices against `catalog.v_price_history` at `sold_at`.
2. **Counter Sales & Quotes:** Fast bill quoting, live sales with exact total validation, and offline bill sync with durable `client_txn_id` idempotency.
3. **Decoupled Stock Writes (Spec 17 §4.3):** POS transactions do not write directly to inventory stock tables. Instead, POS emits `pos.sale_recorded` and `pos.return_recorded` into `pos.outbox`. The Inventory consumer asynchronously records `SALE_POS`, `RETURN`, and `DAMAGE` stock movements.
4. **Counter Approvals Ownership (Spec 17 §4.6):** Relocates `approval_requests` (discount over limit, cancel bill, return, price override) into `pos` schema. Counter endpoints (`/api/stores/{store_id}/approvals/requests*`) and internal APIs (`GET /internal/approvals/pending`, `POST /internal/approvals/{id}/decide`) for Store Ops approvals bell aggregation.
5. **Returns & Voids:** Item-level returns and 24-hour bill voids with cash/UPI/card refunds and optional restocking.
6. **Held Bills:** Counter bill hold and resume workflow for interrupted customer checkout.

---

## 2. Database Architecture & Schema Isolation

### 2.1 Database Relocation & Role Creation (`024_pos_schema_and_roles.sql`)
- **Schema:** `pos`
- **Role:** `svc_pos` (`NOSUPERUSER`, `NOBYPASSRLS`) with password authentication.
- **Search Path:** `pos, catalog, inventory, core, identity, platform, sec, public`
- **5 Tables Relocated from `core` to `pos`:**
  1. `pos.pos_sales` (counter bills, totals, payments, review flags)
  2. `pos.pos_sale_items` (bill line items, quantities, unit prices, discounts, tax, cost snapshots)
  3. `pos.pos_returns` (return transactions, refund amounts, refund modes, reasons)
  4. `pos.pos_return_items` (returned quantities, line item references, refund shares)
  5. `pos.approval_requests` (counter approvals: discount, cancel bill, return, price override)
  6. `pos.outbox` (dedicated outbox table and index)
- **RLS Configuration:**
  - Enabled and forced on all relocated tables with `_service_isolation` policies for `svc_pos, svc_monolith, svc_core, cartpilot_app, cp_system`.
- **Cross-Schema Grants:**
  - `USAGE` on schemas `core`, `identity`, `catalog`, `inventory`.
  - `SELECT` on contract views:
    - `catalog.v_store_prices` (live checkout pricing, pack options, cost snapshots)
    - `catalog.v_price_history` (offline bill price validation)
    - `catalog.v_items` (product details and units)
    - `inventory.v_stock_levels` (stock shown on POS counter screen)
    - `identity.v_public_stores`, `identity.v_store_profile`, `identity.v_staff_names`.
- **Copilot Schema Grants:**
  - Granted `USAGE` on schema `pos` and `SELECT` on all tables in `pos` to `cartpilot_copilot` and `cartpilot_copilot_owner` for analytics views.

### 2.2 Published Contract Views
- **`pos.v_sales`**: Counter bills (`id, store_id, tenant_id, client_txn_id, total_paise, subtotal_paise, discount_paise, tax_paise, payment_mode, status, needs_review, review_reason, cashier_user_id, order_id, sold_at, created_at, updated_at`).
- **`pos.v_sale_lines`**: Counter bill line items (`id, pos_sale_id, store_id, tenant_id, product_id, line_no, qty, unit_price_paise, line_total_paise, discount_paise, tax_paise, cost_paise, cost_unit_qty, price_unit_qty, entered_as, requested_amount_paise`).
- **`pos.v_returns`**: Returns and voids (`id, store_id, tenant_id, pos_sale_id, kind, reason, refund_paise, refund_mode, restock, client_txn_id, created_by, created_at`).
- **Backward-Compatible Views:** Published `core.v_sales`, `core.v_sale_lines`, and `core.v_returns` in schema `core`.

---

## 3. Standalone Microservice Design (`services/pos/`)

### 3.1 Project Structure
```
services/pos/
├── pyproject.toml
├── README.md
└── app/
    ├── __init__.py
    ├── config.py             # Settings, port 8007, role svc_pos, OUTBOX_SCHEMA="pos"
    ├── main.py               # FastAPI app, healthz/readyz probes, logging middleware
    ├── service.py            # Pricing calculations, sale creation, returns, offline sync
    ├── routes_pos.py         # /api/stores/{store_id}/pos/*
    ├── routes_approvals.py   # /api/stores/{store_id}/approvals/requests*
    └── internal_api.py       # /internal/approvals/pending & /internal/approvals/{id}/decide
```

### 3.2 Endpoints Moved & Established
1. **POS Operational Endpoints (`/api/stores/{store_id}/pos/*`):**
   - `GET /lookup`: Real-time barcode / text search from `catalog.v_store_prices` and stock from `inventory.v_stock_levels`.
   - `GET /config`: Store currency, UPI VPA, max offline days, staff permissions.
   - `GET /top-items`: Fast-pick items for counter grid.
   - `POST /quote`: Pre-checkout bill total calculation, discounts, and tax breakdown.
   - `POST /sales`: Finalize bill, emit `pos.sale_recorded` into `pos.outbox`.
   - `GET /sales`: List recent counter sales with filter options.
   - `POST /sales/{sale_id}/review`: Mark flagged offline bill as reviewed.
   - `POST /sales/{sale_id}/returns`: Process return or void, emit `pos.return_recorded`.
   - `GET/POST/DELETE /held-bills*`: Held bills management for paused checkouts.
   - `POST /sync`: Bulk offline sales sync with conflict reporting and review flagging.
2. **Counter Approvals Endpoints (`/api/stores/{store_id}/approvals/requests*`):**
   - `POST /requests`: Cashier requests manager approval for discount, cancel bill, return, price override.
   - `GET /requests/{id}`: Poll approval request status.
   - `POST /requests/{id}/decide`: Manager approves/rejects request with audit logging.
3. **Internal API (`/internal/approvals/*`):**
   - `GET /internal/approvals/pending`: Store Ops Approvals bell calls POS to aggregate pending counter approval requests.
   - `POST /internal/approvals/{id}/decide`: Store Ops forwards decision to POS.

---

## 4. Integration & Decoupled Workers

1. **Inventory Consumer (`services/workers/inventory_consumer.py`):**
   - Consumes `pos.sale_recorded` to write authoritative `SALE_POS` stock movements.
   - Consumes `pos.return_recorded` to write authoritative `RETURN` (and `DAMAGE`) stock movements.
2. **Worker Dispatcher (`services/workers/dispatcher.py`):**
   - Adds `pos` to polled outbox schemas and `lag_by_schema`.
   - Updates `services/workers/config.py` with `database_pos_url`.

---

## 5. Gateway Dynamic Routing & Control Plane

1. **Traefik Dynamic Routing (`gateway/dynamic/routes.yml`):**
   - Service: `pos-svc` (`http://pos:8007`).
   - Router: `pos-router` (priority 85) matching:
     - `/api/stores/{store_id}/pos*`
     - `/api/stores/{store_id}/approvals/requests*`
2. **Core Microservice Cleanup:**
   - Unmount `storeapp_pos_router` from `services/core/app/main.py`.
   - In `services/core/app/storeapp/approvals.py`, update `list_approvals` to fetch pending approval requests via `pos_client.get_pending_approvals` or `pos.approval_requests` view/query.
3. **Control Plane (`entrypoint.py`, `docker-compose.yml`, `bootstrap.sh`):**
   - Register `pos` (port 8007, kind `web`) in `entrypoint.py`.
   - Add `pos` container to `docker-compose.yml`.
   - Update `bootstrap.sh` to monitor port 8007, readiness probe, and `pos.outbox` lag.

---

## 6. Verification Checklist (12 Checks in `scratch/test_pos_service.py`)

- [ ] **Check 1:** `svc_pos` role authentication, search path (`pos, ...`), and schema isolation.
- [ ] **Check 2:** Verify 5 tables and `pos.outbox` relocated into schema `pos`.
- [ ] **Check 3:** Published contract views `pos.v_sales`, `pos.v_sale_lines`, `pos.v_returns` and backward-compatible `core.v_*`.
- [ ] **Check 4:** Counter quote calculation (`_price_bill`) with authoritative prices, discounts, and tax breakdown.
- [ ] **Check 5:** Live counter sale with exact total match and `pos.sale_recorded` outbox event emission.
- [ ] **Check 6:** Counter sale idempotency on `client_txn_id`.
- [ ] **Check 7:** Event-driven stock deduction: Inventory worker consumer ingests `pos.sale_recorded` and creates `SALE_POS` movement.
- [ ] **Check 8:** Offline sale sync with `v_price_history` validation at `sold_at`.
- [ ] **Check 9:** Staff discount approval workflow (`approval_requests` creation, manager decision, and consumption on sale).
- [ ] **Check 10:** Item return and bill void with `pos.return_recorded` emission and inventory restock movement.
- [ ] **Check 11:** Held bills lifecycle (save, list, delete).
- [ ] **Check 12:** FastAPI app probes (`/healthz`, `/readyz`) and outbox lag by schema.
