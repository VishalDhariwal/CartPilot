# 08 — Calculation Audit & Fixes

> **Audience:** the coding agent fixing these. **Owner:** Kshitij.
> **Goal:** every number the system computes or shows must come from real data through a formula we can explain in one sentence. No invented constants pretending to be data, no made-up "confidence" scores, no fallback numbers that silently replace the store's own settings.

## 0. Ground rules
- No git operations. Don't run tests unless Kshitij asks (you may run a build or type-check).
- Fix the items in the priority order below. When you're done, write `docs/specs/progress/CALC_AUDIT_FIX_REPORT.md` listing each item id, what changed, and anything you couldn't do.
- **Rule for every number:**
  - If it's computed, there must be a docstring or comment with the formula.
  - If a needed input is missing (e.g. cost price), **say it's missing** (return `null` plus a `missing: [...]` field, and show "—" or "cost not set" in the UI). Never substitute a guess.
- Any new tunable value goes into the store's `ops_policies` / store settings (with a default documented in the migration), not into a hardcoded constant.

---

## P0 — Wrong money or runaway actions (fix first)

### C1. Ops agent markdowns compound on every scan
`backend/ops_agent/detectors.py` computes the markdown from `online_price_paise or price_paise`, and `ops_agent/service.py` auto-executes it when `auto_markdown_enabled` (default **true**). Nothing checks for an existing markdown or a pending action. So every "Run scan" knocks another 10–20% off the *already reduced* price, and after a few scans the item is nearly free.

Fix:
- Always compute the markdown from the **regular price** (`store_products.price_paise`), never from the current online price.
- Skip the product if it already has an active markdown (see C6) or a pending/executed action of the same detector type for the same product in the last `policy.action_cooldown_days` (new policy field, default 7).
- Add a partial unique index or an explicit check: one `pending` action per `(store_id, product_id, detector_type)`.

### C2. Duplicate purchase orders
The stockout detector proposes, and auto-drafts, a PO on every scan, even when an open PO for that product already exists.

Fix:
- Subtract the open PO quantity (ordered minus received on POs in `draft/sent/partially_received`) in the reorder formula (C8).
- Don't propose a PO if the projected position after open POs is already above the reorder point.

### C3. Delivery fee, minimum order and radius come from three different places
- The owner edits the **columns** `stores.delivery_fee_paise`, `min_order_paise` and `delivery_radius_km` (`StoreSettingsPage`, `tenancy/routes.py`).
- But `orders/service.py` charges `settings.get("delivery_fee_paise", 4000)`, checks `settings.get("delivery_radius_km", 10.0)` and `settings.get("min_order_paise", 0)` from the **JSON settings**. So the owner's fee is ignored, customers are charged ₹40, and the minimum order isn't enforced.
- `orders/service.py` also reads `settings.get("fulfillment_modes", ["pickup","delivery"])` instead of the `fulfillment_modes` column.
- `marketplace/search.py` (lines ~81, ~139) also reads the radius from settings with a 10 km default.
- If the store has no lat/lng, the radius check is **skipped entirely**, so delivery is accepted to any distance.
- The frontend uses `|| 4000` / `?? 4000` in `CartPage`, `CheckoutPage`, `MiniCartDrawer`, `AssistantCartPanel`, `StoreCard` and `StorePage`. With `||`, a store offering **free delivery (0) is shown as ₹40**.
- `CartPage`, `MiniCartDrawer` and `AssistantCartPanel` add the delivery fee to the total **even for pickup**.
- `OnboardingWizard` silently pre-fills `delivery_fee_paise: 3000`, `min_order_paise: 20000` and `delivery_radius_km: 10`.

Fix:
- **One source of truth: the `stores` columns.** Backend order creation, search and the store profile all read the columns. No numeric defaults in code.
  - Delivery is only offered if `'delivery' ∈ fulfillment_modes` AND `delivery_radius_km IS NOT NULL` AND the store has lat/lng.
  - If the radius check can't be done, reject delivery with a clear error.
- If any of these fields are still in `settings` JSON, move them to the columns in a data migration, then stop reading them from settings.
- Frontend:
  - remove every `4000` fallback
  - show "Free delivery" when the fee is 0
  - cart and mini-cart show **Subtotal** plus a separate "Delivery fee (if you choose delivery): ₹X" line; the **Total** there equals the subtotal
  - checkout adds the fee only when `fulfillment === 'delivery'`
  - the final total shown after placing the order is the server's `total_paise`
- Onboarding: these fields start empty and must be entered if delivery is enabled. Remove the silent prefill.

### C4. "Open now" is fake
`marketplace/search.py::is_store_currently_open` returns `True` unless `settings.operating_hours.is_open_today` is false. It ignores the `opening_hours` column and the current time. Order creation uses the same function, so closed stores accept instant orders.

Fix:
- Implement `is_open_at(store, now_utc)` using the `opening_hours` JSON (`{"mon": [["09:00","21:00"]], ...}`) in `stores.timezone`, supporting multiple ranges and ranges past midnight.
- If there are no hours, return `False` and show the store as "Hours not set" (and block go-live without hours, as the plan already says).
- Use it everywhere: search badges, store page, the "open now" filter and order creation.

### C5. Selling above MRP is allowed
There's no check anywhere that the counter price, online price, POS override or markdown is ≤ MRP. Selling above MRP isn't allowed for packaged goods in India.

Fix: when `mrp_paise` is set, validate `price_paise <= mrp_paise` and `online_price_paise <= mrp_paise` in:
- the listings PATCH and bulk endpoints
- catalog import (row error)
- POS price override (reject)

Return a clear error code `PRICE_ABOVE_MRP`.

### C6. Markdowns are permanent and can go below cost
- A markdown overwrites `online_price_paise` forever, there's no record of the original, and there's no floor.
- Fix: add `store_products.markdown_until TIMESTAMPTZ NULL` and `markdown_reason TEXT NULL`, or a small `price_changes` table (preferred: `id, store_id, product_id, field, old_paise, new_paise, reason, actor_type, actor_id, starts_at, ends_at`).
  - A markdown sets `ends_at = now + policy.markdown_duration_days` (default 14). A worker reverts expired markdowns, also logged.
  - The floor is `new_price >= cost_paise × (1 + policy.min_margin_pct/100)` (default `min_margin_pct = 0`, i.e. never below cost).
  - If the floor blocks the markdown, propose `return_to_vendor` / `transfer` instead, or just flag it.
  - If cost is unknown, don't auto-execute; send it to approval with "cost not set".

---

## P1 — Formulas that produce misleading numbers

### C7. Sales velocity (`ops_agent/forecasting.py`)
Problems:
- `days_since_last_sale` is computed only from the last 28 days. Anything without a sale in 28 days gets **999**, so the slow-vs-dead distinction (30/60 days) never works, and explanations literally say "Zero sales in 999 days".
- New products (imported yesterday) also get 999 and are flagged as dead stock.
- ADS divides by 28 even if the product has only existed for 5 days, and counts stocked-out days as zero demand, which understates demand.
- ADS is rounded to 2 decimals before use, so slow sellers become 0.0.
- The docstring promises `dow_weights`, but nothing computes them.

Fix:
- `last_sale_at`: `MAX(created_at)` over **all** `SALE_*` movements (no window).
- `first_stock_at`: earliest `OPENING`/`RECEIPT` movement.
- `days_since_last_sale = today - last_sale_at`, or `None` if never sold. Add `days_in_stock_without_sale = today - first_stock_at` for never-sold items.
- `days_observed = number of days in the window on or after first_stock_at on which the product had on_hand > 0` (reconstruct the end-of-day on_hand from movements). `ADS = units_sold_in_window / max(days_observed, 1)`.
- Also return `daily_sales_stddev` (over the observed days), `sales_events_count` and `days_observed`, which C8 and C10 need.
- Keep full precision internally; round only for display.
- DOW weights: either implement `weight_d = avg sales on weekday d / overall daily avg` (only when `days_observed >= 28`) and use it in the cover forecast, or delete the docstring mention. Pick one and say which.

### C8. Reorder point, reorder quantity and stockout trigger
Problems:
- `ROP = lead_time × ADS + safety_buffer`, where the "safety buffer" is the **online display buffer** (`online_buffer or 2`), an unrelated concept.
- `stockout_risk` uses an arbitrary `doc < lead_time + 2`.
- The detector only fires when `ads > 0.1`, so an item selling 2/month with 0 on hand is never reordered.
- The target is fixed at 14 days, so with a 20-day lead time the formula goes negative and falls back to MOQ.
- `reserved` and open POs are ignored.
- The owner's own `store_products.reorder_point` / `reorder_qty` are **never read**.
- The lead time silently defaults to 3 days.

Fix (document these formulas in code):
```
L   = supplier lead_time_days                (if missing: don't auto-PO; action says "lead time not set")
R   = policy.review_period_days               (default 7: how often reorders are reviewed)
z   = policy.service_level_z                  (default 1.65 ≈ 95% service level)
SS  = ceil(z × daily_sales_stddev × sqrt(L))  (safety stock)
ROP = ceil(ADS × L) + SS                      (unless store_products.reorder_point is set → use that)
position = on_hand − reserved + open_po_qty
trigger when position <= ROP and (ADS > 0 or position <= 0 and the item ever sold)
target = ceil(ADS × (L + R)) + SS
qty = target − position                       (unless store_products.reorder_qty is set → use that)
qty = max(MOQ, ceil(qty / pack_qty) × pack_qty); skip if qty <= 0
```

### C9. Cost price is invented
`detectors.py`: `cost_paise = p["cost_paise"] or p["supplier_cost_paise"] or int(p["price_paise"] * 0.75)`, i.e. a made-up 25% margin.

Fix: use the cost in this order:
1. `store_products.cost_paise`
2. the latest GRN `unit_cost_paise` for that product
3. the preferred supplier cost

If none exists, set `cost = None`. Then skip the capital or value calculations for that SKU, mark the action `missing: ["cost_paise"]`, and never auto-execute anything that depends on cost.

### C10. Dead / slow stock detector
Problems:
- The hardcoded `on_hand > 5`, `tied_up_capital > 50000` (₹500), and 10%/20% discount levels aren't settings.

Fix:
- Add policy fields `dead_stock_min_units` (default 5), `dead_stock_min_value_paise` (default 50000), `slow_markdown_pct` (default 10) and `dead_markdown_pct` (default 20), editable in the ops settings UI.
- Use C7's `days_since_last_sale`. For never-sold items, use `days_in_stock_without_sale`, and the explanation must say "Not sold since it was stocked N days ago", not "999 days".

### C11. Near-expiry detector
Problems:
- Batches that have **already expired** (`days_left < 0`) still get a markdown proposal. They must be written off (an `EXPIRED` movement for the batch qty, plus a removal task). Never propose selling them.
- The markdown applies to the whole product price (all batches), while only one batch is expiring.
- `b["cost_paise"]` can be NULL, so `int(qty * None)` crashes.
- The 15%/25% levels and the "≤ 7 days" cutoff are hardcoded.

Fix:
- `days_left < 0` → action `write_off_expired`.
- `0 ≤ days_left ≤ policy.near_expiry_days` → propose a markdown only if `expiring_batch_qty / on_hand >= policy.expiry_markdown_min_share` (default 0.5). Otherwise propose a "move to front / FEFO check" task with no price change.
- Discount levels come from policy (`expiry_markdown_pct_near`, `expiry_markdown_pct_final`, `expiry_final_days`).
- Cost lookup is null-safe (C9).

### C12. Impact estimates are inflated or mislabelled
| Current field | Problem | Replace with |
|---|---|---|
| `prevented_lost_sales_paise = reorder_qty × price` | Claims the full revenue of the whole reorder as "prevented lost sales" | `revenue_at_risk_paise = ADS × max(0, L − days_of_cover) × price`: expected sales lost during the gap if not reordered (0 if cover > L) |
| `capital_unlocked_paise = on_hand × cost` | A markdown doesn't "unlock" all capital | `stock_value_at_cost_paise = on_hand × cost` (label: "Stock value at cost"), plus `margin_per_unit_after_markdown_paise = new_price − cost` |
| `margin_discount_pct` | It's just the discount %, not a margin | Remove; `discount_pct` already exists |
| `prevented_shrinkage_paise = batch_qty × cost` | Assumes all of it would expire | `value_at_risk_paise = batch_qty × batch_unit_cost` (label: "Value expiring") |

Update `OpsAgentInboxPage.tsx` labels to match.

### C13. Fake confidence scores
`confidence` is hardcoded (0.95, 0.85, 0.90, 0.80, 1.0), and the UI shows it as "Confidence: 95%".

Fix: remove `confidence`, or make it nullable and stop writing it. Add `evidence: {days_observed, sales_events_count, last_sale_at, first_stock_at}` and show "Based on N sales over D days" in the inbox. If `days_observed < 14` or `sales_events_count < 5`, add a `low_data` flag and **never auto-execute** low-data actions.

### C14. Store "health score"
`ops_agent/service.py`: `penalties = stockout×5 + dead×3 + neg×10 + expiry×4; score = max(20, min(100, 100 − penalties))`. The weights are arbitrary, it can never go below 20, and it counts *pending inbox actions*, so approving or rejecting them changes the "health".

Fix: replace it with concrete KPIs computed from live data (not from the action inbox):
- `in_stock_rate` = listed active SKUs with available > 0 ÷ listed active SKUs
- `stock_value_at_cost_paise` = Σ max(on_hand, 0) × cost (only SKUs with cost) + `skus_missing_cost` count
- `dead_stock_value_paise`, `expiring_value_paise` (next N days), `negative_stock_skus`, `pending_actions`

If a single headline number is still wanted, use `in_stock_rate` (explainable). Otherwise drop the score.

Also fix `inventory_value_paise`: the current `SUM(on_hand × cost)` lets negative on_hand subtract value and silently drops NULL-cost SKUs.

---

## P2 — Shown to customers or staff; must be honest

### C15. Recommendation "lift" is hardcoded
`recommendations/lift_engine.py` (store-scoped section around lines 405–470):
- Store co-purchase pairs get `"lift": 1.5`.
- Category fallback gets `"lift": 1.2`.
- "Frequently bought together (N orders)" is shown even when N = 1.
- Legacy pairs with NULL lift produce text like "1.0x higher affinity across 0 orders".

Fix:
- Compute the real lift from the store's `order_items` and POS sale items: `lift = P(A∧B) / (P(A)·P(B))` over transactions in the window.
- Only label "Frequently bought together" when `co_count >= policy.min_copurchase_count` (default 3) **and** lift > 1.
- The category fallback gets no `lift` field. Its reason is "Popular in <category> at this store", and its score is the item's sales rank in the last 28 days.
- Never print a lift that wasn't computed.

### C16. Assistant reply text can contain invented numbers
`marketplace/assistant.py`:
- The `reply` is the LLM's free text. It can state totals or prices ("₹468 total") that differ from the computed `subtotal_paise`.
- A budget in the message ("under 500") is never checked.
- The canned reply "I've prepared your basket in the shared cart!" is shown on checkout intent even though the server added nothing.

Fix:
- Have the LLM output a `budget_paise` field (nullable).
- Server-side, after re-pricing from the DB: if `subtotal > budget`, drop the lowest-priority lines until it fits. If it still doesn't fit, say so.
- Build every number in the reply from computed values (e.g. append a server-generated line: "Total ₹X at <store> (N items)"). Instruct the LLM not to state prices or totals, and strip `₹\d` patterns from the LLM text as a safety net.
- Checkout-intent reply: "Your cart has N items (₹X). Review and check out from the cart." using `req.cart` re-priced from the DB, or "Your cart is empty" if it is.

### C17. Discount % rounding
`shop/lib/format.ts::formatDiscount` uses `Math.round`, so 9.6% shows as "10% OFF", which overstates the discount. Use `Math.floor`, and show it only when `mrp > price`.

### C18. Tax is stored but never used
`store_products.tax_rate_bps` is imported but ignored in orders, POS and the UI.

Fix: treat prices as **GST-inclusive** (the Indian retail norm), so no tax is added on top. When creating `order_items` and `pos_sale_items`, store `tax_paise = round(line_total × r / (10000 + r))` with r = `tax_rate_bps`. Show "Inclusive of all taxes" plus a tax breakup on the order page and the POS receipt.

(Side note, a naming fix: in `catalog/import_service.py` the variable `tax_rate_pct` actually holds bps. Rename it to `tax_rate_bps`, and use `rupees`-style Decimal parsing instead of `int(float(x) * 100)` to avoid truncation, e.g. 12.5 → 1250 is fine but 0.1 + float error isn't.)

### C19. Procurement UI invents data and has float-to-paise errors
`ProcurementPage.tsx`:
- The **invoice number** is prefilled with `INV-<random>` and the **batch number** with `BAT-<random>`. These must come from the supplier's actual invoice and the product packaging, so make them empty required fields. Batch number is optional only for non-perishable categories; expiry date is required for perishable ones.
- `unit_cost_paise = Number(value) * 100` produces non-integer paise (19.99 → 1998.9999…). Use `Math.round(Number(value) * 100)` and validate it's > 0.

### C20. Smaller items
- `PosScreen.tsx`: hardcoded fallback store `"sto_indiranagar"`. Remove it and require selecting a store from the user's memberships.
- `SearchPage.tsx`: `Math.ceil(total / 24)` hardcodes the page size. Use `page_size` from the API response.
- `inventory/availability.py`: `few_left_threshold = category or settings` treats a category value of `0` as missing. Use explicit `is not None` checks (same for buffers).
- `auth/routes.py`: the OTP uses `random.randint`. Use `secrets.randbelow(900000) + 100000`. Check that the pickup code generation also uses `secrets`.

### C21. Legacy endpoints full of invented metrics are still mounted
`/api/growth/*`, `/api/console/*`, `/recovery/*`, `/api/upsell-stats`, `/api/dashboard` and legacy `/api/chat` are still mounted in `backend/main.py`, though the new UI doesn't use them. They compute things like:
- revenue attribution with a fixed `recovery_attribution_percent = 60`
- "AI incremental revenue"
- a festival `lift_multiplier = 1.35`
- recovery-coupon discounts
- velocity from AI-chat orders only (the Postgres datetime bug noted in plan 05 §2)

Fix: unmount these routers (keep the code in the repo for now) and list them in the report. Kshitij will decide whether to delete them.

### C22. The ops scan schedule isn't wired
Plan 05 said the ops agent runs every 15 minutes, but `workers/run.py` doesn't schedule it. It only runs when someone clicks "Run scan" with `auto_execute=True` by default.

Fix, after C1/C2/C13 are done:
- add the scheduled loop with `policy.scan_interval_minutes` (default 60)
- make the manual endpoint default to `auto_execute=False` (preview)

---

## Tests to write (Kshitij runs them)
`tests/platform/test_calculations.py`:
1. Running the ops scan 5 times in a row on a dead-stock item leaves **one** markdown at the policy % off the regular price, not compounded. It also creates no duplicate pending actions and no duplicate POs.
2. A markdown never goes below cost, never above MRP, and reverts after `ends_at`.
3. A product first stocked 3 days ago with no sales isn't flagged dead. A product last sold 45 days ago is "slow", and one last sold 70 days ago is "dead", with correct day counts in the explanation.
4. ADS excludes stocked-out days. The ROP/qty formulas match hand-computed values for a fixture (include lead time > review period, open POs and reserved units).
5. An item with 0 on hand and slow sales (ADS 0.07) triggers a reorder.
6. No cost → no capital figures, `missing` contains `cost_paise`, and nothing auto-executes.
7. An expired batch → write-off action, never a markdown.
8. Order creation uses the store columns: a free-delivery store charges 0; a ₹25 fee store charges 2500; below min order → 409; outside the radius → 409; a store with no lat/lng → delivery rejected.
9. `is_open_at`: open/closed at various times including past midnight and timezone edges, and a closed store rejects instant orders.
10. `PRICE_ABOVE_MRP` is enforced on listing PATCH, import and POS override.
11. Co-purchase lift is computed correctly on a small fixture, and pairs below `min_copurchase_count` aren't labelled "frequently bought together".
12. Assistant (LLM mocked): a budget of ₹500 with a basket priced at ₹620 in the DB → lines dropped to fit (or a clear "couldn't fit" message), the reply total equals the computed subtotal, and LLM-invented prices are removed from the text.
13. GST breakup: a ₹118 line at 1800 bps gives tax ₹18.00.

Frontend manual checks (in the report): a free-delivery store shows "Free delivery"; the pickup cart total equals the subtotal; the discount label for MRP ₹100 / price ₹90.40 shows "9% OFF"; procurement has no prefilled invoice or batch numbers.
