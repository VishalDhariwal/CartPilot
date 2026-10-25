# CartPilot Inventory Microservice (`services/inventory`)

**Port:** `8006`  
**Role:** `svc_inventory`  
**Schema:** `inventory`  
**Spec Reference:** Spec 17 Track C1 ([17_SPLIT_STORE_CORE_PLAN.md](../../docs/specs/17_SPLIT_STORE_CORE_PLAN.md))

## Overview
The Inventory microservice is **THE SOVEREIGN & SOLE WRITER OF STOCK** (`record_movement`) and availability computation.
All other services interact with stock synchronously only for online reservations, and via asynchronous events for sales, returns, receipts, and count fixes.

## Responsibilities & Owns
- **Tables (Schema `inventory`):**
  - `stock_levels`
  - `stock_movements` (SHA-256 hash-chained immutable ledger)
  - `store_chain_heads`
  - `reservations`
  - `batches`
  - `count_sessions`
  - `count_lines`
  - `reconciliation_runs`
  - `sellable_rules` (local mirror eliminating joins to catalog tables during reserve)
  - `outbox`
- **Published Contract Views:**
  - `inventory.v_stock_levels`
  - `inventory.v_movements`
- **Internal Synchronous Reservation Protocol:**
  - `POST /internal/reservations`: All-or-nothing stock reservation (2s timeout, idempotent by `order_id`)
  - `POST /internal/reservations/{order_id}/hold`: Extends or makes hold open-ended
  - `POST /internal/reservations/{order_id}/release`: Releases active holds
  - `GET /internal/availability`: Returns availability state and quantities
- **Background Sweeper:**
  - 30-second hold expiration sweeper releasing expired reservations and emitting `reservation.expired`
- **Client Endpoints:**
  - `/api/stores/{store_id}/inventory/*`
  - `/api/stores/{store_id}/stock/overview`
  - `/api/stores/{store_id}/stock/fix`
  - `/api/stores/{store_id}/stock/movements/{product_id}`
  - `/api/stores/{store_id}/stock/batches/{product_id}`
  - `/api/stores/{store_id}/stock/ledger`
  - `/api/stores/{store_id}/counts/*`
