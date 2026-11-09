# 13 — Build Plan: Closing the Gaps from the Requirements Check

**For:** the implementing agent
**Background:** `12_REQUIREMENTS_AUDIT_REPORT.md` (read sections 2–4 first).
**Builds on:** `11_STORE_APP_PAGES_PLAN.md` (store app pages, glossary, roles, look). Follow its rules for wording, layout and roles.

**Out of scope for this round (don't touch):**
- **Online payments:** Razorpay flows, test-pay, webhooks, payment UI.
- **Refunds:** refund status, refund flows, and "refund" anywhere in new screens or problem types.

If a feature below would normally involve money going back to the customer, stop at "store resolves it and writes a note".

---

## 0. Ground rules

1. **Don't commit or push anything.** The owner does all git work.
2. **Don't run test suites without the owner's permission.** `node_modules/.bin/tsc --noEmit -p .` (from `cartpilot-merchant/`) and Python `ast.parse` checks are fine.
3. **Use the existing code; don't duplicate it:**
   - Stock changes only via `backend/inventory/service.py::record_movement`.
   - Money/qty via `backend/core/pricing.py` and `client/src/lib/pricing.ts` (`formatQty`, `lineTotal`).
   - Availability via `backend/inventory/availability.py`.
   - Unit parsing (`parse_unit`, `parse_stock`) and `normalize_product_key` from `backend/catalog/import_service.py`.
   - Activity log via `backend/core/activity.py::log_activity`.
4. **Loose goods are stored in grams/ml.** The UI shows and accepts kg/L, priced per kg (`price_unit_qty`/`cost_unit_qty` = 1000).
5. **Every new table:** `tenant_id`, `store_id` where it's store data, RLS + FORCE with the migration 007 policy, grants to `cartpilot_app`. Platform-level tables (heartbeats) get no RLS but are only readable by the API.
6. **Roles are enforced on the server** with `require_store_access({...})`; the UI only mirrors them.
7. All new schema goes in **one migration**: `ops/migrations/011_gaps.sql` (idempotent, `IF NOT EXISTS`).
8. Keep files small (< ~400 lines per component). Plain words in the UI (glossary in spec 11 §2.1).

---

## 1. Add a single item (store)

A shop gets new products every week. Today the only way to add them is a CSV inside the setup wizard.

### 1.1 Backend — `backend/catalog/routes.py` (owner, manager)

**`GET /api/stores/{store_id}/products/lookup?ean=&q=`** — find before creating:
- `ean`: exact match in `products`.
- `q`: trigram match on `products.name` (`similarity >= 0.35`, top 8), each with `in_this_store: bool`.

**`POST /api/stores/{store_id}/products`** — body:

```json
{
  "product_id": "prd_… (optional: use an existing master product)",
  "ean": "8901234567890 (optional)",
  "name": "Toor Dal (loose)",
  "brand": null,
  "category_id": "cat_…",
  "unit": "piece | kg | litre",
  "pack_size": "500g (optional, pieces only)",
  "price_rupees": "160.00",
  "mrp_rupees": "175.00 (optional)",
  "cost_rupees": "138.00 (optional)",
  "opening_stock": "42.5 (pcs, or kg/L for loose)",
  "tax_rate_percent": "0",
  "list_online": false,
  "pack_options_kg": [0.5, 1, 5],
  "client_request_id": "uuid"
}
```

Rules:
- Parse the unit with `parse_unit`, stock with `parse_stock`, tax with `parse_tax_rate_bps`. Money goes through `rupees_to_paise`.
- Validation:
  - price > 0, price ≤ MRP, cost ≥ 0;
  - a loose unit can't have `pack_size`;
  - pack options only for loose items (10 g–100 kg, ≤ 8);
  - `category_id` must exist;
  - if the category is restricted, `list_online` is forced false.
- **Matching:** if `product_id` is given, use it (its `unit` must match). Else, if `ean` matches an existing product, use it. Else, create a master `products` row with `status='pending_review'`, `created_by_tenant_id`, and `normalized_key` from `normalize_product_key`.
- **If the product is already in this store:** return 409 `ALREADY_IN_STORE` with the `product_id`, so the UI can open that item instead.
- Insert `store_products` with `price_unit_qty`/`cost_unit_qty` (1000 for loose, else 1), `listed = list_online`, `pack_options`.
- Opening stock > 0 → `record_movement(type="OPENING", idempotency_key=f"add:{store_id}:{product_id}:{client_request_id}")`.
- Emit `listing.changed`, then `log_activity(action="item_add", summary="Vishal added Toor Dal (loose) · 42.5 kg")`.
- The whole thing runs in one transaction.

### 1.2 Frontend — Stock page "Add item"

- A header button **+ Add item** (owner/manager) opens a sheet with 3 short steps:
  1. **Find:** a barcode field (works with a USB scanner; autofocus) **or** a name search. Results come from `/products/lookup`. Picking a result fills name/brand/unit/category. An "Already in your shop → Open" row opens the existing item panel.
  2. **Details:** name, brand, category (select), **Sold as**: Packet/piece · Loose by kg · Loose by litre. Counter price (label "₹ per kg" for loose), MRP, cost, opening stock (pcs or kg).
  3. **Online:** "Show in online shop" switch; pack sizes (loose only, chips 250 g / 500 g / 1 kg / 2 kg / 5 kg + custom).
- **Save** → toast "Added", then open the new item's panel. **Save & add another** keeps the sheet open and clears it.
- The header also gets **Import from Excel/CSV**, which opens the existing CSV import flow (move it out of `OnboardingWizard.tsx` into `components/store-admin/stock/CsvImportSheet.tsx` and reuse it in both places).
- Add an `addProduct`/`lookupProducts` pair in `client/src/lib/api/platform.ts`.

---

## 2. Archive / restore an item (store)

A hard delete is not allowed: bills, the stock ledger and orders point to the item.

### Backend
- **`POST /api/stores/{store_id}/products/{product_id}/archive`** (owner, manager) sets `active=false, listed=false`. It's allowed even with stock; the response includes `on_hand`, so the UI can warn first. Emits `listing.changed` and logs `item_archive`.
- **`POST /api/stores/{store_id}/products/{product_id}/restore`** sets `active=true` (still unlisted; the owner turns online on again). Logs `item_restore`.
- **Stock overview:** add `filter=archived`. All other filters must exclude `active=false` (check `backend/storeapp/stock.py`).
- The counter lookup, top items, online search and availability already ignore inactive items. Verify this and keep it so.

### Frontend
- Item panel "⋯" menu → **Stop selling (archive)**, with a confirm: "Toor dal will disappear from billing and the online shop. Stock left: 3.5 kg. You can restore it anytime."
- A Stock filter chip **Archived** lists those items, each with **Restore**.

---

## 3. Ratings (customer → store)

### 3.1 Data (migration 011)
`order_ratings`:
- `order_id TEXT PRIMARY KEY REFERENCES orders(id)`
- `tenant_id`, `store_id`, `customer_id`
- `stars SMALLINT CHECK (stars BETWEEN 1 AND 5)`
- `tags TEXT[]` (allowed: `fresh`, `quick`, `well_packed`, `polite`, `late`, `missing_item`, `wrong_item`, `damaged`)
- `comment TEXT` (≤ 500 chars)
- `store_reply TEXT NULL`, `store_replied_at NULL`
- `hidden BOOLEAN DEFAULT false` (platform admin only)
- `created_at`, `updated_at`

Store-level RLS. Customer reads and writes go through customer endpoints that filter by `customer_id`, and the public summary is read through a view or function (below).

`stores`: add `rating_avg NUMERIC(2,1) NULL`, `rating_count INT NOT NULL DEFAULT 0`. Update them in the same transaction as each rating insert/update. They're public numbers for store cards.

### 3.2 Backend
- **`POST /api/orders/{order_id}/rating`** (customer, own order only, status COMPLETED, within 14 days of completion). Upsert; editable for 24 h after the first submit.
- **`GET /api/market/stores/{slug}/ratings?page=`** (public): `{avg, count, distribution{1..5}, recent:[{stars, tags, comment, store_reply, created_at, customer_first_name}]}`.
  - Only show a comment publicly when `hidden=false`.
  - Never expose the phone or full name: first name only, or "Customer".
- **`GET /api/stores/{store_id}/ratings`** (owner, manager): the full list with order code.
- **`POST /api/stores/{store_id}/ratings/{order_id}/reply`** (owner, manager): `{reply}`, ≤ 300 chars, logs activity.
- Add `rating_avg`/`rating_count` to the store objects returned by `/api/market/stores` and `/api/market/stores/{slug}`.

### 3.3 Frontend
- **Shopper:**
  - On `OrderTrackingPage` when COMPLETED: a "How was your order?" card (5 stars, tag chips, comment).
  - In `OrdersListPage`: a "Rate" pill on completed, unrated orders.
  - Store card and `StorePage` header: "★ 4.3 (128)", hidden when count < 3 (too few to mean anything).
  - `StorePage`: a "Reviews" section.
- **Store:**
  - Today page: a small "Ratings this week ★4.5 (12)" line under the tiles, plus a "Needs you now" row for any 1–2★ rating in the last 3 days ("Ramesh rated 2★: missing item" → open).
  - A "Ratings" tab inside the **Orders** page with a reply box.

---

## 4. Help & "Report a problem" (customer ↔ store)

### 4.1 Data (migration 011)
`order_issues`:
- `id`, `tenant_id`, `store_id`, `order_id`, `customer_id`
- `kind TEXT CHECK IN ('missing_item','wrong_item','damaged_item','quality','late','other')`
- `item_ids TEXT[] NULL` (order_items ids)
- `message TEXT` (≤ 1000 chars)
- `photo_url TEXT NULL`: skip uploads in this round; keep the column for later
- `status TEXT CHECK IN ('open','in_progress','resolved','closed') DEFAULT 'open'`
- `resolution TEXT CHECK IN ('replaced','delivered_missing','apology','not_valid','other') NULL`
- `store_note TEXT NULL`, `resolved_by NULL`, `resolved_at NULL`
- `created_at`, `updated_at`

Store-level RLS.

### 4.2 Backend
- **`POST /api/orders/{order_id}/issues`** (customer, own order, status COMPLETED within 7 days, or OUT_FOR_DELIVERY/READY for `late`). Max 3 open issues per order.
- **`GET /api/orders/{order_id}/issues`** (customer, own).
- **`GET /api/stores/{store_id}/issues?status=`** (all store roles).
- **`POST /api/stores/{store_id}/issues/{id}`** `{status, resolution, store_note}` (owner, manager; staff may set `in_progress`). Logs activity.
- **Stock effects are explicit, never automatic.** If the store resolves `replaced` or `delivered_missing`, the UI offers "Record the goods given" → the existing `/stock/fix` (remove, reason "Given to customer for order #A7K2").
- No money movement of any kind (refunds are out of scope).

### 4.3 Frontend
- **Shopper:**
  - On `OrderTrackingPage`: a **Need help?** section with:
    - **📞 Call store** (`tel:` store phone);
    - **WhatsApp store** (`wa.me`, prefilled "Hi, about my order #A7K2 …");
    - **Report a problem** (pick type → pick items → message → submit).
  - Show the issue status and the store's note.
  - A simple **Help** page `/help` with short FAQs (how pickup codes work, delivery areas, cancelling before packing, contacting the store) and a link to My orders. Add it to the account menu and footer.
- **Store:**
  - In **Orders**, an **Issues** tab with a count badge. Each issue card shows the customer, phone with **Call/WhatsApp**, order items, problem, and buttons **Start** / **Resolve** (resolution + note).
  - Open issues count into the Orders sidebar badge and appear as red rows in Today's "Needs you now" ("Ramesh reported a missing item on #A7K2").

---

## 5. Health checks, worker heartbeat, monitoring (platform)

### 5.1 Data (migration 011)
`worker_heartbeats(name TEXT PRIMARY KEY, last_beat_at TIMESTAMPTZ, details JSONB)`. No RLS; grant to `cartpilot_app`.

### 5.2 Backend
- **`GET /healthz`:** returns 200 `{"ok":true}` if the process is up. No DB call.
- **`GET /readyz`:** returns 200 only if all of these hold:
  - a `SELECT 1` through the pool works (< 1 s timeout);
  - `rls_role_status()` is safe (the role can't bypass RLS);
  - the `worker_heartbeats.main` heartbeat is less than 90 s old;
  - the outbox backlog (`SELECT count(*) FROM outbox WHERE processed_at IS NULL`, or the equivalent column) is under 5000.
  Otherwise it returns 503 with which check failed. No secrets in the output.
- **Worker** (`backend/workers/run.py`): upsert the `main` heartbeat every loop (at most every 10 s), with `details` = last outbox batch size, expired holds, and last error message (truncated).
- **Startup:** move the embeddings training thread (`main.py` `_bg_embeddings`) into the worker loop (run once at worker start, then daily). The API must start in < 5 s.
- **Logging:** one structured log line per request (method, path template, status, ms, store_id if present). Log requests slower than 1 s at WARNING.
- **Error tracking:** add optional Sentry (`SENTRY_DSN` env; no-op when unset). Don't send request bodies or phone numbers (scrub them).
- `docker-compose.yml`: add `healthcheck` entries (API: `/readyz`; worker: the heartbeat age, checked with a small script) and `restart: unless-stopped`.
- `DB_POOL_MAX` default → 20. Document PgBouncer in the README deployment notes (no code needed).

### 5.3 Frontend
None, except that the store app footer's "Online" indicator should also turn amber when the API returns 503 on a lightweight `/healthz` ping after 2 failures.

---

## 6. Faster search + search by shop name (shopper)

### 6.1 Marketplace-wide search (`backend/marketplace/search.py::search_marketplace`)
Today a second query loads **all** matching rows from every store and groups and paginates in Python. Replace it with SQL that:
1. Filters `listing_search` (visible, store live, text match, category/brand/price/in-stock filters).
2. Applies a **bounding box** before any distance maths when `lat/lng/radius_km` are given:
   `store_lat BETWEEN lat ± radius/111 AND store_lng BETWEEN lng ± radius/(111·cos(lat))`.
   Then computes exact haversine distance in SQL and filters `<= radius`.
3. Picks the **best offer per product** with `DISTINCT ON (product_id)`, ordered by availability rank → distance → price, and counts offers per product with a window function.
4. Sorts (relevance via `ts_rank`, price, distance) and **paginates in SQL** (`LIMIT/OFFSET`). Get the total with `COUNT(*) OVER ()` on the grouped set.

Keep the exact response shape the frontend uses today (`products/items`, `offers`, `best_offer`, `unit`, `price_unit_qty`, `pack_options`, `total`, `page`).

If the full offers list per product is still needed on the card, return at most 3 offers per product (second query limited to the product ids on the page).

Also:
- Add composite index `listing_search (visible, store_status, category_id)` and `listing_search (store_lat, store_lng) WHERE visible`.
- **Cache:** in-process TTL cache (60 s) for `/api/market/categories`, `/api/market/suggest`, and search pages with identical params (rounded lat/lng to 2 decimals). Cap memory at ~500 entries (LRU).
- **Target:** p95 under 300 ms for 50 stores × 3,000 items on a laptop Postgres. Write a small seed script `scripts/seed_search_load.py` that creates fake listings for checking; the owner runs it.

### 6.2 Search by shop name
- **`GET /api/market/stores?q=&lat=&lng=&radius_km=`:** `q` matches `stores.name` with trigram similarity (index already exists) or `ILIKE '%q%'`. Sort by similarity, then distance.
- **Shopper UI:** the store list page and header search get a "Shops" section. Typing a shop name shows matching shops (name, area, distance, ★ rating) above products. The suggest endpoint already returns stores; make sure the dropdown shows them with a shop icon and links to `/s/{slug}`.

---

## 7. Notifications

### 7.1 Store: new-order alerts when the app isn't on screen (Web Push)
- Backend:
  - add `pywebpush`;
  - VAPID keys from env (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`); the feature is off when unset;
  - table `push_subscriptions(id, user_id, store_id, endpoint UNIQUE, p256dh, auth, user_agent, created_at, last_ok_at, disabled_at)` with store-level RLS.
- Endpoints:
  - `POST /api/stores/{id}/push/subscribe`
  - `DELETE /api/stores/{id}/push/subscribe`
  - `GET /api/push/vapid-public-key`
- **Sending:** the worker consumes the existing `order.changed` outbox events. When an order enters CONFIRMED or RESERVED, it sends a push to all subscriptions of members of that store:
  - title "New order ₹420";
  - body "Ramesh · Pickup · 4 items";
  - url `/store-admin/orders?tab=new`.
  New `order_issues` and 1–2★ ratings push too.
  On HTTP 404/410, set `disabled_at`. Never block order creation on a push.
- Frontend:
  - a service worker `client/public/sw.js` that only handles `push` and `notificationclick`;
  - Settings → Notifications: **Get order alerts on this device** (asks permission, subscribes) and **Send test alert**.
- If push isn't configured or the browser doesn't support it, hide the option. The in-app alert (spec 11 §4) stays as is.

### 7.2 Customer: order status
- **Store side:** on each status change in the Orders page, show a one-tap **"Tell customer on WhatsApp"** with a prefilled message for that status (accepted / ready for pickup with code reminder / out for delivery / delivered). It's a `wa.me` link, with no API.
- **Shopper side:** `OrderTrackingPage` polls every 20 s while the order is open. If the browser allows notifications and the tab is in the background, show a local notification on status change ("Your order is ready for pickup"). No server push for customers in this round.

---

## 8. Staff management additions

### 8.1 Backend
- **Change role:** `PATCH /api/stores/{store_id}/members/{membership_id}` `{role}` (owner only).
  - Can't change your own role.
  - Can't remove the last owner.
  - Logs `team_change`.
- **Reset staff password:** `POST /api/stores/{store_id}/members/{membership_id}/reset-password` (owner only) → generates a 8-char temporary password (letters+digits), stores the hash, sets `users.must_change_password=true`, returns the temp password **once** in the response. Logs activity (without the password).
- **Change own password:** `POST /api/auth/change-password` `{current, new}` (min 8). Clears `must_change_password`.
- **Log out all devices:**
  - migration adds `users.token_version INT NOT NULL DEFAULT 0` and `users.must_change_password BOOLEAN NOT NULL DEFAULT false`;
  - `create_access_token` puts `tv` in staff JWTs, and `current_staff` rejects tokens whose `tv` ≠ the current `token_version`;
  - `POST /api/stores/{store_id}/members/{membership_id}/logout-all` (owner) and `POST /api/auth/logout-all` (self) increment it;
  - removing a member also increments it.
- **Login when must_change_password:** login succeeds, but `/me` returns `must_change_password: true`. Every store route except `/auth/change-password` and `/auth/me` returns 403 `PASSWORD_CHANGE_REQUIRED`.

### 8.2 Frontend
- **Staff → Team:** each member row gets a role dropdown (owner only), **Reset password** (shows the temp password in a copyable box with "Share it with them in person or on WhatsApp"), and **Log out their devices**.
- After login, if `must_change_password`, route to a simple "Set your new password" screen before anything else.
- **Account menu:** **Change password**, **Log out of all devices**.

---

## 9. Rate limiting (platform)

- Add a small in-process limiter middleware (sliding window per key) in `backend/core/ratelimit.py`. It needs to work per instance only (document that a shared Redis limiter is needed with several instances).
- Limits (429 with `Retry-After`):

  | Route | Key | Limit |
  |---|---|---|
  | `POST /api/auth/otp/request` | IP | 20 / hour (the per-phone 5/h already exists) |
  | `POST /api/auth/otp/verify` | phone | 10 / 15 min, then lock 15 min |
  | `POST /api/auth/login` | IP + email | 10 / 15 min |
  | `/api/market/search`, `/suggest`, `/stores` | IP | 120 / min |
  | `/api/market/assistant/chat` | IP | 20 / min |
  | `POST /api/orders` | customer | 10 / 10 min |
  | `POST /api/orders/{id}/issues`, `/rating` | customer | 10 / hour |
  | Store app routes | user | 600 / min (sanity cap only) |

- Read the client IP from `X-Forwarded-For` only when `TRUST_PROXY=true`.
- The frontend shows the server message on 429 ("Too many tries, please wait a minute").

---

## 10. Smaller additions (do after 1–9)

1. **Buy again (shopper):**
   - `OrdersListPage` and `AccountPage` get a "Buy again" button on completed orders. It re-adds the items to the cart from the same store, re-reading live prices and stock (reuse the cart handoff logic in `CartPage.tsx`). Loose items reuse the same pack size if it's still offered.
   - Account page section "Your regulars": the top 10 items by count from the customer's completed orders at their last store.
2. **Saved addresses (shopper):**
   - `customer_addresses(id, customer_id, label, line1, landmark, city, pincode, lat, lng, is_default, created_at)` (customer-scoped).
   - CRUD under `/api/customers/me/addresses`.
   - The checkout picker uses it; the last used address becomes the default.
3. **Bill for online orders (shopper):**
   - `GET /api/orders/{id}/bill` (own order, COMPLETED). A printable HTML bill: store name, address, GSTIN if set, order code, date, items with pack labels, tax breakup per rate from the stored line tax fields, total.
   - The order page gets a "View bill" link. **No payment details beyond "Paid online / Paid at store"**.
4. **Account & privacy (shopper):**
   - **Delete my account:** it anonymises the customer row (phone → `deleted:<id>`, name null), cancels nothing that's already completed, and is blocked while an order is open.
   - Privacy policy and terms pages (static; placeholder text marked "to be reviewed").
5. **Thermal printer receipts (store):** a print stylesheet for 58 mm and 80 mm receipt widths (Settings → Receipt → paper width), used by the counter "Print slip" and the order packing slip. Use `@page` size rules; no native printer drivers.
6. **Supplier returns (store):**
   - In Buying → Deliveries, add **Return to supplier**: pick items and qty → `record_movement(type="RETURN_TO_SUPPLIER" or the closest existing type)` → reduces supplier dues.
   - Add `supplier_returns(id, store_id, supplier_id, items JSONB, value_paise, note, created_by, created_at)`, which the dues calculation subtracts.
7. **Data export (store):** Settings → Data → download CSVs (items with stock, sales by day, bills with lines for a date range, expenses, supplier dues). Owner only. Stream with `StreamingResponse`.

---

## 11. Build order

1. Migration `011_gaps.sql` (all tables/columns above) + API client methods.
2. **Add item** + **Archive/Restore** (sections 1–2).
3. **Ratings** (section 3).
4. **Help & Report a problem** (section 4).
5. **Health checks, heartbeat, startup cleanup, logging, docker healthchecks** (section 5).
6. **Search rewrite + shop-name search** (section 6) + the load seed script.
7. **Staff additions** (section 8).
8. **Rate limiting** (section 9).
9. **Notifications** (section 7: Web Push for store, WhatsApp prompts, customer local notifications).
10. **Smaller additions** (section 10), in the listed order. Stop and report if time runs short.
11. Final pass: glossary wording, 360 px check on new screens, empty/loading states, `tsc --noEmit`, Python parse. Write a short hand-over note in `docs/specs/progress/GAPS_REPORT.md`: what's done, what's not, anything the owner must configure (VAPID keys, Sentry DSN, `TRUST_PROXY`).

---

## 12. Acceptance checklist

**Add / archive item**
- [ ] Scanning a barcode that exists in the master catalog pre-fills the item. One already in the shop opens it instead of duplicating.
- [ ] A loose item added with "₹160 per kg, 42.5 kg" shows as ₹160/kg and 42.5 kg everywhere, and its OPENING movement is 42,500 g.
- [ ] Archived items vanish from billing search, top items, Stock lists (except Archived) and the online shop, and come back on Restore (unlisted).
- [ ] No hard delete endpoint exists.

**Ratings**
- [ ] Only the order's customer can rate, only after COMPLETED, within 14 days, once (editable 24 h).
- [ ] The store average updates immediately. Public reviews never show phone numbers or full names. The rating is hidden when count < 3.
- [ ] The owner can reply. A low rating shows in Today's "Needs you now".

**Help & issues**
- [ ] The customer can call/WhatsApp the store and report a problem on their own completed order. The store sees it in Orders → Issues with Call/WhatsApp.
- [ ] Resolving never changes stock or money by itself. "Record the goods given" goes through the stock ledger.

**Health & monitoring**
- [ ] `/healthz` is always fast. `/readyz` returns 503 when the DB is down, the worker heartbeat is > 90 s old, or the app role can bypass RLS.
- [ ] The API starts in < 5 s (embeddings moved to the worker).

**Search**
- [ ] Same results/shape as before on a small dataset. On the seeded 50×3,000 dataset, search p95 < 300 ms and no query loads all matching rows.
- [ ] Typing a shop name shows that shop in results/suggestions with distance and rating.

**Staff**
- [ ] The owner can change roles (never removing the last owner), reset a staff password (forced change on next login), and log out a member's devices (old tokens get 401).

**Rate limits**
- [ ] Hitting the OTP verify limit returns 429 with `Retry-After`, and the UI shows a friendly message.

**Notifications**
- [ ] With VAPID keys set and permission granted, a new order produces a device notification even when the store app tab is closed (browser still running). Clicking it opens Orders → New.
- [ ] Each order status change offers "Tell customer on WhatsApp" with the right message.

**General**
- [ ] Nothing in this round touches online payment or refund code paths.
- [ ] No commits/pushes. No test suites run without the owner's OK. `tsc --noEmit` passes.
