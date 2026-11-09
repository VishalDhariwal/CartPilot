# 12 — Requirements Check: Functional & Non-Functional

**Date:** 24 Oct 2026
**How this was checked:** by reading the backend routes, services, migrations and the store/shopper frontend code. No test suites were run (owner's rule). Where something is marked ✅ it exists end-to-end in code (API + screen). "Works correctly" means the code path was traced and looks right, not that it was executed.

Legend: ✅ available · 🟡 partly there / has gaps · ❌ missing · 🔧 bug found and fixed in this pass

---

## 1. Summary

| Area | Status |
|---|---|
| Store owner: billing, prices, stock, incoming stock, incoming orders, staff | ✅ mostly in place |
| Store owner: add one item, remove item | ❌ / 🟡 (CSV import only; no "stop selling" button) |
| Shopper: search, cart, location, order, pay/cancel | ✅ (3 serious bugs fixed in this pass) |
| Shopper: rating, help & support | ❌ not built |
| Consistency & data integrity | ✅ strong design; 2 integrity bugs fixed |
| Isolation between stores | ✅ database-level (RLS) |
| Availability | 🟡 counter works offline; server side is single-instance with no health check |
| Latency | 🟡 store app fine; marketplace search will slow down as stores grow |

### Bugs found and fixed in this pass (🔧)

1. **Every online payment was failing at confirmation.** `handle_payment_captured` called `extend_reservations(..., extend_by_minutes=1440)`, but the function only accepted `new_expires_at`. That raises a `TypeError`, so paid orders never became CONFIRMED.
   → `extend_reservations` now accepts either form (`backend/inventory/service.py`).
2. **Paid orders could lose their stock hold.** After the 24 h hold ran out, the expiry worker released the reservations of orders still in CONFIRMED/PICKING/READY. The same goods could then be sold again, and at handover no stock was deducted (there was nothing left to convert).
   → The worker now extends the hold for orders still being handled and only releases holds for finished or unknown orders (`backend/workers/reservation_expiry.py`).
3. **Cancelling a paid online order didn't refund the customer.** Refunds only happened in the late-payment edge case.
   → Cancelling a paid order (by the customer or the store) now calls `refund_payment` and sets `payment_status` to `refunded` or `refund_pending` (`backend/orders/state_machine.py`).
4. **MRP and cost price edits on the Stock page were silently thrown away.** The API model didn't have those fields, and pydantic drops unknown fields. That made profit numbers unreliable, since cost could never be set from the app.
   → `mrp_paise` and `cost_paise` added to the product update API, with cost stored per kg for loose items (`backend/catalog/routes.py`).
5. **Regression: no way to set pack sizes or online limits anymore.** The new Stock page replaced the Products page, but the pack sizes / quick weights / keep-back / max-online fields were not carried over. Loose items could therefore never be listed online.
   → Added an "online selling" block to the item panel on the Stock page (`StockPage.tsx`).
6. **Opening and saving an item pinned its online price.** The panel pre-filled the online price with the counter price and saved it as a separate online price. Later counter price changes then didn't reach the online shop.
   → The online price is now only saved when it really differs from the counter price.

The TypeScript check passes, and all changed Python files parse.

---

## 2. Store owner — functional requirements

| Requirement | Status | Where | Notes / gaps |
|---|---|---|---|
| **Add items** | 🟡 | CSV import: `catalog/import_service.py`, screen only inside the Setup wizard | There's **no "add one item" endpoint or screen** (scan a barcode or type a name → price → stock). After onboarding, the CSV import is only reachable through the Setup wizard, which the spec says to hide. **Must add:** `POST /api/stores/{id}/products` (find by EAN/name in the master catalog or create, then add `store_products` + OPENING movement) and an "Add item" button on the Stock page. |
| **Delete item** | 🟡 | `PATCH /products/{id}` accepts `active:false`; the counter, online shop and availability all respect `active` | **No button for it.** A hard delete is wrong here (the stock ledger and old bills point to the item), so add **"Stop selling / Archive"** (sets `active=false`, unlisted) plus an "Archived" filter with Restore. |
| **Modify item online** | ✅ 🔧 | Stock page item panel: online on/off, online price, pack sizes, keep-back, max online | Fixed in this pass (bugs 5 and 6). |
| **Price change** | ✅ 🔧 | Item panel + bulk price change (`/stock/bulk-price`), MRP check, `price_history` trigger, activity log | MRP and cost saving fixed (bug 4). |
| **Quantity change** | ✅ | Stock page "Fix stock" (`/stock/fix` → ledger), stock counts, goods receipt, returns | All changes go through the single ledger writer with a reason and who did it. |
| **Billing (checkout)** | ✅ | `pos/routes.py` + `PosScreen.tsx` | Server-priced bills, loose weighing, discount limits, round-off, UPI confirm, offline queue, returns/cancel, approvals, hold bill. |
| **Incoming orders (online)** | ✅ | `orders/routes_store.py`, `/orders/inbox-summary`, new-order alert on every page | Call/WhatsApp buttons, state-machine-checked buttons, pickup code check. Paid-cancel refund fixed (bug 3). |
| **Incoming stock (delivery)** | ✅ | Buying page: shopping list → supplier order → receive goods (`procurement/service.py`) | kg/₹-per-kg for loose items, batches/expiry, cost updates, supplier dues. |
| **Notifications** | 🟡 | In-app only: order alert (polls 10 s, sound, tab title), approvals bell | **Nothing reaches the owner when the app is closed.** Options: browser push (Web Push) for orders, and the evening WhatsApp summary is manual (a link). |
| **Staff management** | 🟡 | Team add/remove, roles owner/manager/staff, activity log, per-person today, approvals, unusual-activity flags | **No role change** (must remove and re-add), **no password reset for staff**, **no "log out this device"**. |

---

## 3. Customer — functional requirements

| Requirement | Status | Where | Notes / gaps |
|---|---|---|---|
| **Search items** | ✅ | `/api/market/search` (full-text + trigram), suggest/autocomplete, filters (category, brand, price, in stock), sort | Works across stores or inside one store. |
| **Cart** | ✅ | `CartContext` (single-store cart, pack sizes for loose goods), cart re-check against live stock | Prices are always re-priced by the server at order time. |
| **Buy / search by location / store name** | 🟡 | lat/lng + radius on stores and search; store pages `/s/{slug}`; autocomplete returns stores by name | **No store search box on the store list** (`/api/market/stores` has no `q`). "Store owner name" isn't public data; searching by **shop name** is the right version, and needs `q` on the stores endpoint. |
| **Payment (optional)** | ✅ 🔧 | Razorpay order + signed webhook (idempotent via `processed_webhooks`), test-pay only in test mode, **Pay at store** option | Payment confirmation crash fixed (bug 1). |
| **Cancel order** | ✅ 🔧 | `POST /api/orders/{id}/cancel` (own orders only, before packing) | Refund on paid cancel fixed (bug 3). The customer UI should show "Refund started". |
| **Rating** | ❌ | — | Not built. Suggested: after COMPLETED, a 1–5 star rating for the store + optional comment, one per order. Store average on store pages; owner sees ratings on Today. Table `order_ratings(order_id PK, customer_id, store_id, stars, comment, created_at)` with RLS. |
| **Help & support** | ❌ (partial) | The order page returns the store's phone | No help page, no "report a problem with this order" flow. Suggested: an order-level "Need help?" with **Call store**, **WhatsApp store**, and "Report a problem" (missing item / wrong item / damaged / refund not received) that creates a ticket the store sees in Orders, plus a simple FAQ page. |

---

## 4. Non-functional requirements

### 4.1 Highly consistent — ✅ strong, with notes

What's in place:
- **Single stock writer** (`record_movement`) with an append-only, hash-chained ledger, idempotency keys on every movement, and a nightly reconciliation job.
- **Atomic, all-or-nothing reservations**, locked in product order (no deadlocks) with a conditional `UPDATE`, so two shoppers can't buy the last unit.
- **Server-side pricing everywhere** (counter quote, online orders). The client's price is never trusted; integer paise; one rounding rule.
- **Idempotent writes:** counter sales (`client_txn_id`), returns, online orders (`idempotency_key`), Razorpay webhooks.
- **Offline counter bills** keep their real sale time and price snapshot, and are flagged if prices disagree.

Notes:
- The online listing (`listing_search`) is updated by the outbox worker about every **1 s**. Search can be up to ~1 s stale, but ordering is still safe because reservations check live stock.
- **The worker process must be running** (`backend/workers/run.py`, in docker-compose). If it stops, holds never expire and search goes stale. Add a heartbeat (see 4.2).
- The counter allows stock to go negative on purpose (the sale already happened). That shows up as "count it" on Today.

### 4.2 High availability — 🟡

In place:
- The counter keeps billing when the internet drops (IndexedDB queue, auto-sync, failed bills kept for review).
- Webhooks and retries are idempotent, so they're safe to repeat.

Gaps (all server-side):
- **No health check endpoint.** Add `GET /healthz` (process up) and `GET /readyz` (DB reachable + RLS role OK + worker heartbeat < 60 s), so a host or load balancer can restart bad instances.
- **Single API instance, single worker, single Postgres.** The minimum for real stores is 2 API instances behind a load balancer and a managed Postgres with automatic backups and point-in-time recovery. The API is already stateless (JWT), so this is mostly deployment work.
- **Startup does heavy work** (an embeddings training thread in `main.py`). Move it to the worker so API restarts are fast.
- **No monitoring or alerting** (errors, slow queries, worker lag, outbox backlog). Add error tracking and a simple uptime check.
- **The DB pool max is 10** (`DB_POOL_MAX`). Raise it per instance and front Postgres with a pooler (PgBouncer) before scaling instances.

### 4.3 Latency — 🟡 (store: good; search: needs work at scale)

Store app:
- Counter lookups use indexed queries. Quotes are one small transaction. The Today endpoint is cached for 15 s.
- The Stock overview loads all of a store's items and filters in Python. Fine up to a few thousand items; add SQL-side filtering and pagination beyond that.

Marketplace search:
- GIN full-text and trigram indexes exist (`listing_search`).
- But in marketplace-wide mode, `search_marketplace` runs a **second query with no LIMIT** (all matching rows, all stores) and groups and paginates in Python. That grows with the number of stores × items and will become the slowest endpoint.
- Fix: group in SQL (`DISTINCT ON (product_id)` or a `GROUP BY` with the best offer chosen in SQL) and paginate in SQL. Add a short cache (30–60 s) for popular queries and the category/suggest endpoints.
- Location filtering uses haversine in Python after the query. For many stores, use a bounding-box `WHERE lat BETWEEN … AND lng BETWEEN …` (or PostGIS) before computing exact distances.

### 4.4 Integrity & isolation of data — ✅

- **Row-level security with FORCE** on every store table, including the new ones from migration 010. Policies match on `store_id`. The app connects as a non-superuser (`cartpilot_app`), and startup checks the role can't bypass RLS.
- **Roles are checked on the server** for every store route (`require_store_access`), and money fields come back `null` for staff unless the owner allows it.
- **Customer data:** customer endpoints require an OTP login and only return the customer's own orders. Phone numbers on orders closed more than 30 days ago are masked for stores. The public order-status tool doesn't reveal pickup codes or contact details.
- **Payments:** the Razorpay webhook signature is checked. Test-pay only works in test mode.
- **OTP:** rate limited (5 per phone per hour).

Gaps:
- **No rate limiting on public endpoints** (search, store pages, OTP verify attempts beyond the per-phone limit). Add per-IP limits at the edge or with a middleware.
- **No backups / restore drill documented.** Integrity also means being able to recover.

---

## 5. More things a real app like this needs (not in your list)

**Shopper side**
1. **Order status updates to the customer:** at least a WhatsApp/SMS link from the store ("Your order is ready"), later automatic.
2. **My orders + reorder:** quick "buy again" for regular groceries.
3. **Saved addresses** and a delivery-slot picker that respects store hours (the backend already validates slots).
4. **Bill/invoice for online orders** (GST details when the store has a GSTIN).
5. **Refund status** visible on the order page.
6. **Account & data:** delete my account / my data, and privacy policy and terms pages. Worth checking India's DPDP Act requirements with someone qualified before launch; this report is not legal advice.

**Store side**
1. **Add item (single) and Archive item:** the top gaps (section 2).
2. **Printer support** for counter receipts (58/80 mm thermal) beyond `window.print()`.
3. **Barcode label printing** for loose items packed in advance.
4. **Supplier returns** (send back damaged/expired goods to the supplier, reduce dues).
5. **Backup / export** of all store data (CSV) and a "download my data" for owners.
6. **Udhaar khata** (already parked).

**Platform**
1. Health checks, monitoring, alerting, backups (section 4.2).
2. Search scaling (section 4.3).
3. Rate limiting (section 4.4).
4. An audit trail for platform-admin actions (tenant approval etc.).

---

## 6. Suggested next steps (in order)

1. **Store: Add single item + Archive/Restore item.** This blocks daily use.
2. **Shopper: Rating + Help/Report a problem.** These are your listed requirements.
3. **Ops: `/healthz` + `/readyz`, worker heartbeat, error monitoring, and moving the embeddings job out of API startup.**
4. **Search: SQL-side grouping/pagination + bounding-box location filter + short cache; `q` on the stores endpoint (search by shop name).**
5. **Notifications:** Web Push for new orders, plus customer status messages via WhatsApp links.
6. **Staff:** change role, reset password, log out devices.
7. **Rate limiting** on public endpoints.
