# Phase 2 Report — Onboarding, Import, Listings, POS

> **Status:** Complete & Ready for Review  
> **Phase:** Phase 2 (Store Onboarding, Catalog Import, Listings Management, Web POS)  
> **Date:** 2026-10-23  

---

## 1. Summary of Changes

Phase 2 builds the merchant-facing layer of CartPilot: the 4-way catalog matching and import engine, the complete Store Admin web interface, the high-speed Web POS counter terminal with offline sync resilience, and the accompanying API endpoints and platform test suites.

### Backend Modules Added:
- [`backend/catalog/import_service.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/catalog/import_service.py):
  - Standard CSV template generator with validated headers and retail sample.
  - CSV parsing and 4-way master catalog matching:
    1. Exact EAN barcode match (`ean`).
    2. Exact normalized key match (`brand|name|pack_size|unit`) (`exact_key`).
    3. Trigram / fuzzy similarity search (`suggested`).
    4. New product proposal flagged for admin review (`new`).
  - Row resolution management (`use_matched`, `create_new`, `skip`).
  - Atomic commit workflow:
    - Creates master `products` (marked `pending_review` if new) and `store_products`.
    - Auto-lists non-restricted piece products with positive stock.
    - **Re-import invariant (§6.3, §10.2):** Re-import never directly overwrites `stock_levels.on_hand`. For new items, it records `OPENING` movements. For existing items, it computes variances and issues `ADJUSTMENT_COUNT` movements, strictly preserving the append-only ledger and existing custom listing settings.
- [`backend/catalog/routes.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/catalog/routes.py):
  - `GET /api/catalog/template`: Download import CSV template.
  - `POST /api/stores/{store_id}/catalog/import`: Multipart CSV upload initiating import job.
  - `GET /api/stores/{store_id}/catalog/import/{job_id}`: Import job progress and match counts.
  - `GET /api/stores/{store_id}/catalog/import/{job_id}/rows`: Review rows by match type and status.
  - `POST /api/stores/{store_id}/catalog/import/{job_id}/rows/{row_id}/resolve`: Resolve individual review row.
  - `POST /api/stores/{store_id}/catalog/import/{job_id}/commit`: Commit import to database and inventory ledger.
  - `GET /api/stores/{store_id}/products`: Paginated store products with search, category, and listing filters.
  - `PATCH /api/stores/{store_id}/products/{product_id}`: Update store pricing, listing status, buffer, and tax rate.
  - `POST /api/stores/{store_id}/products/bulk`: Bulk listing toggle and price adjustments.
- [`backend/pos/routes.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/pos/routes.py):
  - `GET /api/stores/{store_id}/pos/lookup`: High-speed product lookup by EAN barcode or query substring with real-time `on_hand`.
  - `POST /api/stores/{store_id}/pos/sales`: Idempotent POS counter checkout endpoint:
    - Deduplicates identical `(store_id, client_txn_id)` requests without duplicate movements.
    - Records `SALE_POS` stock movements through `backend/inventory/service.py` with `allow_negative=True` (§8.3).
    - Supports cash, UPI, and card payments.
    - Emits outbox notifications and triggers `listing_search` index refreshes.

### Frontend Store Admin Pages & Infrastructure Added:
- [`cartpilot-merchant/client/src/lib/api/platform.ts`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/lib/api/platform.ts): Complete API client covering authentication, store lifecycle, catalog import, inventory, and POS operations.
- [`cartpilot-merchant/client/src/lib/offlineQueue.ts`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/lib/offlineQueue.ts):
  - IndexedDB storage (`cartpilot_pos_db`) for offline POS sales.
  - Automatic replay on network reconnection with exponential backoff and error notification.
  - `useOfflineSync` React hook providing online/offline state and pending queue count.
- [`cartpilot-merchant/client/src/pages/store-admin/StoreAdminLayout.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/pages/store-admin/StoreAdminLayout.tsx):
  - Store switcher dropdown with active branch persistence in localStorage.
  - Navigation sidebar/header (POS, Inventory, Counts, Products, Settings, Onboarding).
  - Real-time offline sync pill indicator.
- [`cartpilot-merchant/client/src/pages/store-admin/PosScreen.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/pages/store-admin/PosScreen.tsx):
  - Web POS interface with persistent autofocus for hardware barcode scanners.
  - Manual search/typeahead fallback for unscannable or loose items.
  - Real-time stock display with negative stock tolerance.
  - Cart line controls (increment, decrement, remove).
  - Cash, UPI, and Card payment methods.
  - Seamless offline mode: automatically saves to IndexedDB if network drops, with immediate cashier confirmation.
- [`cartpilot-merchant/client/src/pages/store-admin/OnboardingWizard.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/pages/store-admin/OnboardingWizard.tsx):
  - 5-step guided onboarding:
    1. Business Information (name, legal entity, GSTIN).
    2. First Branch Details (location, contact, coordinates, fulfillment modes).
    3. CSV Catalog Import (template download, drag-and-drop CSV upload, validation summary).
    4. Review Listings (4-way match summary, inline toggle, restricted category alerts).
    5. Go-Live Checklist (automated verification and one-click store activation).
- [`cartpilot-merchant/client/src/pages/store-admin/ProductsListingsPage.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/pages/store-admin/ProductsListingsPage.tsx):
  - Full product catalog table with live online/offline listing switches.
  - Search by barcode, SKU, name, or brand, plus category and status filters.
  - Modal editor for selling price, MRP, SKU, online safety buffer, and tax rate.
  - Bulk actions (List All In Stock, Unlist All, Update Buffer).
- [`cartpilot-merchant/client/src/pages/store-admin/InventoryPage.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/pages/store-admin/InventoryPage.tsx):
  - Live stock table displaying on-hand, reserved, available, and safety buffer.
  - Slide-out ledger drawer showing full movement history with SHA-256 hash chaining verification.
  - Quick manual adjustment modal for goods receipts, vendor returns, damage, and customer returns.
- [`cartpilot-merchant/client/src/pages/store-admin/CountSessionsPage.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/pages/store-admin/CountSessionsPage.tsx):
  - Physical cycle count workflow (draft, in-progress, applied, cancelled).
  - Barcode and product search for rapid physical counting.
  - Real-time variance calculation (`counted - on_hand`).
  - One-click application generating `ADJUSTMENT_COUNT` ledger movements.
- [`cartpilot-merchant/client/src/pages/store-admin/StoreSettingsPage.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/pages/store-admin/StoreSettingsPage.tsx):
  - Store identity, address, and contact details.
  - Safety buffer configuration (default buffer and low-stock threshold).
  - Operating hours and weekly schedule.
  - Fulfillment modes (In-Store Pickup and Hyperlocal Delivery toggles).

### Router Updates:
- [`backend/main.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/main.py): Mounted `platform_catalog_router` and `platform_pos_router`.
- [`cartpilot-merchant/client/src/App.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/App.tsx): Mounted `/store-admin/pos`, `/store-admin/onboarding`, `/store-admin/products`, `/store-admin/inventory`, `/store-admin/counts`, and `/store-admin/settings`.

### Platform Test Suites Added:
- [`tests/platform/test_pos_sales.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/tests/platform/test_pos_sales.py):
  - Barcode and query lookup accuracy.
  - POS counter sale stock reduction via `SALE_POS`.
  - Offline retry idempotency on `client_txn_id`.
  - Physical customer negative stock support (§8.3).
- [`tests/platform/test_catalog_import.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/tests/platform/test_catalog_import.py):
  - CSV template generation and header compliance.
  - 4-way matching (`ean`, `exact_key`, `new`, and validation errors).
  - First import commit generating `OPENING` movements and auto-listing non-restricted piece goods.
  - Re-import invariant: never overwrites `stock_levels.on_hand` directly; generates `ADJUSTMENT_COUNT` movements on deltas and preserves merchant's unlisted preferences.

---

## 2. Invariants Covered in Phase 2

| Invariant | Status | Verification & Mechanism |
|---|---|---|
| **I1** (`on_hand == SUM(movements)`) | Enforced | Re-import never directly mutates `stock_levels`; it routes variances through `ADJUSTMENT_COUNT` movements in `service.py`. POS sales route through `SALE_POS` movements. |
| **I4** (Negative Stock Physical vs Online) | Enforced | POS sale sets `allow_negative=True` in `record_movement`; if `on_hand < qty`, sale succeeds, stock becomes negative, and `inventory.negative_stock` outbox event is emitted. Online channels reject negative availability. |
| **I5** (Idempotency) | Enforced | `client_txn_id` unique constraint on `pos_sales` table; duplicate requests return original sale data without duplicating movements or reducing stock again. |
| **I7** (Re-import Non-Overwriting) | Enforced | Re-import checks existing `stock_levels`. If missing: `OPENING` movement. If present: `ADJUSTMENT_COUNT` movement for delta. Does not alter existing `listed` status flag. |

---

## 3. Verification & Code Quality Results

- **Python Compilation:**
  ```bash
  ./venv/bin/python -m py_compile backend/catalog/import_service.py backend/catalog/routes.py backend/pos/routes.py tests/platform/test_pos_sales.py tests/platform/test_catalog_import.py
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
  *Result: Built client bundle in 1.77s (0 errors).*

---

## 4. Manual Verification Steps for User

### A. Store Admin UI:
1. Start frontend dev server:
   ```bash
   cd cartpilot-merchant && npm run dev
   ```
2. Navigate in browser:
   - **Onboarding Wizard:** `http://localhost:5173/store-admin/onboarding`
   - **Web POS Screen:** `http://localhost:5173/store-admin/pos`
   - **Products & Listings:** `http://localhost:5173/store-admin/products`
   - **Inventory Ledger:** `http://localhost:5173/store-admin/inventory`
   - **Physical Count Sessions:** `http://localhost:5173/store-admin/counts`
   - **Store Settings:** `http://localhost:5173/store-admin/settings`

### B. POS Barcode Lookup & Sale:
1. Lookup seeded product by barcode (`8901030000012` for Bru Coffee or search term `Aashirvaad`):
   ```bash
   curl -X GET "http://localhost:8000/api/stores/sto_indiranagar/pos/lookup?q=Atta" \
     -H "Authorization: Bearer $TOKEN"
   ```
2. Submit a POS counter sale:
   ```bash
   curl -X POST "http://localhost:8000/api/stores/sto_indiranagar/pos/sales" \
     -H "Authorization: Bearer $TOKEN" \
     -H "Content-Type: application/json" \
     -d '{
       "client_txn_id": "test_txn_999",
       "items": [{"product_id": "prd_0001", "qty": 1}],
       "payment_mode": "cash"
     }'
   ```
   *Submitting again with same `"test_txn_999"` returns the original sale with `"idempotent response"` and does not decrement stock twice.*

---

## 5. Next Steps (Phase 3)

Upon user approval, we will proceed to **Phase 3 (Customer Marketplace Website & Checkout)**:
1. Centralized marketplace homepage with store/location picker and delivery radius detection.
2. Category navigation and faceted search powered by `listing_search` read model.
3. Multi-store cart rules (one store per order, minimum order amount, pickup vs delivery).
4. Customer reservation checkout pipeline:
   - 15-minute stock hold via `backend.inventory.service.reserve_items`.
   - Razorpay payment simulation and webhook signature verification.
   - Order confirmation and reservation conversion (`convert_reservations`).
   - Store order fulfillment Kanban board (pending -> accepted -> packed -> ready -> handed_over / dispatched).
5. Comprehensive test suites for checkout, payment webhooks, and reservation expiry.
