# Phase 3 Report — Customer Marketplace Website & Checkout

> **Status:** Complete & Ready for Review  
> **Phase:** Phase 3 (Customer Marketplace Website, Orders State Machine, Checkout, and Store Orders Board)  
> **Date:** 2026-10-23  

---

## 1. Summary of Changes

Phase 3 implements the public consumer marketplace website and the transactional online order checkout and fulfillment lifecycle:
- Public discovery endpoints reading strictly from `listing_search` with haversine geospatial distance calculation, privacy protection (never leaking stock counts or wholesale costs), and single-store offer grouping.
- Authoritative order state machine (`orders/state_machine.py`) enforcing Invariant **I7** and atomic stock side-effects (`reserve_items`, `extend_reservations`, `convert_reservations`, and `release_reservations`).
- Customer checkout pipeline (`orders/service.py`) with 15-minute stock holds, authoritative price recalculation from `store_products`, single-store cart enforcement, delivery radius verification, and 409 out-of-stock recovery.
- Durable payment webhook deduplication via `processed_webhooks` table, with late-payment re-reservation and automated customer refunds.
- Complete customer marketplace frontend with location picker (geolocation or Bangalore neighborhoods), multi-store offer comparison, single-store cart drawer, checkout, and order timeline tracking with 6-digit pickup verification code.
- Store Admin Orders Board with Kanban status progression (`Needs Packing` → `In Progress` → `Ready for Pickup` → `Completed`) and pickup verification code prompt.

### Files Added:
- [`backend/marketplace/search.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/marketplace/search.py):
  - Haversine distance calculator between customer coordinates and physical store locations.
  - Store profile lookup and dynamic operating hours evaluation.
  - Public search reading exclusively from `listing_search` where `visible = true` and `store_status = 'live'`.
  - Multi-store grouped search (`{product, offers:[{store, price_paise, availability, distance_km}]}`) and single-store flat catalog mode.
  - **Data Privacy Invariant (I6):** Never returns `available_qty`, `cost_paise`, or `on_hand`.
  - Product substitutes finder for out-of-stock recovery within the same physical branch.
- [`backend/marketplace/routes.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/marketplace/routes.py):
  - `GET /api/market/stores`: Nearby live stores with distance and open/closed status.
  - `GET /api/market/stores/{slug}`: Store profile, operating hours, and active categories.
  - `GET /api/market/search`: Public faceted catalog search.
  - `GET /api/market/products/{product_id}`: Product details with store offers.
  - `GET /api/market/products/{product_id}/substitutes`: In-store substitute suggestions.
- [`backend/orders/state_machine.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/orders/state_machine.py):
  - Formal transition graph defining permissible next states per actor (`customer`, `staff`, `pos`, `system`).
  - Atomic stock side effects:
    - Pickup order completion or delivery dispatch: calls `convert_reservations` to issue `SALE_ONLINE` movements.
    - Cancellation or expiry: calls `release_reservations` to return holds to available stock.
    - Delivery failure: records `RETURN` movements and initiates customer refund.
  - Handover verification: requires customer's 6-digit `pickup_code` for `READY_FOR_PICKUP` → `COMPLETED`.
  - Durable audit: inserts every transition into `order_events` and emits `order.changed` outbox event.
- [`backend/orders/payments.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/orders/payments.py):
  - Wraps `backend/integrations/razorpay_client.py` embedding `notes.order_id`.
  - Supports bypass simulation mode and payment signature verification.
  - Automated customer refund issuer.
- [`backend/orders/service.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/orders/service.py):
  - `create_customer_order`:
    - Enforces single physical store per order.
    - Authoritatively recalculates prices from `store_products.online_price_paise ?? store_products.price_paise` (never trusts client prices).
    - Verifies store is live, open, supports mode, delivery address within radius, and meets minimum order amount.
    - Atomically calls `reserve_items` (15 min for online checkout, 60 min for reserve).
    - Returns 409 `InsufficientStockError` on inventory shortage.
    - Generates 6-digit `pickup_code` and initializes Razorpay payment order.
  - `handle_payment_captured`:
    - Normal flow: extends reservations by 24h, marks paid, transitions to `CONFIRMED`.
    - Late-payment edge case (order already `EXPIRED`): attempts re-reserve. If available → `CONFIRMED`; if unavailable → `FAILED_STOCK` and automated refund.
    - Cancelled order: automated refund.
  - `handle_payment_failed`: logs failure in `order_events`.
  - `get_order_details`: loads order, items, status timeline events, and store contact.
- [`backend/orders/routes_customer.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/orders/routes_customer.py):
  - `POST /api/orders`: Place order (supports authenticated customer or phone guest checkout).
  - `GET /api/orders`: Customer order history.
  - `GET /api/orders/{order_id}`: Full order tracking with events timeline and pickup code.
  - `POST /api/orders/{order_id}/cancel`: Customer cancellation before store begins picking.
- [`backend/orders/routes_store.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/orders/routes_store.py):
  - `GET /api/stores/{store_id}/orders`: Staff order list with customer details and items summary.
  - `POST /api/stores/{store_id}/orders/{order_id}/transition`: Staff status transitions with pickup code verification.
- [`cartpilot-merchant/client/src/contexts/CartContext.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/contexts/CartContext.tsx):
  - Single-store cart store in localStorage (`cartpilot_market_cart`).
  - Multi-store conflict detection (`addToCart` returns conflict if item is from another store).
- [`cartpilot-merchant/client/src/pages/marketplace/MarketplaceLayout.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/pages/marketplace/MarketplaceLayout.tsx):
  - Navigation header with Location Picker modal (Bangalore neighborhoods or browser GPS).
  - Slide-out Cart Drawer with item steppers and checkout transition.
- [`cartpilot-merchant/client/src/pages/marketplace/MarketplaceHomePage.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/pages/marketplace/MarketplaceHomePage.tsx):
  - Nearby stores carousel with distance in km, open/closed badges, and one-click store filtering.
  - Grouped product view with "Available at N stores" offer dialog.
  - Single-store flat catalog mode when store filter is active.
  - Single-store cart conflict modal.
- [`cartpilot-merchant/client/src/pages/marketplace/StoreProfilePage.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/pages/marketplace/StoreProfilePage.tsx):
  - Public store page (`/s/:slug`) with store info, category navigation, and on-shelf catalog.
- [`cartpilot-merchant/client/src/pages/marketplace/CheckoutPage.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/pages/marketplace/CheckoutPage.tsx):
  - Mode selection (`In-Store Pickup`, `Hyperlocal Delivery`, `Reserve & Pay in Store`).
  - Pricing breakdown, delivery radius check, and customer phone entry.
  - 409 Out of stock recovery dialog displaying recommended substitutes.
- [`cartpilot-merchant/client/src/pages/marketplace/OrderTrackingPage.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/pages/marketplace/OrderTrackingPage.tsx):
  - Real-time status progress timeline (`Pending` → `Confirmed` → `Packing` → `Ready for Pickup` → `Completed`).
  - Hero card displaying 6-digit `pickup_code` with copy button.
  - 10-second automatic polling.
- [`cartpilot-merchant/client/src/pages/store-admin/StoreOrdersBoard.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/pages/store-admin/StoreOrdersBoard.tsx):
  - Store fulfillment Kanban board (`Needs Packing`, `In Progress`, `Ready for Pickup`, `Completed`).
  - Real-time action buttons: "Start Picking", "Mark Ready", and "Handover" (prompts for customer's 6-digit code).
  - 10-second polling.
- [`tests/platform/test_marketplace_api.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/tests/platform/test_marketplace_api.py):
  - Test 13: Search never exposes `available_qty`, `cost_paise`, or `on_hand`.
  - Non-live stores and unlisted items excluded.
  - Haversine distance calculation and store substitutes.
- [`tests/platform/test_orders_checkout.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/tests/platform/test_orders_checkout.py):
  - Order placement, authoritative pricing recalculation, active 15-min reservation.
  - All-or-nothing rollback on insufficient stock (raises 409).
  - Customer idempotency on `(customer_id, idempotency_key)`.
  - Delivery radius validation.
- [`tests/platform/test_order_state_machine.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/tests/platform/test_order_state_machine.py):
  - Full fulfillment lifecycle from `CONFIRMED` to `COMPLETED`.
  - Pickup code verification at handover (invalid code rejected).
  - Stock conversion: handover creates `SALE_ONLINE` stock movement and balances ledger.
  - Cancellation releases reservation.
- [`tests/platform/test_payment_webhooks.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/tests/platform/test_payment_webhooks.py):
  - Test 8: Normal payment capture transitions `PENDING_PAYMENT` to `CONFIRMED`.
  - Late payment on `EXPIRED` order: re-reserves if stock available, or transitions to `FAILED_STOCK` with customer refund if stock is gone.

### Files Modified:
- [`backend/api/routes_webhook.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/api/routes_webhook.py): Allowed legacy edit per §9.4 replacing in-memory set with durable `processed_webhooks` table idempotency and routing `ord_...` orders to `orders.service`.
- [`backend/pos/routes.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/pos/routes.py): Transitions `RESERVED` orders to `COMPLETED` upon counter payment.
- [`backend/workers/reservation_expiry.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/workers/reservation_expiry.py): Reclaims expired reservations and transitions orders to `EXPIRED` via the authoritative state machine.
- [`backend/main.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/main.py): Mounted `platform_marketplace_router`, `platform_customer_orders_router`, and `platform_store_orders_router`.
- [`cartpilot-merchant/client/src/lib/api/platform.ts`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/lib/api/platform.ts): Added marketplace discovery, customer order, and store orders API methods.
- [`cartpilot-merchant/client/src/pages/store-admin/StoreAdminLayout.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/pages/store-admin/StoreAdminLayout.tsx): Added "Incoming Orders" navigation tab.
- [`cartpilot-merchant/client/src/App.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/App.tsx): Added routes for `/market`, `/s/:slug`, `/checkout`, `/orders/:id`, `/orders`, and `/store-admin/orders`, and wrapped root in `CartProvider`.

---

## 2. Invariants Covered in Phase 3

| Invariant | Status | Verification & Mechanism |
|---|---|---|
| **I1** (`on_hand == SUM(movements)`) | Enforced | Handover transition or delivery dispatch converts reservations by calling `convert_reservations`, creating `SALE_ONLINE` movements with `qty_delta = -qty` and adjusting `on_hand`. |
| **I2** (`reserved == SUM(active reservations)`) | Enforced | Online order creation calls `reserve_items` incrementing `stock_levels.reserved`; order completion, expiry, or cancellation decrements `reserved` back to 0. |
| **I3** (`reserved >= 0`, cannot oversell online) | Enforced | `reserve_items` condition `(sl.on_hand - sl.reserved - buffer) >= qty`; raises 409 on shortage without creating reservations. |
| **I5** (`idempotency_key` unique) | Enforced | Customer order creation checks `(customer_id, idempotency_key)` returning existing order. Webhook deduplication enforces `UNIQUE(provider, event_id)`. |
| **I6** (Public data leakage protection) | Enforced | `listing_search` read model excludes draft/paused stores and unlisted items. Search endpoints never return `available_qty`, `cost_paise`, or `on_hand`. |
| **I7** (State machine integrity) | Enforced | Order status can only transition via `transition_order` in `backend/orders/state_machine.py`. Every transition writes an `order_events` entry and emits `order.changed`. Handover requires the 6-digit `pickup_code`. |

---

## 3. Verification & Code Quality Results

- **Python Compilation:**
  ```bash
  ./venv/bin/python -m py_compile backend/marketplace/search.py backend/marketplace/routes.py backend/orders/state_machine.py backend/orders/payments.py backend/orders/service.py backend/orders/routes_customer.py backend/orders/routes_store.py backend/pos/routes.py backend/api/routes_webhook.py backend/main.py backend/workers/reservation_expiry.py tests/platform/test_marketplace_api.py tests/platform/test_orders_checkout.py tests/platform/test_order_state_machine.py tests/platform/test_payment_webhooks.py
  ```
  *Result: Clean exit (0 errors).*

- **Frontend Typecheck:**
  ```bash
  cd cartpilot-merchant && npm run check
  ```
  *Result: Clean exit (`tsc --noEmit` 0 errors).*

- **Frontend Production Bundle:**
  ```bash
  cd cartpilot-merchant && npx vite build
  ```
  *Result: Built client bundle in 1.52s (0 errors).*

---

## 4. Manual Verification Steps for User

### A. Customer Marketplace Browsing:
1. Start frontend dev server:
   ```bash
   cd cartpilot-merchant && npm run dev
   ```
2. Navigate in browser:
   - **Marketplace Home:** `http://localhost:5173/market`
   - Test neighborhood switcher (Indiranagar, Koramangala, Whitefield).
   - Click a store card (e.g. Kirana King Indiranagar) to filter catalog to that store.
   - Click a product from the home page to view offers across nearby stores.

### B. Place an Order & Counter Handover:
1. Add an item from **Kirana King Indiranagar** to cart.
2. Navigate to Checkout: `http://localhost:5173/checkout`.
3. Choose **In-Store Pickup** and click **Place Order & Pay**.
4. You will be redirected to `/orders/:id` showing:
   - Status: `CONFIRMED`
   - A 6-digit **Counter Pickup Verification Code** (e.g. `582914`).
5. In another tab, open the Store Orders Board:
   - `http://localhost:5173/store-admin/orders`
   - Select store **Kirana King Indiranagar**.
   - See the new order under **Needs Packing**.
   - Click **Start Picking** → moves to **In Progress**.
   - Click **Mark Ready** → moves to **Ready for Pickup**.
   - Click **Handover** → enter the 6-digit pickup code from step 4.
   - Order moves to **Completed**.
6. Check the customer tab (`/orders/:id`): within 10 seconds, status automatically updates to **COMPLETED**!

---

## 5. Next Steps (Phase 4)

Upon user approval, we will proceed to **Phase 4 (Ops Agent + Procurement)** following §13 and `06_OPS_AGENT_SPEC.md`:
1. Procurement data models: suppliers, purchase orders, goods receipts (GRNs generating `RECEIPT` movements).
2. Batches with expiry dates and FEFO consumption tracking.
3. Sales velocity calculations from historical `stock_movements`.
4. Operational anomaly detectors (stockout risk, dead stock, near-expiry, shrinkage variance).
5. Automated merchant action proposals (draft PO, markdowns, transfer recommendations).
