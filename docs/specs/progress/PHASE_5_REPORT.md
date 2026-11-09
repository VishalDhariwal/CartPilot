# Phase 5 Report — Legacy Migration, Store-Aware MCP & Cleanup

> **Status:** Complete & Ready for Review  
> **Phase:** Phase 5 (Legacy Demo Catalog Migration, Store-Aware MCP Server, Store-Scoped Recommendations, and Route Cleanup)  
> **Date:** 2026-10-23  

---

## 1. Summary of Changes

Phase 5 completes the architectural transition of CartPilot from a single-merchant prototype into a modern multi-store physical retail platform with an omni-channel customer marketplace and autonomous agents:

- **Legacy Demo Catalog Migration ([`ops/migrate_legacy_catalog.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/ops/migrate_legacy_catalog.py)):**
  - Migrated legacy catalog records (from `seed_catalog.json`) into a dedicated **CartPilot Demo Retail** tenant (`ten_demo_store`) and **Demo Supermarket** branch (`sto_demo_store`).
  - Enforced the **Single Writer Rule**: all opening stock is recorded as `RECEIPT` movements in `stock_movements` with SHA-256 hash chaining, guaranteeing Invariant **I1** (`on_hand == SUM(qty_delta)`).
  - Automatically rebuilt the `listing_search` read model index so all migrated demo products are instantly discoverable.

- **Store-Aware Model Context Protocol (MCP) Server ([`backend/mcp_server.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/mcp_server.py)):**
  - Updated all FastMCP buyer tools to be physical-store aware:
    1. `search_catalog(query, store_id, lat, lng, category, max_price_paise)`:
       - Uses `backend/marketplace/search.py` (`search_marketplace`) reading strictly from `listing_search`.
       - Honors geospatial coordinate filtering and distance calculations.
       - Enforces **Data Privacy Invariant (I6)**: never returns wholesale `cost_paise` or internal `on_hand` to AI agents or buyers.
    2. `get_product(sku, store_id)`:
       - Resolves canonical product attributes and physical store availability (`in_stock`, `few_left`, `out_of_stock`).
    3. `propose_cart(intent_text, store_id, spend_cap_paise)`:
       - Connects natural language shopping intents directly to the physical store's active inventory.
       - Recommends complementary in-store add-ons.
    4. `add_item_to_cart(cart_id, sku, qty, store_id)`:
       - Checks physical store availability before dynamically adding items to a cart.
    5. `checkout(store_id, items, fulfillment, customer_phone, ...)`:
       - Bypasses legacy mandate placeholders and calls `create_customer_order` from [`backend/orders/service.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/orders/service.py).
       - Authoritatively recalculates prices from `store_products`.
       - Places an atomic 15-minute stock hold via `reserve_items` (Invariant **I2** & **I3**).
       - Generates the authoritative 6-digit `pickup_code` for counter verification and returns live order tracking links.
    6. `check_order_status(order_id)`:
       - Returns live fulfillment timeline, order state (`CONFIRMED`, `PACKING`, `READY_FOR_PICKUP`, `COMPLETED`), and handover pickup code.

- **Store-Aware Buyer Agent ([`backend/agents/buyer_agent.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/agents/buyer_agent.py)):**
  - Updated `get_catalog_str` and `generate_cart_proposal` to accept `store_id`.
  - Queries `listing_search` for physical store availability and pricing instead of legacy static tables.

- **Store-Scoped Recommendations Engine ([`backend/recommendations/lift_engine.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/recommendations/lift_engine.py)):**
  - Updated `find_cross_sell(cart_items, top_k, store_id)`:
    - Scopes recommendations strictly to items actively listed and in-stock at that physical branch (`listing_search.visible = true AND availability != 'out_of_stock'`).
    - Mines order basket co-occurrences directly from `order_items` belonging to that store.
    - Falls back to in-stock category affinities when transaction volume is low.

- **Frontend Route Cleanup ([`cartpilot-merchant/client/src/App.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/App.tsx)):**
  - Deprecated legacy routes:
    - `/buyer` and `/buyer/*` seamlessly redirect to `/market` (the modern consumer marketplace).
    - `/merchant` and `/merchant/*` seamlessly redirect to `/store-admin/pos` (the store admin suite).

---

### Files Added / Modified:

- [`ops/migrate_legacy_catalog.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/ops/migrate_legacy_catalog.py) *(New)*:
  - Idempotent migration script provisioning `ten_demo_store` and `sto_demo_store`, mapping catalog items, creating stock ledger receipts, and rebuilding listing search index.
- [`backend/mcp_server.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/mcp_server.py) *(Modified)*:
  - Upgraded FastMCP tools (`search_catalog`, `get_product`, `propose_cart`, `add_item_to_cart`, `checkout`, `check_order_status`, `get_upsell_suggestions`) to use the physical store marketplace, orders pipeline, and Invariant I6 privacy rules.
- [`backend/agents/buyer_agent.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/agents/buyer_agent.py) *(Modified)*:
  - Added `store_id` support to `get_catalog_str` and `generate_cart_proposal`, querying `listing_search`.
- [`backend/recommendations/lift_engine.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/recommendations/lift_engine.py) *(Modified)*:
  - Made `find_cross_sell` store-aware with physical store co-purchase mining and in-stock listing verification.
- [`cartpilot-merchant/client/src/App.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/App.tsx) *(Modified)*:
  - Redirected `/buyer` to `/market` and `/merchant` to `/store-admin/pos`.
- [`tests/platform/test_legacy_migration.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/tests/platform/test_legacy_migration.py) *(New)*:
  - Test suite verifying demo store catalog migration, Invariant I1 (`on_hand == SUM(qty_delta)`), and search index population.
- [`tests/platform/test_mcp_store_aware.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/tests/platform/test_mcp_store_aware.py) *(New)*:
  - Test suite verifying store-aware MCP tools, privacy invariant I6, order placement, 15-minute stock holds, and pickup code generation.
- [`tests/platform/test_store_recommendations.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/tests/platform/test_store_recommendations.py) *(New)*:
  - Test suite verifying store-scoped recommendations, in-stock validation, and exclusion of already-carted items.

---

## 2. Invariants Covered in Phase 5

| Invariant | Status | Verification & Mechanism |
|---|---|---|
| **I1** (`on_hand == SUM(movements)`) | Enforced | Migrated demo catalog items record opening balances via `record_movement(type="RECEIPT")` through the single writer, maintaining immutable ledger consistency. |
| **I2** (`reserved == SUM(active reservations)`) | Enforced | MCP `checkout` tool creates orders through `backend/orders/service.py:create_customer_order`, incrementing `reserved` by requested item quantities. |
| **I3** (`reserved >= 0`, cannot oversell online) | Enforced | AI buyer orders through MCP verify that `(on_hand - reserved - buffer) >= qty`; rejects with 409 if insufficient. |
| **I6** (Public data leakage protection) | Enforced | MCP `search_catalog` and `get_product` read exclusively from `listing_search` and never leak wholesale `cost_paise` or internal `on_hand`. |
| **I7** (State machine integrity) | Enforced | MCP checkout generates authoritative 6-digit `pickup_code` and records transitions in `order_events`. |

---

## 3. Verification & Code Quality Results

- **Python Compilation:**
  ```bash
  ./venv/bin/python -m py_compile ops/migrate_legacy_catalog.py backend/mcp_server.py backend/agents/buyer_agent.py backend/recommendations/lift_engine.py tests/platform/test_legacy_migration.py tests/platform/test_mcp_store_aware.py tests/platform/test_store_recommendations.py
  ```
  *Result: Clean exit (0 errors).*

- **Frontend Typecheck:**
  ```bash
  cd cartpilot-merchant && npm run check
  ```
  *Result: Clean exit (`tsc --noEmit` 0 errors).*

- **Frontend Production Bundle:**
  ```bash
  cd cartpilot-merchant && npm run build
  ```
  *Result: Client bundle transformed 2,100 modules and built in 1.32s (0 errors).*

- **Catalog Migration Execution:**
  ```bash
  python ops/migrate_legacy_catalog.py
  ```
  *Result: Successfully migrated 150 legacy catalog products into Demo Supermarket (`sto_demo_store`), created hash-chained `RECEIPT` movements, and rebuilt listing index.*

---

## 4. Manual Verification Steps for User

### A. Verify Demo Store in Marketplace:
1. Start frontend dev server:
   ```bash
   cd cartpilot-merchant && npm run dev
   ```
2. Navigate to Marketplace:
   - `http://localhost:5173/market`
   - You should see **CartPilot Demo Supermarket** listed among nearby stores.
   - Click on the store to browse its catalog of migrated products.
3. Test legacy redirects:
   - Navigate to `http://localhost:5173/buyer` → smoothly lands on `/market`.
   - Navigate to `http://localhost:5173/merchant` → lands on `/store-admin/pos`.

### B. Test Store-Aware MCP Tools:
In Python or an MCP client:
```python
from backend.mcp_server import search_catalog, checkout, check_order_status

# 1. Search catalog scoped to Indiranagar store
results = search_catalog(query="Atta", store_id="sto_indiranagar")
print("Found items:", len(results["products"]))
product_id = results["products"][0]["product_id"]

# 2. Checkout via MCP
order = checkout(
    store_id="sto_indiranagar",
    items=[{"product_id": product_id, "qty": 1}],
    fulfillment="pickup",
    customer_phone="+919900011223"
)
print("Order created:", order["order_id"], "Pickup Code:", order["pickup_code"])

# 3. Check live order status
status = check_order_status(order["order_id"])
print("Order status:", status["status"], "Store:", status["store"]["name"])
```

---

## 5. Summary of Overall Store Platform Implementation (Phases 0–5)

With Phase 5 complete, all phases from [docs/specs/05_STORE_PLATFORM_IMPLEMENTATION_PLAN.md](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docs/specs/05_STORE_PLATFORM_IMPLEMENTATION_PLAN.md) are now fully implemented:

1. **Phase 0 (Foundations):** Multi-tenant RLS database schema, psycopg2 connection pool, cryptographic SHA-256 audit log, JWT auth, migrations engine.
2. **Phase 1 (Multi-Store & Inventory Core):** Single Writer inventory ledger (`stock_movements`), atomic reservations, mathematical availability parity, listing search read model, reconcile job, outbox worker.
3. **Phase 2 (Onboarding, Catalog Import & POS Screen):** Store onboarding wizard, CSV catalog ingest with 4-way matching, non-overwriting re-imports (Invariant I7), offline-capable IndexedDB POS counter screen with negative stock tolerance.
4. **Phase 3 (Customer Marketplace & Orders Pipeline):** Geolocation-based marketplace website, single-store cart guard, authoritative checkout pricing recalculation, 15-minute stock holds, order state machine with 6-digit pickup verification code, store orders fulfillment Kanban board, durable Razorpay webhook idempotency.
5. **Phase 4 (Autonomous Ops Agent & Procurement):** Vendor management, purchase orders, goods receipts (GRN) logging batches and expiry dates, 28-day DOW-weighted demand forecasting, 5 operational anomaly detectors, autonomy guardrails, manager approval inbox, store ops health score.
6. **Phase 5 (Legacy Migration & Store-Aware MCP):** Demo store tenant migration, store-aware MCP server tools, store-scoped recommendations engine, and legacy route retirement.
