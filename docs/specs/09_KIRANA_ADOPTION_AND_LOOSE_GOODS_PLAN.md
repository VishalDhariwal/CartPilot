# 09 — Kirana adoption, loose goods, and keeping stock true

> **Status:** plan for discussion (Kshitij). Product + technical design. Nothing here is built yet.
> **Builds on:** 05 (stock ledger, reservations), 07 (web store), 08 (honest calculations), store-level RLS (migration 007).

---

## 1. The real starting point

Most target stores are kiranas run by the owner and family, with this setup:

- **A diary (bahi-khata)** with three kinds of entries:
  - what was bought from the wholesaler
  - who owes money (udhaar)
  - sometimes a rough daily total
- **No item-level sales record.** Stock is known by looking at the shelf. Reordering happens when the shelf or sack looks low.
- **Loose staples sold by weight:** atta, chawal, dal, sugar, oil (sometimes by volume), besan and spices. They come in from a 25–50 kg sack (bori), get weighed on an electronic scale, and go into a poly bag. Customers often ask by money, not weight: *"₹50 ka atta"*.
- **Rush hours** where nobody will type anything. Several people work the counter (owner, son, helper).
- **Cheap Android phones,** patchy internet, Hindi or a regional language, and low comfort with forms.
- **Payments are mostly UPI (QR stand / sound box)** plus cash, and udhaar for regulars.

**Design rule from this:** the app has to be *faster than the diary* for the things the diary already does, before it asks for anything new. And it has to stay useful even when the shopkeeper records only part of what happens.

---

## 2. Why a shopkeeper would use it (adoption plan)

"Inventory accuracy" doesn't sell. Things the owner feels in the first week do. These are **hypotheses to test in a pilot** (§9), not promises.

### 2.1 Hooks, in the order they'd be introduced
1. **Digital udhaar khata.** This is the diary page they open most.
   - Add an entry in two taps (customer, amount).
   - The customer gets a WhatsApp/SMS message with the running balance.
   - One-tap reminders.
   - *Value:* recovering money that's owed. Apps like Khatabook and OkCredit have shown this habit can stick, so we should meet it, not fight it.
2. **New customers from the CartPilot web store.**
   - Their listed items show up for shoppers nearby, and orders arrive in the app.
   - This is money they don't get today, and it's the main reason to keep stock accurate. Wrong stock means rejected online orders.
3. **A bill that's faster than writing.**
   - A grid of the store's ~40 most-sold items with pictures.
   - Quick-weight buttons for loose goods.
   - A UPI QR that already has the amount filled in, and a WhatsApp bill for the customer.
4. **An automatic "what to buy" list** before the wholesaler visit, built from sales plus counts. It replaces the evening tally in the diary.
5. **Daily galla closing** (cash + UPI against bills) in one screen, and a weekly WhatsApp summary:
   - what sold
   - what's running low
   - udhaar due
   - online orders received

### 2.2 How onboarding should feel
- **Assisted, one visit, under 30 minutes.** A field person (or the owner with a helper) sets up the store on the owner's phone.
- **No typing a catalog.** A master catalog of the common kirana range is pre-loaded: branded packs by barcode and photo, plus loose staples ("Toor dal (loose)", "Sharbati atta (loose)"). The owner taps what they keep and enters today's price.
- **Opening stock is optional on day 1.**
  - Start in **Diary mode** (§5.2): record purchases and udhaar only.
  - Counts come later, a few items a day.
- **Bills from suppliers:** photograph the wholesaler's bill, the app reads the lines, and the owner confirms. That one action fills in purchases (stock-in) and cost prices.
- **Language:** Hindi first, then regional. Large tap targets, icons next to words, and voice search for product names ("toor dal", "parle-g").
- **Pricing:**
  - The store app is free.
  - We earn from online orders (commission or a fixed fee per order).
  - This lines up our income with the thing that makes them keep data clean.

### 2.3 Honest trade-offs to tell the owner
- **Data privacy.** Their sales and udhaar data belongs to their store only (store-level isolation is already enforced). Say clearly what is shared: listed items, prices and stock status go to the web store, nothing else.
- **Tax worry.** Recording sales doesn't file anything. GST invoices are only produced if they turn that on.
- **Time cost.** Expect the first two weeks to feel slower at the counter. The weekly summary has to visibly pay that back.

---

## 3. Loose goods: product model

### 3.1 Quantities and prices
| What | How it's stored | Why |
|---|---|---|
| Quantity of loose goods | **Integer grams (or ml)** in `stock_levels`, `stock_movements`, sale lines and reservations. These columns are already INT. | No floats. 1 g precision is finer than kirana scales (usually 1–5 g). INT holds about 2,000 tonnes. |
| Selling price | `store_products.price_paise` **per `price_unit_qty`** (new column). Packs use 1; loose goods use **1000** (price per kg / litre). | ₹55/kg is 5.5 paise per gram, which isn't an integer. Keep the price the way the shop says it: per kg. |
| Line total | `round_half_up(qty_g × price_paise / price_unit_qty)` in integer arithmetic | One formula for POS, online orders and the assistant |
| MRP | Only for packs. Loose goods have no MRP, so the MRP check is skipped when `unit ≠ piece`. | Legal Metrology applies to pre-packed goods |

### 3.2 Ways a loose sale is entered at the counter
1. **By weight:** type `750` g, or tap a preset (250 g / 500 g / 1 kg / 2 kg / 5 kg). The presets are per product and editable.
2. **By amount:** "₹50 ka atta".
   - `qty_g = floor(amount_paise × price_unit_qty / price_paise)`
   - The bill shows the computed grams.
   - The charged amount is the rupees asked for, as long as that's within ±1 paise of the formula.
   - The line stores both the requested amount and the computed grams, with `entered_as = 'amount'`.
3. **From the scale (later phase):** read the weight from a Bluetooth/USB scale. Many shop scales have a serial output, and a small bridge works for the rest.

### 3.3 Buying in bulk (bori / tin / carton)
- `supplier_products` gets `purchase_unit_label` ("bori 50 kg", "tin 15 L", "case of 24") and `purchase_unit_qty` (50000 g, 15000 ml, 24 pieces).
- Receiving "2 bori toor dal at ₹6,200 each" posts one `RECEIPT` of +100,000 g, with `unit_cost_paise` worked out per base unit for margin calculations. The cost is kept per purchase unit, and per-gram cost is calculated only when needed, so there's no rounding drift.

### 3.4 Store repacking (morning packets)
Many shops pre-pack loose sugar or atta into 1 kg bags to save time at rush hour. The model:
- The packet is its **own product**, a store pack: "Sugar 1 kg (store pack)", unit = piece, `repack_of = <loose sugar product>`, `repack_qty = 1000 g`.
- A **Repack** action posts two movements in one transaction:
  - `REPACK_OUT` −N×1000 g on the loose product
  - `REPACK_IN` +N pieces on the packet
  - Both share one `idempotency_key`, so the ledger stays balanced.
- Selling a packet then reduces packets, not grams. Unpacking reverses it.

### 3.5 Natural loss on loose goods
Loose stock really does drift: moisture loss or gain, spillage, scale rounding, tasting samples, pests. This shouldn't be reported as theft.
- `categories.handling_loss_bps` (for example atta 50 = 0.5%, spices 100) is the **expected** loss per period of throughput.
- When a count finds a shortfall within `throughput × tolerance`, it's posted as `ADJUSTMENT_COUNT` with reason `handling_loss` and shown as normal.
- A shortfall beyond tolerance is flagged as "unexplained shortage" with the evidence (receipts, billed sales and counts since the last count).

### 3.6 Online sale of loose goods
- Online, loose items sell only as **fixed pack options** the store chooses, e.g. `pack_options = [{label:"500 g", qty_g:500}, {label:"1 kg", qty_g:1000}]`.
- A reservation holds grams (`reserve_items(qty=500)`), and the line total uses §3.1.
- The online buffer for loose goods is in grams (default: one day's average sales, editable), because a half-empty sack is hard to judge by eye.
- The store packs the exact weight. Exceeding it costs the store and is shown on the packing screen; nothing is silently charged to the customer.

### 3.7 Required schema changes (migration 008)
```sql
ALTER TABLE store_products ADD COLUMN price_unit_qty INT NOT NULL DEFAULT 1 CHECK (price_unit_qty > 0);
ALTER TABLE store_products ADD COLUMN pack_options JSONB NULL;          -- online packs for loose goods
ALTER TABLE store_products ADD COLUMN quick_weights JSONB NULL;         -- POS presets, grams
ALTER TABLE products       ADD COLUMN repack_of_product_id TEXT NULL REFERENCES products(id);
ALTER TABLE products       ADD COLUMN repack_qty INT NULL;              -- grams/ml per packet
ALTER TABLE supplier_products ADD COLUMN purchase_unit_label TEXT NULL;
ALTER TABLE supplier_products ADD COLUMN purchase_unit_qty INT NULL;    -- base units per purchase unit
ALTER TABLE categories     ADD COLUMN handling_loss_bps INT NOT NULL DEFAULT 0;
ALTER TABLE pos_sale_items ADD COLUMN entered_as TEXT NULL CHECK (entered_as IN ('qty','weight','amount','scale'));
ALTER TABLE pos_sale_items ADD COLUMN requested_amount_paise BIGINT NULL;
-- stock_movements.type CHECK gains: 'REPACK_OUT','REPACK_IN'
-- backfill: price_unit_qty = 1000 for products with unit IN ('g','ml'); convert existing per-gram prices ×1000
```
Code changes:
- `availability.py` stops hiding non-piece items and allows them when `pack_options` is set.
- Every line-total calculation (POS, orders, assistant) goes through one helper: `pricing.line_total(qty, price_paise, price_unit_qty)`.

---

## 4. Keeping stock true when not every sale is billed

The hard truth: **for months, many counter sales won't be recorded**, because of rush hour, habit, or a helper who doesn't use the app. The system has to stay honest under that.

### 4.1 The key idea: purchases + counts are enough; billing adds detail
A diary shop already works out sales as `opening + purchases − closing`. We do the same, with a ledger behind it:
- **Purchases are rare and big** (a few deliveries a week), so they're the easiest thing to capture completely. Bill photo → GRN.
- **Counts** happen a few items a day (§4.3).
- **Billed sales** fill in timing and detail.
- Per product, between two counts: `unrecorded_sales = (last_count + receipts − billed_sales − known_losses) − this_count`.

  That number becomes a **`SALE_UNRECORDED` adjustment** (a new movement type, posted at the count, never invented in between). Demand forecasting counts it as sales, spread evenly over the period, so reorder suggestions stay right even when billing is patchy.

### 4.2 Billing coverage: measure it, show it, use it
- `billing_coverage = billed_sales / (billed_sales + unrecorded_sales)` per product and per store, over the last 4 weeks.
- **Show it to the owner** as a plain sentence, for example "About 60% of what left your shelves this month was billed". Show it as a trend, never as a scolding.
- **Use it for online orders.** Low coverage means the shelf may be emptier than the system thinks, so the online buffer goes up automatically:

  `buffer = ceil(ads × (1 − coverage) × hours_since_last_count / 24) + base_buffer`

  The formula is shown in the product's details. Stores with good coverage get small buffers, which means more online sales. That's a direct reward for billing.

### 4.3 Daily mini-count (2 minutes)
- Each day the app asks for about 10 items, ranked by **value × uncertainty**: fast movers, low coverage, long since last count, and anything that got an online order rejected.
- Loose goods are counted by weighing what's left in the sack or tin. The app subtracts the tare (the empty container weight), which is saved per container.
- Over a month, every active item gets counted without a big stock-take day.

### 4.4 Payments as the truth signal (UPI and cash)
- The **dynamic UPI QR** (amount pre-filled) comes from the bill, so paying links the payment to a bill automatically. The customer pays exactly the bill amount, which helps them too.
- **Daily closing:**
  - expected cash = cash bills; the owner counts the drawer
  - expected UPI = UPI bills
  - imported UPI credits come from the PSP or bank statement (sound box / payment gateway export, CSV first)
- Payments with no bill become a prompt: "₹1,240 came in by UPI today without a bill". The owner can add **quick sales** by amount and category ("₹300 grocery").
- Those capture revenue honestly without pretending to know the items. Item-level stock is still corrected by counts (§4.1).

### 4.5 Online orders: a final check by the store
Because counter sales may be missing, online orders shouldn't trust the system blindly.
- Payment is **authorised, not captured**, when the order is placed. Razorpay supports manual capture; confirm the exact flow and hold limits in their docs before building.
- The store **accepts** within a set time (e.g. 5 minutes, store setting). Accepting captures the payment.
- **"Not available"** on an item:
  - posts a count correction of 0 for it, so the system learns
  - releases the reservation
  - offers the customer a substitute or a partial order
  - voids the authorisation for what's removed
- No answer within the time limit releases the reservation and voids the authorisation automatically, and nobody is charged.
- Stores above a coverage threshold with a good acceptance history can turn on **auto-accept**.

### 4.6 Several people at the counter, bad internet
- **Logins per person** (staff role from the Team page), so bills and counts show who did them.
- **Offline-first POS (already built):** bills queue in IndexedDB and sync with the same `client_txn_id`, so no duplicates.
- **Two phones selling the same last unit offline:** a counter sale can push stock negative (by design, I4). The next count fixes it and the shortage report shows it.

---

## 5. Two store modes (and moving between them)

### 5.1 Billing mode (target)
Every sale billed, purchases from bills, daily mini-count. This gives full item-level history, small online buffers and the best reorder suggestions.

### 5.2 Diary mode (day-1 default for paper-based shops)
- **Recorded:**
  - purchases (bill photo or manual)
  - udhaar khata
  - daily cash/UPI closing with amount-only quick sales
  - mini-counts
- **Stock:** comes from purchases + counts (§4.1). Sales are `SALE_UNRECORDED` at count time.
- **Online:** loose and packed items can be listed, but auto-accept is off and buffers are conservative.
- **Prompt to move up:** when coverage stays above about 70% for 2 weeks, the app suggests Billing mode and shows what improves (smaller buffers, better reorder lists).

---

## 6. New data needed (beyond §3.7)
| Table | Purpose | Isolation |
|---|---|---|
| `store_customers` (id, store_id, name, phone, credit_limit_paise) | The shop's own regulars for udhaar. **Not** marketplace `customers`. | store-scoped RLS (migration 007 rule) |
| `khata_entries` (id, store_id, store_customer_id, kind credit/payment, amount_paise, note, pos_sale_id NULL, created_by) | Udhaar ledger, append-only | store-scoped; no UPDATE/DELETE grant (like `stock_movements`) |
| `quick_sales` (id, store_id, amount_paise, category_id NULL, payment_mode, created_by) | Amount-only sales from closing | store-scoped |
| `payment_imports` + `payment_credits` (id, store_id, source, txn_ref UNIQUE, amount_paise, received_at, matched_pos_sale_id NULL) | UPI statement lines for reconciliation | store-scoped; idempotent on `txn_ref` |
| `day_closings` (store_id, business_date, expected_cash, counted_cash, expected_upi, imported_upi, unmatched_upi, closed_by) | Galla closing record | store-scoped |
| `count_tasks` (store_id, product_id, due_date, reason) | Daily mini-count queue | store-scoped |
| `container_tares` (store_id, label, tare_g) | Weighing loose stock in tins/sacks | store-scoped |

New movement types: `REPACK_OUT`, `REPACK_IN`, `SALE_UNRECORDED`.

All of these go through `inventory/service.py` (single writer), keep the hash chain, and use idempotency keys.

---

## 7. Screens (store app)
1. **Counter (POS) reworked for kiranas:**
   - top-items grid
   - weight / amount / preset entry for loose goods
   - pick an udhaar customer for the sale
   - dynamic UPI QR
   - WhatsApp or print bill
2. **Khata:** customer list with balances, add entry, send reminder, statement.
3. **Receive stock:** photograph the bill → confirm lines (with bori → kg conversion) → post.
4. **Today:**
   - the mini-count list
   - online orders to accept (with a countdown)
   - galla closing
5. **Repack:** pick the loose item and packet size, enter the count, post.
6. **Weekly summary:** in-app and on WhatsApp. Sales, billing coverage trend, low stock, udhaar due, online orders.

The existing Overview page becomes "Today", and the sidebar keeps the role rules (staff: counter, khata entries, counts, receiving; manager+: prices, repack setup, closing approval).

---

## 8. Calculations to define once (no hidden constants)
Each of these is a single helper with a documented formula, following spec 08:
- `line_total(qty, price_paise, price_unit_qty)`: half-up rounding
- `qty_from_amount(amount_paise, price_paise, price_unit_qty)`: floor
- `billing_coverage(store, product, window)`
- `online_buffer(...)` (§4.2), shown in the product's details
- `unrecorded_sales(...)` at count time (§4.1)
- `handling_loss_allowance(throughput_g, handling_loss_bps)`
- Day closing: `expected_cash`, `unmatched_upi`

Edge cases that must have tests:
- an amount-based sale where the rounding is exactly on a .5 paise boundary
- repack, then sale, then count, then the ledger still reconciles
- a count shortfall exactly at the tolerance boundary
- an imported UPI line arriving twice (idempotent)
- a rejected online item updating stock and releasing the reservation

---

## 9. Rollout and how we'll know it works

| Phase | Scope | Success signal (decide thresholds before starting) |
|---|---|---|
| **Pilot (4–6 weeks, 5–10 nearby stores)** | Diary mode, khata, receiving by bill photo, mini-counts, quick-weight billing, Hindi UI, assisted onboarding | Stores still active in week 4; khata entries/day; share of purchases recorded; owner interviews |
| **Phase 2** | Dynamic UPI QR, payment import + closing, coverage metric, repacking | Billing coverage trend; closing done ≥5 days/week |
| **Phase 3** | Online loose-goods packs, accept-to-capture flow, coverage-based buffers, WhatsApp weekly summary | Online acceptance rate; rejected-for-stock rate falling |
| **Phase 4** | Scale/printer integration, supplier khata, regional languages, auto-accept for high-coverage stores | Time per bill; coverage ≥ 80% at mature stores |

**Pilot checks with owners** (by visiting, not surveys):
- What did they stop writing in the diary?
- What do they still write there, and why?
- Which screen do they open first in the morning?

Expect to change §2's order of hooks based on this.

---

## 10. Open questions for Kshitij
1. **Who does onboarding?** Campus or field agents, or self-serve plus video? This decides how simple the setup flow must be.
2. **Udhaar reminders:** WhatsApp Business API (per-message cost, template approval) or SMS? And who pays?
3. **Payment source for reconciliation:** start with CSV upload from the owner's UPI app or bank, or integrate one PSP?
4. **Commission vs flat fee** per online order, and whether Diary-mode stores can sell online from day one.
5. **GST invoices:** opt-in only (my recommendation), or required for stores above a turnover?
