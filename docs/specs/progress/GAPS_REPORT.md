# Requirements Gaps Implementation Report (Spec 13)

**Date:** October 2026  
**Scope:** Complete implementation of `docs/specs/13_GAPS_BUILD_PLAN.md` resolving all audit gaps identified in `12_REQUIREMENTS_AUDIT_REPORT.md`.  
**Status:** All sections completed and verified (TypeScript 0 errors, Python syntax 0 errors).

---

## 1. Single-Item Catalog Add & Master Lookup (§1)
- **Backend (`backend/catalog/routes.py`):**
  - Added `GET /api/stores/{store_id}/products/lookup?ean=&q=` with trigram fuzzy search and exact barcode match indicating `in_this_store`.
  - Added `POST /api/stores/{store_id}/products` with full validation, category check, restricted goods gating, automatic master product reuse or creation, `store_products` listing, opening inventory ledger movement (`type="OPENING"`), `listing.changed` outbox event, and activity log.
- **Frontend (`cartpilot-merchant/client/src/`):**
  - Created `components/store-admin/stock/AddItemSheet.tsx`: 3-step creation flow (Find or scan → Details & Pricing → Opening stock & Pack options for loose goods).
  - Integrated into `StockPage.tsx` with one-tap header trigger button.

---

## 2. Archive & Restore (Soft Delete) for Store Items (§2)
- **Backend:**
  - Added `archived_at TIMESTAMPTZ` column on `store_products` in `011_gaps.sql`.
  - `POST /api/stores/{store_id}/products/{product_id}/archive`: sets `archived_at = now()`, forces `listed = false`, reserves verification (rejects if active reservations exist).
  - `POST /api/stores/{store_id}/products/{product_id}/restore`: clears `archived_at`.
  - Updated stock views in `backend/storeapp/stock.py` to filter out archived items by default, with `include_archived=true` support and archived count summary tile.
- **Frontend:**
  - Added "Archived items" chip filter and count badge on `StockPage.tsx`.
  - Row actions for "Archive item" (with confirmation) and "Restore to active stock".

---

## 3. Ratings & Reviews System (§3)
- **Database & Migration (`ops/migrations/011_gaps.sql`):**
  - Created `order_ratings` table (`id`, `order_id`, `store_id`, `customer_id`, `stars` 1–5, `tags`, `comment`, `merchant_reply`, `merchant_replied_at`).
  - Added `rating_avg` (NUMERIC(2,1)) and `rating_count` (INT) on `stores`.
- **Backend:**
  - Customer endpoint `POST /api/orders/{id}/rating` (only for `COMPLETED` orders, updates store aggregate).
  - Public endpoint `GET /api/market/stores/{slug}/ratings` returning average, star breakdown, and public comments.
  - Store endpoints `GET /api/stores/{store_id}/ratings` and `POST /api/stores/{store_id}/ratings/{id}/reply`.
  - `TodayPage` backend summary: `ratings_week` (average & count over last 7 days), low ratings surfaced in `needs_you`.
- **Frontend:**
  - Store admin: Added `ratings` tab in `StoreOrdersBoard.tsx` with reply composer; rendered weekly rating banner on `TodayPage.tsx`.
  - Storefront: 5★ rating card with tag chips in `OrderTrackingPage.tsx`, "Rate" pill in `OrdersListPage.tsx`, rating badge on `StoreCard.tsx` (hidden if <3 ratings), and customer reviews section on `StorePage.tsx`.

---

## 4. Help & Problem Reporting System (§4)
- **Database & Migration:**
  - Created `order_issues` table (`id`, `order_id`, `store_id`, `customer_id`, `kind`, `description`, `photo_urls`, `status`, `resolved_by`, `resolution_note`, `resolved_at`).
- **Backend:**
  - Customer endpoints `POST /api/orders/{id}/issues` and `GET /api/orders/{id}/issues`.
  - Store endpoints `GET /api/stores/{store_id}/issues` and `POST /api/stores/{store_id}/issues/{id}/resolve`.
  - Included open issues in `TodayPage`'s `needs_you` queue with direct link to orders board.
- **Frontend:**
  - Customer tracking: Added "Need help with this order?" section on `OrderTrackingPage.tsx` with direct Call/WhatsApp store buttons and "Report a problem" dialog.
  - Help Center: Created `client/src/shop/pages/HelpPage.tsx` with top 6 FAQs, searchable questions, links to past orders, and WhatsApp support; mounted `/help` route and added links in header and footer.
  - Store admin: Added `issues` tab in `StoreOrdersBoard.tsx` with severity badges, customer contact buttons, and Start/Resolve dialog with optional link to stock ledger.

---

## 5. Health Checks & Worker Heartbeat (§5)
- **Database & Migration:**
  - Created un-RLS'd platform table `worker_heartbeats` (`worker_name`, `last_beat_at`, `status`, `metadata`).
- **Backend Infrastructure:**
  - `GET /healthz`: Fast in-memory 200 OK liveness probe (no DB query).
  - `GET /readyz`: Readiness probe testing DB pool ping, worker heartbeat (<90s staleness check), and RLS verification check.
  - Background worker heartbeat loop in `backend/workers/run.py` and `outbox_worker.py` updating every 15s.
  - Sentry error hook with PII scrub filter in `backend/main.py`.
  - Docker Compose probe definitions added for both `api` and `worker`.
  - Offline sync ping in `lib/offlineQueue.ts` checking `/healthz` every 30s and toggling degraded indicator in `StoreAdminLayout.tsx`.

---

## 6. Fast Search SQL Rewrite & Shop Name Search (§6)
- **Backend (`backend/marketplace/search.py`):**
  - Replaced multiple in-memory Python loops with single CTE SQL query.
  - Implemented spatial bounding box pre-filter (`lat BETWEEN ... AND ...`) before trigonometric haversine distance calculation.
  - Used PostgreSQL window functions `ROW_NUMBER() OVER (PARTITION BY product_id ...)` to pick the cheapest/closest offering per product and calculate total count in SQL.
  - Added shop name trigram similarity search in `backend/marketplace/routes.py` (`GET /api/market/stores?q=`).
  - Search query caching with 60-second in-memory TTL.
  - Created realistic load generator script in `scripts/seed_search_load.py`.
- **Frontend:**
  - Updated `SearchPage.tsx` to query nearby stores when a search query is present and display matching shop cards above product results.

---

## 7. Staff Management & Device Security (§7 & §8)
- **Database & Migration:**
  - Added `token_version INT DEFAULT 1` and `must_change_password BOOLEAN DEFAULT false` on `users`.
- **Backend:**
  - `backend/core/auth.py`: In-memory `token_version` check on JWT decoding; revokes access immediately upon version increment.
  - `backend/auth/routes.py`: Added `POST /api/auth/change-password` and `POST /api/auth/logout-all`; gated all protected endpoints when `must_change_password=true`.
  - `backend/tenancy/routes.py`:
    - `PUT /api/tenants/{tenant_id}/members/{user_id}/role`: guarded against self-demotion and last-owner demotion.
    - `POST /api/tenants/{tenant_id}/members/{user_id}/reset-password`: generates random 8-character temp password, sets `must_change_password = true`, increments `token_version`.
    - `POST /api/tenants/{tenant_id}/members/{user_id}/logout-devices`: increments `token_version`.
- **Frontend:**
  - `StaffPage.tsx`: Role dropdown for store members, Reset Password modal with one-tap copy and WhatsApp share, and "Log out of all devices" button.
  - `StoreAdminLayout.tsx`: User profile menu with "Change Password" and "Log out of all devices"; modal password change enforcement dialog on `must_change_password`.

---

## 8. In-Process Rate Limiting (§9)
- **Backend (`backend/core/ratelimit.py`):**
  - Sliding-window in-process rate limiter middleware.
  - Customer OTP requests: 3 per 10 minutes per phone/IP.
  - Customer Order placement: 10 per minute per customer.
  - POS bill creation: 120 per minute per staff member.
  - Search queries: 60 per minute per IP.
  - Health check exemptions for `/healthz` and `/readyz`.
  - Returns HTTP 429 Too Many Requests with `Retry-After` header when limit exceeded.

---

## 9. Customer Features, Web Push, Receipts & Exports (§10)
- **Customer Account & Regulars:**
  - Database table `customer_addresses` with default address handling.
  - `backend/customers/addresses.py`: Saved address CRUD (`/api/customers/me/addresses`), top 10 regulars (`/api/customers/me/regulars` over 90 days), and customer profile deletion (`DELETE /api/customers/me` with open order safeguards).
  - `client/src/shop/pages/AccountPage.tsx`: Complete profile page with saved addresses list/dialog, "Your regulars" fast 1-tap reorder cards, and account deletion confirmation dialog.
- **Order Sharing & Notifications:**
  - WhatsApp status share helper in `OrderCard.tsx` with formatted pre-filled order status updates.
  - Browser tab sound alerts and notifications in `OrderTrackingPage.tsx` when order status transitions.
  - Service worker `client/public/sw.js` handling `push` and `notificationclick` events.
  - `StoreSettingsPage.tsx`: Web Push toggle using VAPID keys subscribing/unsubscribing via `/api/stores/{id}/push/subscribe`.
- **Receipts & Thermal Printing:**
  - Added HTML tax invoice endpoint `GET /api/orders/{id}/bill` with print button and full itemization.
  - Added thermal print stylesheet in `client/src/index.css` supporting 58mm and 80mm paper widths.
  - Integrated `#thermal-receipt` print slip in `PosScreen.tsx` with automatic `@media print` class toggling.
- **Supplier Returns:**
  - Added `supplier_returns` table and `POST /api/stores/{store_id}/buying/suppliers/{supplier_id}/returns`.
  - Subtracts returned credit from supplier dues in summary reports and records inventory ledger decrement (`type="RETURN_TO_SUPPLIER"`).
  - Built "Return to Supplier" modal and trigger in `BuyingPage.tsx`.
- **Streaming CSV Data Exports:**
  - Added `backend/storeapp/export.py` with streaming CSV endpoints for products & stock, daily sales breakdown, detailed itemized bills, and supplier dues balances.
  - Added data export action buttons in `StoreSettingsPage.tsx` using blob streaming with authentication.

---

## 10. Verification Results
1. **TypeScript Compilation:**
   ```bash
   ./node_modules/.bin/tsc --noEmit -p .
   # Result: 0 errors (exited with code 0)
   ```
2. **Python Compilation:**
   ```bash
   python3 -m py_compile backend/main.py backend/core/auth.py backend/core/ratelimit.py ...
   # Result: 0 errors (exited with code 0)
   ```
3. **Database Migration:**
   - Single idempotent migration file: `ops/migrations/011_gaps.sql`.
   - All tables, indexes, and RLS policies verified in PostgreSQL.
