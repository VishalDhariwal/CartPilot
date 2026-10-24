# 11 — Store App: Pages, Components & Build Plan

**For:** the implementing agent
**Scope:** the store owner/staff app (`/store-admin/*`) plus the backend it needs. The shopper website is out of scope, except the "online shop paused" check at order time.
**Replaces:** `10_CONTROL_TOWER_AND_SIMPLE_STORE_PAGES.md`. Everything useful from spec 10 is folded in here; where they differ, this file wins.

The app is for an Indian kirana owner whose day looks like: open the shop → bill customers all day → handle online orders → order stock from the wholesaler on WhatsApp → count the cash drawer at night. Every page must make one of those jobs faster or more trustworthy. If a feature doesn't, leave it out.

Read sections 0–3 fully before writing code. Section 15 gives the build order.

---

## 0. Ground rules

1. **Don't commit or push anything.** The owner does all git work himself.
2. **Don't run test suites without the owner's permission.** `node_modules/.bin/tsc --noEmit -p .` (from `cartpilot-merchant/`) and Python `ast.parse` checks are fine.
3. **Use the existing calculation code. Don't write new formulas for the same thing.**
   - Money and quantities: `backend/core/pricing.py` (`line_total`, `round_to_rupee`, `allocate_discount`) and `client/src/lib/pricing.ts` (`lineTotal`, `formatQty`, `rupees`).
   - Online availability: `backend/inventory/availability.py` (`compute_availability`, `effective_buffer`, `normalize_pack_options`, `pack_label`).
   - Stock changes only via `backend/inventory/service.py::record_movement`. Never `UPDATE stock_levels` yourself.
   - Sales velocity: `backend/ops_agent/forecasting.py::compute_sales_velocity`.
4. **Loose goods are stored in grams/ml.** `price_unit_qty` and `cost_unit_qty` are 1000 for them (price per kg/L). Show every quantity with `formatQty(qty, unit)` ("750 g", "42.5 kg", "12 pcs"). Never show a raw `1200`.
5. **Store isolation and roles.** Every query runs inside `transaction(tenant_id=..., store_id=...)`. Every route uses `require_store_access({...})`. New tables get RLS + FORCE RLS with the same store-level policy as migration 007, and grants to `cartpilot_app`. Roles: `owner`, `manager`, `staff`.
6. **Hide data on the server, not just in the UI.** If a role must not see a number, the API returns `null` for it.
7. **"Today" means the store's timezone** (`stores.timezone`, default `Asia/Kolkata`). In SQL: `(COALESCE(x.occurred_at, x.created_at) AT TIME ZONE tz)::date`. Counter sales use `pos_sales.sold_at` (offline bills carry the real time).
8. **Never show fake numbers.** If something can't be computed (no cost set, no sales yet, too little data), show "—" with one short reason. Never ₹0, 0% or 100% as a stand-in.
9. **Keep files small.** No page component over ~400 lines. Put pieces in `client/src/components/store-admin/<page>/...`.
10. **WhatsApp = links only.** Use `https://wa.me/<number>?text=<encoded>` and `tel:` links. No WhatsApp Business API, no SMS provider.

### Defaults decided for this round
- All 9 pages are in.
- **Money** is built in two parts: Part A (Close the day, Sales, Profit) first, then Part B (Expenses, Supplier dues, Returns list, GST export). Udhaar khata is only a "coming soon" tab.
- **Hold bill** (Billing) is in. **Offers/coupons** (Online shop) are out, so don't build them.
- **Today's brief** is rule-based (templates over real numbers). No LLM calls.
- **Ask** is the last phase and optional. It's rule-based too.
- **Hindi/Hinglish** is out. Keep all UI strings in one place per page (a `copy` object at the top of each page file) so translation is easy later.

---

## 1. Navigation

### 1.1 Desktop sidebar (`StoreAdminLayout.tsx`, replace `NAV_GROUPS`)

| Item | Route | Roles | Badge |
|---|---|---|---|
| **Today** | `/store-admin` | all | red dot if "Needs you now" has a red row |
| **Billing** | `/store-admin/pos` | all | — |
| **Orders** | `/store-admin/orders` | all | waiting orders (New + Packing); red if > 0 |
| **Stock** | `/store-admin/stock` | all | out-of-stock listed items |
| **Money** | `/store-admin/money` | owner, manager | amber dot if yesterday wasn't closed |
| *More* (collapsible) | | | |
| ↳ Buying | `/store-admin/buying` | owner, manager | deliveries due today |
| ↳ Online shop | `/store-admin/online-shop` | owner, manager | "Paused" pill when online orders are paused |
| ↳ Staff | `/store-admin/staff` | owner (managers: read-only activity) | unusual-activity count |
| ↳ Settings | `/store-admin/settings` | owner | — |
| ↳ Setup wizard | `/store-admin/onboarding` | owner | hide once onboarding is complete |

The header has two global controls on every page: the **Approvals bell** (section 11) and the **Ask** button (section 13; hide it until phase 12 is done).

Footer: keep the sync status, the failed-offline-bills link, View storefront and the account menu.

### 1.2 Mobile (< 768 px)
Bottom tab bar: **Today · Billing · Orders · Stock · More**. Money goes inside "More" for owner/manager on mobile, and the Orders badge shows on the tab. The sidebar is hidden on mobile.

### 1.3 Routes (`App.tsx`)
New: `/store-admin` → `TodayPage`, `/store-admin/stock`, `/store-admin/money`, `/store-admin/buying`, `/store-admin/online-shop`, `/store-admin/staff`.

Redirects, so old links don't break:
- `/store-admin/inventory`, `/store-admin/products`, `/store-admin/counts` → `/store-admin/stock`
- `/store-admin/procurement` → `/store-admin/buying`
- `/store-admin/team` → `/store-admin/staff`
- `/store-admin/ops` stays as the full "Suggestions" list and is linked from the Approvals bell.

Guard each route with the existing `RequireStoreRole`, using the roles from 1.1.

---

## 2. Words and look

### 2.1 Glossary (UI text only; code names stay as they are)

| Never show | Show instead |
|---|---|
| SKU | item |
| on_hand | in stock |
| reserved | held for online orders |
| available_qty | can sell online |
| online_buffer | keep back for counter |
| max_online_qty | max sold online |
| PO / purchase order | order to supplier |
| GRN | receive goods |
| ROP / reorder point | reorder when below |
| ADS / velocity | sells per day |
| dead / slow stock | not selling |
| markdown | discount |
| void | cancel bill |
| CONFIRMED / RESERVED | New |
| PICKING | Packing |
| READY_FOR_PICKUP | Ready for pickup |
| OUT_FOR_DELIVERY | On the way |
| COMPLETED | Done |
| EXPIRED | Payment timed out |

### 2.2 Numbers and time
- Money: `₹12,430` (Indian grouping; paise only when non-zero).
- Quantities: always `formatQty`.
- Time: "7 min ago", "Today 6:41 pm", "Yesterday", "Mon 21 Oct".

### 2.3 Look
- Reuse the existing shadcn components and the emerald/slate palette. No new UI library. Charts: use whatever is already installed (`components/ui/chart.tsx` wraps Recharts). Bar and line charts only, no pies.
- **Stat tile:** white card, small grey label, big number (`text-3xl font-extrabold`), one grey helper line. Every tile is tappable and opens the list behind it. Max 4 tiles per page.
- **Colour = status only:** green fine, amber act soon, red act now.
- **One main button per card.** Everything else goes in a "⋯" menu.
- Lists, not wide tables. Must work at 360 px with no horizontal scroll. Buttons at least 44 px tall.
- Every list has an empty state that says what to do next. Loading uses skeletons, not spinners.

---

## 3. Data model changes — `ops/migrations/010_store_app_pages.sql`

Write it idempotently (`IF NOT EXISTS`). Every new table gets: `tenant_id`, `store_id`, RLS + FORCE RLS with the migration 007 policy, an index on `(store_id, created_at DESC)` or the obvious lookup, and grants to `cartpilot_app`.

1. **Cost snapshots** (needed for honest profit):
   - `pos_sale_items`: `cost_paise INT NULL`, `cost_unit_qty INT NOT NULL DEFAULT 1`.
   - `order_items`: `cost_paise INT NULL`, `cost_unit_qty INT NOT NULL DEFAULT 1`.
   - Fill them at write time: `backend/pos/routes.py` already computes `cost_paise`/`cost_unit_qty` per line in `_price_bill`, so add them to the `INSERT INTO pos_sale_items`. In `backend/orders/service.py::create_customer_order`, read `sp.cost_paise, sp.cost_unit_qty` and store them on each item.
   - **No backfill** of old rows. Old sales count as "cost unknown" (the coverage % shows it).
2. **`store_activity`** (who did what): `id, tenant_id, store_id, actor_user_id NULL, actor_name TEXT, actor_role TEXT, action TEXT, entity_type TEXT, entity_id TEXT NULL, summary TEXT, amount_paise INT NULL, details JSONB, created_at`. Index `(store_id, created_at DESC)` and `(store_id, actor_user_id, created_at DESC)`.
3. **`day_closings`**: `id, tenant_id, store_id, business_date DATE, opening_cash_paise, cash_sales_paise, cash_from_online_paise, cash_refunds_paise, cash_expenses_paise, cash_supplier_payments_paise, expected_cash_paise, counted_cash_paise, difference_paise, kept_in_drawer_paise, upi_paise, card_paise, note TEXT, status ('closed','reopened'), closed_by, closed_at, reopened_by NULL, reopened_at NULL`. `UNIQUE (store_id, business_date)`.
4. **`expenses`**: `id, tenant_id, store_id, spent_on DATE, category TEXT CHECK IN ('rent','electricity','salary','transport','tea_snacks','repairs','packaging','other'), amount_paise INT > 0, paid_from TEXT CHECK IN ('cash','upi','bank'), note TEXT, created_by, created_at, deleted_at NULL, deleted_by NULL`. Soft delete only.
5. **`supplier_payments`**: `id, tenant_id, store_id, supplier_id, amount_paise > 0, paid_from ('cash','upi','bank','cheque'), paid_on DATE, reference TEXT, note TEXT, created_by, created_at, deleted_at NULL`.
6. **`approval_requests`**: `id, tenant_id, store_id, kind TEXT CHECK IN ('discount_over_limit','cancel_bill','return','price_override'), requested_by, requested_by_name, payload JSONB, amount_paise INT NULL, status ('pending','approved','rejected','expired','used'), decided_by NULL, decided_at NULL, decision_note TEXT, expires_at, used_at NULL, created_at`.
7. **`orders`**: add `collected_mode TEXT NULL CHECK IN ('cash','upi','card')`. It records how a pay-at-store order was paid when it's handed over.
8. **`stores.settings` keys** (no column change; validate in `tenancy/routes.py::_validate_store_settings`):
   - `online_paused: bool`, `online_paused_note: str`
   - `owner_whatsapp: str` (10-digit Indian mobile)
   - `evening_summary_hour: int (0–23, default 21)`
   - `void_alert_per_hour: int (default 3)`
   - `staff_can_see_money: bool (default false)`
   - `staff_can_return: bool (default false)`
   - `close_day_reminder: bool (default true)`

### 3.1 Activity helper — `backend/core/activity.py`

```python
def log_activity(conn, store_ctx, *, action, summary, entity_type=None, entity_id=None,
                 amount_paise=None, details=None) -> None
```

It inserts one `store_activity` row (actor from `store_ctx.user_id`, name and role from the membership), and must never raise into the caller: wrap it in a savepoint and log errors. Call it from:

| Where | action | summary example |
|---|---|---|
| POS sale with discount > 0 or a price override | `bill_discount` / `price_override` | "Raju gave ₹20 discount on bill #8F2A" |
| POS return / cancel bill (`pos/routes.py` returns endpoint) | `bill_return` / `bill_cancel` | "Sunita cancelled bill #8F2A (₹480): billed twice" |
| Flagged bill marked OK | `bill_reviewed` | |
| Product price/listing edit (`catalog/routes.py` PATCH, bulk listing, bulk price) | `price_change` / `listing_change` | "Vishal changed Sugar ₹44 → ₹46/kg" |
| Stock fix / count applied | `stock_fix` / `stock_count` | "Raju fixed Toor dal: −1.2 kg (damaged)" |
| Order transitions by staff, cancel | `order_status` / `order_cancel` | "Order #A7K2 marked Ready" |
| Goods received | `goods_received` | "Received 50 kg Toor dal from Sharma Traders" |
| Day close / reopen | `day_close` / `day_reopen` | "Day closed: cash short ₹40" |
| Expense add/delete | `expense_add` / `expense_delete` | |
| Supplier payment | `supplier_paid` | |
| Approval decided | `approval_approved` / `approval_rejected` | |
| Team add/remove/role change, settings change | `team_change` / `settings_change` | |

Ordinary sales are **not** logged here (they're already in `pos_sales`). That keeps the log readable.

---

## 4. Global: incoming order alert (every page, every role)

**No online order may sit unseen.**

### Backend
`GET /api/stores/{store_id}/orders/inbox-summary` in `backend/orders/routes_store.py` (all roles):

```json
{
  "waiting_count": 3, "packing_count": 1, "ready_count": 2,
  "oldest_waiting_minutes": 7,
  "latest": [{"id": "ord_…", "short_code": "A7K2", "customer_name": "Ramesh",
              "customer_phone": "+919812345678", "fulfillment": "delivery",
              "total_paise": 42000, "payment_status": "paid", "item_count": 4,
              "created_at": "…"}],
  "server_time": "…"
}
```

`waiting` = CONFIRMED + RESERVED, `packing` = PICKING, `ready` = READY_FOR_PICKUP + OUT_FOR_DELIVERY. The `latest` list holds the 5 newest waiting orders. It never includes the pickup code. Do it with one `COUNT(*) FILTER` query plus one `LIMIT 5` query.

### Frontend
- `client/src/hooks/useOrderInbox.ts`: polls every 10 s while visible and every 60 s when hidden. Remembers alerted order ids (memory + `sessionStorage` in try/catch). Exposed through a context provider in `StoreAdminLayout`, so there's one poller for the whole app.
- `components/store-admin/NewOrderAlert.tsx`:
  - **Sticky banner** while `waiting_count > 0`: "🛎 2 new orders waiting · oldest 7 min", with **[View orders]** and **[📞 Call Ramesh]** for the newest one. It turns **red** at 10+ minutes ("Customer waiting 10+ min").
  - **On each new order:** a toast (name, ₹ total, pickup/delivery, Call, Open), a chime, and the tab title `(2) New orders · CartPilot`.
  - **Sound unlock:** a one-time "🔔 Turn on order sound" button. Store `order_sound=on` in localStorage (try/catch). Ship `client/public/sounds/new-order.mp3` (< 30 KB).
  - Use browser Notifications if permission is granted (ask from Settings → Notifications only, never on page load).
  - On **Billing**, render it as a slim top bar plus a bottom-left toast so the bill is never covered.

---

## 5. Page: Today (`/store-admin`) — "Is my shop okay, and what do I do next?"

New `pages/store-admin/TodayPage.tsx`. One API call, refreshed every 30 s, and immediately when the order inbox count changes. Replaces `StoreOverviewPage`; delete that file unless the onboarding wizard needs it.

### 5.1 Components (top to bottom)

1. **`TodayHeader`:** "Good evening, Vishal" · store name · status chips:
   - **Online shop: Open/Paused**, tappable for owner/manager to toggle `online_paused` with a confirm dialog.
   - **Synced / N bills waiting to sync** (from `useOfflineSync`).
   - Date.
2. **`TodayTiles`** (4 tiles):

   | Tile | Value | Helper line | Tap → |
   |---|---|---|---|
   | Sales today | counter + online − refunds | "Counter ₹9,800 · Online ₹2,600" | Money → Sales |
   | Approx profit | see 8.3 | "cost known for 82% of sales" | Money → Profit |
   | Online orders | waiting count | "11 done today" | Orders |
   | Stock alerts | low count · out count | "7 low · 2 out" | Stock (low filter) |

   Staff see only the Online orders and Stock alerts tiles, unless `staff_can_see_money` is on.
3. **`NeedsYouNow`:** one list, red rows first, then by age. Max 6 rows, then "See all". Exactly one button per row:

   | Source | Row | Button → |
   |---|---|---|
   | orders waiting | "3 online orders waiting (oldest 12 min)" | Orders → New |
   | pickup ready > 30 min | "Ramesh hasn't collected #A7K2 (45 min)" | **Call** (tel:) |
   | pending approvals | "2 requests need your OK" | opens the Approvals bell |
   | running out (ops `stockout_risk`, or low with sales) | "Toor dal: 1.2 kg left, sells 3 kg/day" | Buying → Shopping list |
   | failed offline bills (client-side `failedCount`) | "2 offline bills didn't save" | Billing `?failed=1` |
   | flagged bills | "3 bills need a check" | Billing → Recent bills |
   | expiring ≤ 7 days / expired | "Amul curd batch expires in 2 days" | Stock → Expiring |
   | negative stock | "Maggi shows −2 pcs, count it" | Stock item panel → Fix stock |
   | yesterday not closed | "Yesterday's cash wasn't closed" | Money → Close the day |
   | supplier due ≤ 3 days / overdue | "₹18,400 due to Sharma Traders on Mon" | Money → Supplier dues |
   | unusual staff activity | "4 bills cancelled by Raju in the last hour" | Staff → Activity |

4. **`TodayBrief`:** 3 lines max, built by rules from real numbers (section 5.3). Each line has a **Why?** that expands to show the numbers it came from.
5. **`ApprovalsCard`:** top 3 pending approvals, with Approve/Reject inline (owner/manager only; see section 11).
6. **Two short lists side by side (stacked on mobile):**
   - **Running out** (top 5): name · `formatQty(on_hand)` · "~2 days left". Button: **Make shopping list**.
   - **Not selling** (top 5 by money stuck, owner/manager only): name · stock · "no sale in 45 days" · ₹ stuck. Header: "₹8,200 stuck in items nobody bought".
7. **`RecentActivity`:** last 5 `store_activity` rows, with "See all" → Staff → Activity.
8. **`CloseDayPrompt`:** after 7 pm store time (or `evening_summary_hour − 2`), a card "Close today's cash" → Money → Close the day. Once the day is closed, it becomes "Send today's summary on WhatsApp" (section 8.6).

### 5.2 Backend — `GET /api/stores/{store_id}/today` (new `backend/storeapp/today.py`)

Create a new package `backend/storeapp/` for the endpoints in this spec and register its routers in `backend/main.py`.

Response:

```json
{
  "store": {"name": "…", "timezone": "Asia/Kolkata", "online_paused": false, "is_open_now": true},
  "viewer": {"role": "owner", "can_see_money": true, "name": "Vishal"},
  "today": {"sales_paise": 1243000, "counter_paise": 1001000, "online_paise": 242000,
            "refunds_paise": 0, "bills": 86, "avg_bill_paise": 11640,
            "profit_paise": 210000, "profit_cost_coverage_pct": 82.0,
            "vs_same_weekday_pct": 8.2},
  "orders": {"waiting": 3, "packing": 1, "ready": 2, "done_today": 11, "oldest_waiting_minutes": 12},
  "stock": {"low": 7, "out": 2, "not_selling": 18, "not_selling_value_paise": 820000, "expiring_7d": 3},
  "needs_you": [{"kind": "orders_waiting", "severity": "red", "text": "…", "link": "/store-admin/orders?tab=new", "meta": {}}],
  "brief": [{"text": "…", "why": {"…": "…"}}],
  "running_out": [{"product_id": "…", "name": "…", "unit": "g", "on_hand": 1200, "per_day": 3000, "days_left": 0.4}],
  "not_selling": [{"product_id": "…", "name": "…", "unit": "piece", "on_hand": 40, "value_at_cost_paise": 160000, "days_no_sale": 45}],
  "approvals_pending": 2,
  "activity": [ /* 5 rows */ ],
  "yesterday_closed": true,
  "generated_at": "…"
}
```

- Money fields are `null` when the viewer can't see money.
- `vs_same_weekday_pct`: today so far vs the average of the same weekday over the last 4 weeks, **up to the same time of day**. Null if fewer than 2 past weekdays have sales.
- Cache it per store for 15 s (in-process dict). Bust the cache on the store's own writes when easy.
- `needs_you` rows for failed offline bills are added client-side.

### 5.3 Brief rules (`backend/storeapp/brief.py`)
Pick up to 3, in this priority order. Only include a line if its condition holds:
1. Orders waiting > 10 min → "3 online orders are waiting; the oldest for 12 minutes."
2. Sales vs same weekday is at least ±10% (needs ≥ 2 data points) → "Sales are 12% below a usual Tuesday at this time."
3. A top-10 seller (by 28-day qty) will run out within 2 days → "Toor dal will run out in about 2 days (1.2 kg left, sells 3 kg/day)."
4. Cash short/excess > ₹100 on the last closing → "Yesterday's cash was ₹240 short."
5. Supplier payment due ≤ 2 days → "₹18,400 is due to Sharma Traders on Monday."
6. Not-selling value > ₹5,000 → "₹8,200 is stuck in 18 items with no sale for 30+ days."

`why` holds the numbers used (e.g. `{"on_hand": "1.2 kg", "per_day": "3 kg", "days_left": 0.4}`).

---

## 6. Page: Billing (`/store-admin/pos`) — keep it; small additions

`PosScreen.tsx` already has the scan/search, most-sold grid, loose weighing, server-quoted totals, discount, round-off, UPI confirm, offline queue, recent bills, returns/cancel and failed offline bills. **Don't rework it.** Add:

1. **Hold bill** (client-only):
   - A "Hold" button on the bill puts the current cart (lines, discount, payment mode) into `localStorage['cartpilot_held_bills:<storeId>']` (try/catch, max 5, oldest dropped with a warning).
   - A "Held (2)" chip above the bill opens a list (time held, item count, ₹ estimate) with **Resume** and **Delete**.
   - Resuming re-quotes from the server (prices may have changed; the existing quote flow handles it).
   - Holding never touches stock.
2. **Ask owner** (approvals, section 11):
   - When staff enter a discount above `max_staff_discount_paise`, show **[Ask owner]**. It creates an `approval_requests` row (`discount_over_limit`, payload = cart signature + discount) and shows "Waiting for owner…", polling every 5 s.
   - When it's approved, the sale is sent with `approval_id`. The server checks the approval is `approved`, belongs to this store, isn't used or expired, and matches the amount, then marks it `used` in the same transaction.
   - Same flow for staff **Cancel bill** and **Return** when `staff_can_return` is false.
3. **Order alert** as a slim top bar (section 4).
4. **Pay-at-store pickups:** handing over a RESERVED order at the counter must ask cash/UPI/card and store `orders.collected_mode`.
5. Copy pass using the glossary (e.g. "Void whole bill" → "Cancel whole bill").

### Backend changes
- `pos/routes.py`:
  - Accept an optional `approval_id` on sales and returns. Validate and consume it.
  - Today the server rejects staff discounts over the limit. Keep that, but allow them when a valid approval is attached.
  - Insert `cost_paise`/`cost_unit_qty` on `pos_sale_items`.
  - Call `log_activity` (section 3.1).
- Allow the RESERVED → COMPLETED transition endpoint to take `collected_mode`.

---

## 7. Page: Orders (`/store-admin/orders`) — "Who's waiting, and who do I call?"

Rewrite `StoreOrdersBoard.tsx` as an action list.

### 7.1 Tabs (each shows a count; default = first non-empty tab)

| Tab | Statuses | Main button |
|---|---|---|
| **New** | CONFIRMED, RESERVED | CONFIRMED: **Accept & start packing** → PICKING. RESERVED: **Customer collected** (code + payment mode) → COMPLETED |
| **Packing** | PICKING | pickup: **Ready for pickup** → READY_FOR_PICKUP; delivery: **Out for delivery** → OUT_FOR_DELIVERY |
| **Ready / On the way** | READY_FOR_PICKUP, OUT_FOR_DELIVERY | pickup: **Handed over** (6-digit code) → COMPLETED; delivery: **Delivered** → COMPLETED |
| **Done today** | COMPLETED / CANCELLED / EXPIRED today | view only |

Only show buttons the state machine allows (`backend/orders/state_machine.py`, actor `staff`). There's a search box for order code, name or last 4 phone digits.

### 7.2 Order card (`components/store-admin/orders/OrderCard.tsx`)
1. **Header:** `#A7K2` · Pickup/Delivery chip · "7 min ago" (amber after 10 min, red after 20 min in New/Packing).
2. **Customer block (large):**
   - Name (or "Customer").
   - Phone in big text (`98123 45678`).
   - **📞 Call** (`tel:`) and **WhatsApp** (`wa.me`, prefilled: "Namaste {name}, your order #A7K2 from {store} is {status in words}.").
   - Delivery: full address + **Map** (`https://maps.google.com/?q=lat,lng`), and the slot ("Today 6–7 pm").
3. **Items:** name · pack label for loose items ("2 x 500 g" from `order_items.pack_label`) or "× 3" · line total.
4. **Money:** total · **Paid online** (green) / **Pay at store** (amber).
5. **Main button**, full width on mobile.
6. **⋯ menu:**
   - **Cancel order:** reason is required, and the dialog shows a Call button with the line "Call the customer first".
   - **Print packing slip:** print-only HTML, then `window.print()`.
   - **Copy phone.**

### 7.3 Backend (`orders/routes_store.py`)
- `list_store_orders`:
  - Add a `?tab=new|packing|ready|done_today` filter.
  - Add `o.slot_start, o.slot_end, o.collected_mode`, and for items `oi.pack_label, oi.price_unit_qty, p.unit`.
  - Keep `LIMIT 100`.
- **Phone privacy:** for orders closed (COMPLETED/CANCELLED/EXPIRED) more than 30 days ago, return the phone masked (`98xxxxx678`), done server-side.
- Transitions call `log_activity`.

---

## 8. Page: Money (`/store-admin/money`) — "How much did I make, and does the cash match?"

Owner and manager only (staff only if `staff_can_see_money`). Tabs: **Close the day · Sales · Profit · Expenses · Supplier dues · Returns · GST · Udhaar (soon)**.

### Part A (build first)

#### 8.1 Close the day
The card shows today (or a picked date that isn't closed yet):

| Line | Source |
|---|---|
| Opening cash | previous closing's `kept_in_drawer_paise`. If there's no previous closing, the owner types it once |
| + Cash sales | Σ `pos_sales.total_paise`, mode cash, status not `voided`, `sold_at` on that date |
| + Cash from online orders | Σ `orders.total_paise`, `collected_mode='cash'`, COMPLETED that date |
| − Cash refunds | Σ `pos_returns` refunds with `refund_mode='cash'` that date |
| − Cash expenses | Σ `expenses` paid_from cash, `spent_on` = date, not deleted |
| − Cash paid to suppliers | Σ `supplier_payments` paid_from cash, `paid_on` = date |
| **= Expected cash in drawer** | |
| UPI received (info) | Σ upi counter sales + upi collected online, minus upi refunds |
| Card received (info) | same for card |
| Paid online via website (info) | Σ online orders paid online, COMPLETED that date |

Then the inputs:
- **Counted cash** (₹), with an optional **note counter**: rows for ₹500/200/100/50/20/10 and coins that add up into the counted total.
- **Difference**, shown live: green within ±₹10, amber up to ±₹100, red beyond.
- **Note** (required when |difference| > ₹100).
- **Keeping in drawer for tomorrow** (₹).

**[Close day]** saves a `day_closings` row with all the computed numbers frozen. A closed day shows read-only with **Reopen** (owner only; it logs activity and lets them close again).

Below the card: the list of past closings (date, expected, counted, difference, closed by).

Endpoints (`backend/storeapp/money.py`):
- `GET /money/day-close?date=` returns the computed preview, plus the existing closing if any.
- `POST /money/day-close` body `{business_date, counted_cash_paise, kept_in_drawer_paise, note, opening_cash_paise?}`. The server **recomputes** everything; it never trusts the client's figures. 409 if the day is already closed.
- `POST /money/day-close/{id}/reopen` (owner only).
- `GET /money/day-closes?from=&to=`

#### 8.2 Sales
- Range chips: **Today · This week · This month · Custom**.
- 3 tiles: Total sales, Bills, Avg bill.
- A bar chart of sales per day (stacked counter vs online is fine as a bar chart, no pie).
- A small table: by payment mode (cash / UPI / card / online paid), and the top 10 items by revenue (with `formatQty` for quantity).
- `GET /money/sales?from=&to=` returns `{totals, by_day:[{date, counter, online, refunds}], by_mode, top_items}`.

#### 8.3 Profit
- **Gross profit** = Σ over sold lines with a known cost of (net line revenue − cost), where:
  - net line revenue = `line_total_paise − line discount_paise` (POS lines already store the allocated discount), and for online `order_items.line_total_paise`;
  - cost = `line_total(qty, cost_paise, cost_unit_qty)` from the line's **snapshot** (section 3, item 1);
  - returns subtract both their revenue and their cost.
- **Cost coverage %** = revenue of lines with a known cost ÷ total revenue. Always show it: "Cost known for 82% of sales. Add costs in Stock to improve this."
- **Profit after expenses** = gross profit − expenses in the range (labelled "approx").
- Lists: the top 10 items by profit, and **items selling below cost** (red, with a link to the item panel).
- `GET /money/profit?from=&to=`

### Part B (build after Part A)

#### 8.4 Expenses
- Quick add: amount, category chips (Rent, Electricity, Salary, Transport, Tea/snacks, Repairs, Packaging, Other), paid from (cash/UPI/bank), date (default today), note.
- A list grouped by month with totals per category. Delete is soft and owner-only.
- `GET/POST /money/expenses`, `DELETE /money/expenses/{id}`.

#### 8.5 Supplier dues
- Per supplier: **received** (Σ goods received value = Σ `line_total(received_qty, unit_cost_paise, cost_unit_qty)` over `grn_items`), minus **paid** (Σ `supplier_payments`), giving the **due**. The next due date comes from the oldest unpaid receipt + `suppliers.payment_terms_days`, settled oldest-first (FIFO).
- Rows sorted: overdue (red) → due ≤ 3 days (amber) → rest. Each row has **Record payment** (amount, mode, date, reference), **Call** and **WhatsApp**.
- `GET /money/supplier-dues`, `POST /money/supplier-payments`, `GET /money/supplier-payments?supplier_id=`

#### 8.6 Evening summary (button, on Today and after Close day)
Builds text and opens `wa.me/91<owner_whatsapp>?text=…`:

```
Sharma Kirana · Thu 24 Oct
Sales ₹12,430 (86 bills) · Online ₹2,600
Approx profit ₹2,100
Cash counted ₹8,200 (₹40 short)
Out of stock: Toor dal, Maggi
Due soon: ₹18,400 to Sharma Traders (Mon)
```

Leave out any line whose number is null. No automatic sending.

#### 8.7 Returns
A list of `pos_returns` (date, bill, kind return/cancel, ₹ refund, mode, who, reason), filterable by person. Reuse the existing data; add `GET /money/returns?from=&to=` if no existing endpoint fits.

#### 8.8 GST export
- Month picker. Shows taxable value, CGST, SGST and total tax, by tax rate (from the stored per-line tax fields on POS and online lines).
- **Download CSV** (one row per rate, plus a line-level sheet as a second CSV).
- A label: "For your CA. CartPilot doesn't file GST."
- `GET /money/gst?month=YYYY-MM` (JSON) and `?format=csv`.

#### 8.9 Udhaar
A tab with a "Coming soon: customer credit book" empty state. No backend.

---

## 9. Page: Stock (`/store-admin/stock`) — "What's running out, what's stuck, what's expiring?"

New `StockPage.tsx`. It merges `ProductsListingsPage`, `InventoryPage` and `CountSessionsPage`. Move their logic into components and delete the old page files once the redirects work.

### 9.1 Components
1. **4 filter tiles** (tap = filter): **In stock · Running low · Out of stock · Not selling**, plus chips **Expiring soon** and **Online off**.
2. **Search** (name, brand, barcode) and sort (Status → Name; or Stock value for owner/manager).
3. **Item rows:** name (+ brand) · stock (`formatQty`) · status pill · price (`₹160/kg` for loose) · **Online** switch (owner/manager; disabled with a tooltip for staff).
4. **Item panel** (side drawer; bottom sheet on mobile), with tabs:
   - **Details:** counter price, online price, MRP, cost (owner/manager), pack sizes and quick weights (loose only, in kg), keep back for counter, max sold online. Reuse the kg↔g conversions already in `ProductsListingsPage.tsx`.
   - **Fix stock:** "I counted [ ] kg/pcs", or "Remove [ ] because: Damaged / Expired / Used in shop / Other". Counted → `ADJUSTMENT_COUNT` to the counted level; Damaged/Expired → `DAMAGE`/`EXPIRY` (whatever the ledger supports; add an endpoint that calls `record_movement` if missing). Logs activity.
   - **History:** last 20 movements in plain words ("Sold at counter −500 g · 4:12 pm", "Received from Sharma Traders +50 kg", "Online order −2 × 500 g", "Raju fixed stock −1.2 kg (damaged)").
   - **Batches:** expiry dates and quantities when any exist.
5. **Header buttons:**
   - **Add items:** CSV import (existing), scan barcode, or add a loose item.
   - **Count stock:** a full count or a single shelf/category, using the existing count-session flow in a full-screen dialog.
   - **Change prices:** bulk edit. Select items (or a category), then "set to ₹X" or "increase/decrease by ₹X or X%", with a preview table (old → new; it blocks prices above MRP), then confirm. Each change goes through the existing PATCH logic (price_history trigger + activity log).

### 9.2 Backend
- `GET /api/stores/{store_id}/stock/overview?filter=all|low|out|not_selling|expiring|online_off&q=&sort=&page=&limit=50` returns `{tiles:{in_stock,low,out,not_selling,expiring}, items:[…], total}`. Items: `product_id, name, brand, unit, on_hand, available_qty, availability_state, price_paise, price_unit_qty, online_price_paise, mrp_paise, listed, active, days_since_last_sale, nearest_expiry`, plus `cost_paise, cost_unit_qty, stock_value_at_cost_paise` for owner/manager only. Use `compute_availability` and one grouped velocity query (not one per item). Tiles are counted in the same pass.
- `POST /stock/fix` `{product_id, mode: 'counted'|'remove', qty, reason}` → `record_movement` (idempotency key from a client-sent uuid).
- `POST /catalog/products/bulk-price` `{product_ids[], op: 'set'|'add'|'pct', value, apply_to: 'counter'|'online'|'both'}`. It validates MRP for every item first (all-or-nothing), then updates, emits `listing.changed`, and logs activity.

---

## 10. Page: Buying (`/store-admin/buying`) — "What do I order, and what's arriving?"

It replaces `ProcurementPage.tsx` (move the existing PO/GRN modals into components). Tabs: **Shopping list · Deliveries · Suppliers**.

### 10.1 Shopping list
- Items to reorder, **grouped by supplier** (preferred supplier from `supplier_products`; "No supplier set" group at the end).
- Sources: pending ops `stockout_risk` actions (they carry `order_qty`, already rounded to bags) plus listed items that are `few_left`/out with recent sales and no open PO.
- Each line: name · in stock · suggested qty (editable, in kg/pcs or bags when the supplier has `purchase_unit_qty`) · last cost.
- Per supplier group:
  - **Send on WhatsApp** opens `wa.me/<supplier phone>?text=` with: "Namaste {supplier}, please send: Toor dal – 2 bori (100 kg), Sugar – 50 kg, Parle-G – 5 box. – {store}".
  - **Call**.
  - **Save as order**, which creates a draft PO via the existing `create_purchase_order` (status issued after sending, optional) so Deliveries can track it.
- `GET /buying/shopping-list` returns `{groups:[{supplier:{id,name,phone}, items:[{product_id,name,unit,on_hand,suggested_qty,purchase_unit_qty,purchase_unit_label,last_cost_paise,cost_unit_qty}]}]}`.

### 10.2 Deliveries
- Expected (open POs, with an expected date) and Received (last 30 days).
- **Receive goods** = the existing GRN dialog (kg/₹ per kg for loose already works). Batch/expiry is optional for loose items.
- Receiving logs activity and feeds Supplier dues (Money 8.5).

### 10.3 Suppliers
- List: name, phone (Call/WhatsApp), what they supply, usual delivery days (free text in the supplier note), payment terms, current due (from 8.5).
- Supplier detail: their items with cost, **bag size** (`purchase_unit_label` + `purchase_unit_qty`, e.g. "bori = 50 kg") and lead time. Use the existing `mapSupplierProduct` API (it already accepts `purchase_unit_label`/`purchase_unit_qty`).
- **Price comparison:** on an item with 2+ suppliers, show each supplier's cost per kg/pc, cheapest first.

---

## 11. Global: Approvals bell

- Bell in the header with a count (owner/manager). For staff, it shows only the status of their own requests.
- The dropdown/sheet lists:
  1. `approval_requests` pending (discount over limit, cancel bill, return, price override), each with who asked, the bill summary, the amount, and **Approve / Reject** (reject needs a short note).
  2. Pending `ops_actions` (supplier orders, discounts suggested by the assistant) with their existing approve/reject.
  3. Bills flagged `needs_review`, with **OK**.
- Requests expire after 10 minutes (`expires_at`). Expired requests drop off.
- Endpoints (`backend/storeapp/approvals.py`):
  - `GET /approvals` merges the three sources into one list `{kind, id, title, subtitle, amount_paise, requested_by, created_at, actions}`.
  - `POST /approvals/requests` (staff creates).
  - `GET /approvals/requests/{id}` (staff polls).
  - `POST /approvals/requests/{id}/decide` `{decision, note}` (owner/manager).
- Poll every 15 s (owner/manager) in the same provider as the order inbox. When a new request arrives, show a toast + chime ("Raju is asking for ₹50 discount").

---

## 12. Pages: Online shop, Staff, Settings

### 12.1 Online shop (`/store-admin/online-shop`) — "What do customers see?"
- **Status card:** Open / **Paused** toggle (`online_paused` + an optional note shown to shoppers, e.g. "Back at 5 pm").
  - `orders/service.py::create_customer_order` must reject paused stores with a clear 409 ("Sharma Kirana isn't taking online orders right now").
  - The marketplace store page must show the note.
- **Timings & delivery:** opening hours, pickup/delivery modes, delivery radius, fee, minimum order. These are existing store fields; move the editing here from Settings.
- **What's online:** category list with counts listed/total and a bulk on/off per category (existing bulk-listing API), plus a link to Stock → "Online off".
- **Loose items online:** list loose items with or without pack sizes. "18 loose items are hidden online because they have no pack sizes", with a button to set them (opens the Stock item panel).
- **Keep back for counter:** store-wide defaults (`default_online_buffer`, `default_loose_buffer_g`, `few_left_loose_g`), moved here from Settings.
- **Preview:** a "View my shop as a customer" link (`/s/{slug}`).
- Offers: **not in this round.**

### 12.2 Staff (`/store-admin/staff`) — "Who's working, and can I trust what happened?"
Tabs: **Team · Activity · Today by person · Rules**.
- **Team:** the existing TeamPage content (add/remove/role).
- **Activity:** `store_activity` list with filters (person, type, date). Each row: avatar initial · summary · time · ₹ when relevant. `GET /staff/activity?actor=&action=&from=&to=&page=`
- **Today by person:** per member: bills, sales ₹ (from `pos_sales.cashier_user_id`), bills cancelled, returns, discounts given ₹, price overrides, stock fixes. `GET /staff/today?date=`
- **Unusual activity** (highlighted rows, also counted in the menu badge and Today's "Needs you now"):
  - ≥ `void_alert_per_hour` cancelled bills by one person within any 60 minutes.
  - Discounts by one person today > 3× their 14-day daily average and > ₹200.
  - A stock removal (damage/used) > ₹500 at cost in one action.
  - A day close with |difference| > ₹100.
- **Rules:** staff discount limit (`max_staff_discount_paise`), `staff_can_return`, `staff_can_see_money`, `void_alert_per_hour`.

### 12.3 Settings (`/store-admin/settings`)
After moving the online-shop and staff rules out, keep: shop details (name, address, phone, GSTIN), **UPI ID + payee name**, receipt/printer, **owner WhatsApp number**, **notifications** (order sound test button, browser notification permission, evening summary hour, close-day reminder), data export (CSV of items, sales, expenses).

---

## 13. Global: Ask (optional, last phase)

A floating **Ask** button opens a sheet with a text box and suggestion chips. It's **rule-based** — no LLM. `POST /api/stores/{id}/ask {q}` → match one of these intents with simple keyword/regex parsing (English + common Hinglish words such as "kitna", "becha", "aaj", "kal", "hafte"):

| Intent | Example | Answer |
|---|---|---|
| item sold in period | "how much atta sold this week" / "atta kitna becha" | qty + ₹ |
| stock of item | "toor dal stock" | in stock + days left |
| sales in period | "sales yesterday" | ₹ + bills |
| who cancelled bills | "who cancelled bills today" | names + counts |
| supplier due | "how much do I owe Sharma" | ₹ + due date |
| top items | "top items this month" | list |

Product names are fuzzy-matched with the existing trigram similarity (`similarity(name, %s)`). Unmatched questions get: "I can answer questions about sales, stock, staff and supplier dues. Try: …". Every answer shows "Based on: …" with the numbers it used. Respect roles (staff can't ask money questions unless allowed).

---

## 14. Roles at a glance

| | owner | manager | staff |
|---|---|---|---|
| Today: orders/stock tiles, needs-you | ✓ | ✓ | ✓ |
| Today/Money ₹ figures, profit, money stuck | ✓ | ✓ | only if `staff_can_see_money` |
| Billing | ✓ | ✓ | ✓ (discount above limit / cancel / return need approval) |
| Orders: all actions | ✓ | ✓ | ✓ |
| Stock: view, Fix stock, Count | ✓ | ✓ | ✓ |
| Stock: prices, online switch, cost | ✓ | ✓ | ✗ |
| Money: close day | ✓ | ✓ | ✗ |
| Money: reopen day, delete expense | ✓ | ✗ | ✗ |
| Buying | ✓ | ✓ | ✗ (can receive goods if already allowed today) |
| Online shop | ✓ | ✓ | ✗ |
| Staff: team & rules | ✓ | ✗ | ✗ |
| Staff: activity | ✓ | ✓ (read) | ✗ |
| Approvals decide | ✓ | ✓ | ✗ |
| Settings | ✓ | ✗ | ✗ |

Enforce every row on the server. The UI only mirrors it.

---

## 15. Build order (each phase ends with `tsc --noEmit` clean and Python files parsing)

1. **Foundation:** migration 010; `core/activity.py` wired into the existing write paths (3.1); cost snapshots on POS and order items; `backend/storeapp/` package + router registration; settings validation for the new keys.
2. **Shell:** new nav, More group, mobile bottom tabs, routes and redirects, copy object pattern.
3. **Order alert:** inbox-summary endpoint, `useOrderInbox` provider, `NewOrderAlert` (banner, toast, chime, tab title).
4. **Orders page** (section 7), including the `collected_mode` capture.
5. **Money Part A:** Close the day, Sales, Profit (8.1–8.3).
6. **Today page** (section 5) and `brief.py`.
7. **Stock page** (section 9) and the old-page redirects; delete the merged pages.
8. **Buying page** (section 10).
9. **Approvals bell** (section 11) and the Billing "Ask owner" + **Hold bill** (section 6).
10. **Money Part B:** Expenses, Supplier dues, Returns, GST export, Evening summary, Udhaar placeholder (8.4–8.9).
11. **Online shop, Staff, Settings** (section 12), including `online_paused` enforcement in order creation.
12. **Ask** (section 13). Optional; skip it if time is short and say so.
13. **Final pass:** glossary wording across all store pages, 360 px check on every page, empty/loading states, and a hand-over note listing what was done, what wasn't, and any open questions.

---

## 16. Acceptance checklist

**Global**
- [ ] Sidebar: Today, Billing, Orders, Stock, Money + More. Mobile shows bottom tabs. Old URLs redirect.
- [ ] A new online order alerts within ~10 s on any page (including Billing) with the name and a working Call button. The chime plays after the one-time unlock, the tab title shows the count, and the banner goes red after 10 min.
- [ ] The Approvals bell shows staff requests within ~15 s. Approving lets the staff's waiting bill go through, and an approval can be used only once.
- [ ] Every page works at 360 px with no horizontal scroll, and no SKU/GRN/on_hand/void wording is left.
- [ ] Roles in section 14 are enforced by the API (check a staff token gets `null` money fields and 403 on owner-only writes).

**Today**
- [ ] Sales today = non-cancelled counter bills (by `sold_at`, store TZ) − refunds + completed online orders.
- [ ] Profit shows a cost-coverage % and never pretends unknown costs are zero.
- [ ] Each "Needs you now" row has exactly one button that lands where the issue is fixed.
- [ ] Brief lines appear only when their rule holds, and "Why?" shows the numbers.

**Orders**
- [ ] The card shows name, big phone, Call, WhatsApp, address + Map (delivery), slot, items with pack labels, total, paid/pay-at-store.
- [ ] Only legal transitions are shown. A wrong pickup code shows the server message. Cancel requires a reason.
- [ ] Pay-at-store handover records cash/UPI/card. Phones on orders closed > 30 days ago are masked by the API.

**Money**
- [ ] Expected cash = opening + cash sales + cash from online − cash refunds − cash expenses − cash supplier payments, and the server recomputes it on save.
- [ ] A closed day is frozen. Only the owner can reopen, and it's logged.
- [ ] Supplier due = received value (with `cost_unit_qty`) − payments. Due dates use payment terms, oldest first.
- [ ] GST CSV totals match the sum of the stored line tax fields for the month.

**Stock**
- [ ] Tile counts equal list counts for each filter. Loose items show kg, never grams as raw numbers.
- [ ] Fix stock writes a ledger movement (visible in History). Bulk price change blocks prices above MRP and logs every change.

**Buying**
- [ ] The shopping list groups by supplier, shows bags when a bag size is set, and "Send on WhatsApp" opens a correct, readable message.

**Staff**
- [ ] Activity shows discounts, cancels, returns, price changes, stock fixes, day closes and approvals with who/when.
- [ ] Unusual activity rules flag the cases in 12.2.

**Online shop**
- [ ] Pausing makes new online orders fail with a clear message, and the store page shows the note.

**Process**
- [ ] No commits or pushes. No test suites run without the owner's OK. `tsc --noEmit` passes.
