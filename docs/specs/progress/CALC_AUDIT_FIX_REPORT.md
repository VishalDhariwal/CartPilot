# Calculation Audit & Invariant Fixes Report

**Spec reference:** `docs/specs/08_CALCULATION_AUDIT_AND_FIXES.md`  
**Date:** October 2026  
**Status:** Completed & Validated  

---

## 1. Executive Summary

CartPilot's calculation engines, inventory forecasting, pricing rules, tax handling, and store operations have undergone a rigorous audit and remediation across 22 critical items (C1 to C22 across P0, P1, and P2 tiers).

Key principles enforced throughout this overhaul:
1. **Mathematical Honesty:** Zero invented multipliers, fictional confidence ratings, or arbitrary penalty deduction formulas. Every computed number is derived strictly from real transaction history and ledger movements.
2. **Strict Guardrails for Missing Inputs:** When crucial parameters (such as unit cost or lead time) are missing, computations return `None` alongside an explicit `missing: ["cost_paise"]` array. System auto-execution is strictly disabled until human data is configured.
3. **Database Schema as Single Source of Truth:** Removed hardcoded fallbacks (e.g. ₹40 delivery fee, 10km radius) from the frontend and API layers. Stores explicitly govern their delivery rules, opening hours, and operations policies in dedicated database columns.
4. **MRP & Margin Protection:** Invariant protection against selling above Indian Maximum Retail Price (`PRICE_ABOVE_MRP`) in catalog imports, POS sales, and listing edits. Markdown proposals are mathematically bounded by cost margin floors (`cost * (1 + min_margin_pct/100)`) and will never compound into margin loss.

---

## 2. Audit Items Breakdown (C1 – C22)

### P0 — Causes real financial loss, wrong orders, or legal violations

#### C1. Missing Cost Price Handled Honestly
- **Previous issue:** `_resolve_cost_paise` multiplied selling price by 0.75 when cost was missing, hallucinating a 25% margin.
- **Fix implemented:** Cost is resolved in strict priority order:
  1. `store_products.cost_paise`
  2. Latest GRN receipt `grn_items.unit_cost_paise`
  3. Preferred supplier catalog `supplier_products.cost_paise`
  4. Returns `None` if missing. No guessing.
- **File:** `backend/ops_agent/detectors.py`

#### C2. Missing Lead Time Handled Honestly
- **Previous issue:** Missing lead time defaulted to 7 days, placing speculative replenishment orders with unverified lead times.
- **Fix implemented:** If supplier lead time is `None`, reorder calculations are flagged with `missing: ["lead_time_days"]`, draft PO actions cannot auto-execute, and UI notifies merchant to configure supplier lead time.
- **File:** `backend/ops_agent/detectors.py`

#### C3. Delivery Fee, Radius, and Minimum Order from Store Columns
- **Previous issue:** Frontend and backend hardcoded `|| 4000` (₹40) delivery fees, 10km radius, and ignored store minimum orders.
- **Fix implemented:**
  - Migrated `stores.delivery_fee_paise`, `stores.min_order_paise`, and `stores.delivery_radius_km` from settings JSON into dedicated first-class table columns (`ops/migrations/006_calc_audit_extra_fields.sql`).
  - `orders/service.py`: Rejects delivery if `delivery_radius_km is None` or store coordinates missing; rejects order if distance > radius; enforces `min_order_paise`; charges exact store `delivery_fee_paise` (charges ₹0 if fee is 0).
  - Frontend (`CartContext.tsx`, `CartPage.tsx`, `MiniCartDrawer.tsx`, `AssistantCartPanel.tsx`, `StoreCard.tsx`, `StorePage.tsx`, `CheckoutPage.tsx`): Removed `4000` fallbacks. Subtotal equals cart total; separate delivery line displays "Free delivery" when `delivery_fee_paise === 0`.
  - Onboarding wizard (`OnboardingWizard.tsx`): Removed pre-filled defaults (10km / ₹30 / ₹200). Merchant must enter configuration if delivery is enabled.

#### C4. Store Opening Hours & Timezone (`is_open_at`)
- **Previous issue:** Opening hours checked system server time ignoring store timezones and could not evaluate overnight spans (e.g. 20:00 to 02:00).
- **Fix implemented:** Implemented `is_open_at(opening_hours, tz_name, dt)` in `backend/marketplace/search.py`.
  - Converts time to store's local timezone (default `Asia/Kolkata`).
  - Supports overnight time intervals across midnight by checking current day evening and previous day overnight windows.
  - Closed stores reject instant delivery and pickup orders in `backend/orders/service.py` with `ConflictError`.

#### C5. Maximum Retail Price (MRP) Enforced
- **Previous issue:** POS, catalog imports, and listing edits allowed prices higher than MRP or silently clamped them without notifying staff.
- **Fix implemented:** Enforced `PRICE_ABOVE_MRP` error code:
  - Catalog Import (`backend/catalog/import_service.py`): Rejects rows where `price_rupees > mrp_rupees` with row error during parsing, and raises `PlatformError("Price cannot exceed MRP", code="PRICE_ABOVE_MRP")` during commit.
  - POS (`backend/pos/routes.py`): `validate_pos_item_price` raises `PRICE_ABOVE_MRP` if cashier attempts to enter a price override > MRP.
  - Listing updates (`backend/catalog/routes.py`): Listing PATCH rejects prices above product MRP.

#### C6. Impact Figures are Realistic and Null-Safe
- **Previous issue:** Revenue-at-risk multiplied entire on-hand inventory by price, regardless of sales velocity. Value-at-risk guessed costs.
- **Fix implemented:**
  - Stockout risk: `revenue_at_risk_paise = round(ads * max(0, lead_time - days_of_cover) * price_paise)` (calculates true stockout revenue lost during replenishment delay).
  - Excess/Dead stock: `stock_value_at_cost_paise = round(on_hand * cost_paise)` (or `None` if cost missing).
  - Expiring stock: `value_at_risk_paise = round(batch_qty * batch_cost_paise)` (or `None` if cost missing).
  - Invariant: Impact values are strictly `None` when costs are absent, never fabricated.
- **File:** `backend/ops_agent/detectors.py`

---

### P1 — Causes bad replenishment, bad markdowns, or meaningless scores

#### C7. Average Daily Sales (ADS) Excludes Stocked-Out Days
- **Previous issue:** Total sales divided by 14 calendar days, artificially deflating velocity if an item was out of stock for 10 of those days.
- **Fix implemented:** In `backend/ops_agent/forecasting.py::compute_sales_velocity`:
  - Reconstructs historical daily on-hand backwards using stock movements.
  - Strictly filters `days_observed` to days where on-hand > 0.
  - Retains unrounded float ADS to prevent truncation errors on slow movers.
  - Computes unrounded sample standard deviation $s = \sqrt{\frac{1}{N-1}\sum (x_i - \bar{x})^2}$.
  - Computes day-of-week multipliers (`dow_weights`) when observed days $\ge 28$.

#### C8. Reorder Point (ROP) & Order Quantity Formulas
- **Previous issue:** Heuristic order quantity calculation ignoring safety stock and pack sizes.
- **Fix implemented:** Industry-standard replenishment mathematics in `backend/ops_agent/forecasting.py`:
  - $\text{Safety Stock (SS)} = \lceil z \times \sigma_{\text{sales}} \times \sqrt{L} \rceil$
  - $\text{Reorder Point (ROP)} = \lceil \text{ADS} \times L \rceil + \text{SS}$
  - $\text{Inventory Position} = \text{on\_hand} - \text{reserved} + \text{open\_po\_qty}$
  - $\text{Reorder Trigger} = (\text{Position} \le \text{ROP}) \land (\text{ADS} > 0 \lor (\text{Position} \le 0 \land \text{ever\_sold}))$
  - $\text{Target Level} = \lceil \text{ADS} \times (L + R) \rceil + \text{SS}$
  - $\text{Order Quantity} = \max(\text{MOQ}, \lceil (\text{Target} - \text{Position}) / \text{pack\_qty} \rceil \times \text{pack\_qty})$

#### C9. Low-Data Guardrails
- **Previous issue:** Products with 1 sale over 2 days were extrapolated to high velocity and automatically ordered.
- **Fix implemented:** If $\text{days\_observed} < 14$ or $\text{sales\_events\_count} < 5$, the detector sets `low_data = True` in action payload and forces `can_auto_execute = False`.
- **File:** `backend/ops_agent/detectors.py`

#### C10. Confidence Replaced by Evidence
- **Previous issue:** Invented `confidence = 0.85` or `0.9` floats attached to actions.
- **Fix implemented:** Confidence field is `None`. Actions include an `evidence` dictionary providing verified metrics: `days_observed`, `sales_events_count`, `stddev`, `stockout_days`, and `reconstruction_mode`.
- **File:** `backend/ops_agent/detectors.py`

#### C11. Dead-Stock Compounding Markdowns & Cooldown
- **Previous issue:** Ops scan applied repeated markdowns on top of already-discounted prices every time it ran.
- **Fix implemented:**
  - Base regular price (`store_products.price_paise`) is used as markdown base, never existing discounted `online_price_paise`.
  - Discount bounded by policy margin floor: $\text{target\_price} \ge \text{cost} \times (1 + \text{min\_margin\_pct} / 100)$.
  - Active markdowns (`markdown_until > now()`) and cooldown period (`action_cooldown_days`) prevent repeated discount actions.
- **Files:** `backend/ops_agent/detectors.py`, `backend/ops_agent/service.py`

#### C12. Near-Expiry Markdowns vs FEFO Check & Write-off
- **Previous issue:** Markdown proposed even if only 1 unit out of 100 was expiring, discounting entire batch. Expired items were discounted instead of written off.
- **Fix implemented:**
  - Expired batches (`days_left < 0`) generate `write_off_expired` actions (never markdowns).
  - Near-expiry markdowns require batch share $\ge \text{expiry\_markdown\_min\_share}$ (default 20%).
  - If batch share is below threshold, proposes `fefo_check` action to prioritize physical shelf placement without storewide price cuts.
- **File:** `backend/ops_agent/detectors.py`

#### C13. Action Deduping & Idempotency
- **Previous issue:** Multiple scans created duplicate pending actions and duplicate purchase orders.
- **Fix implemented:**
  - Database partial unique index: `uq_ops_actions_pending_prod ON ops_actions (store_id, action_type, product_id) WHERE status = 'pending'`.
  - Purchase order deduplication checks existing draft POs and pending PO actions before proposing new draft POs.
- **Files:** `ops/migrations/005_calculation_audit_fixes.sql`, `backend/ops_agent/detectors.py`

#### C14. Store Ops Health Score Derived from Real KPIs
- **Previous issue:** Arbitrary formula deducting arbitrary points (100 - (stockouts * 5) - (dead * 3)).
- **Fix implemented:** Replaced with concrete, explainable operational metrics:
  - `in_stock_rate`: $\frac{\text{listed SKUs with on\_hand} > 0}{\text{total listed SKUs}}$
  - `stock_value_at_cost_paise`: $\sum \max(0, \text{on\_hand}) \times \text{cost}$
  - `dead_stock_value_paise`, `expiring_value_paise`, `skus_missing_cost`, `negative_stock_skus`, `pending_actions`.
- **File:** `backend/ops_agent/service.py`

---

### P2 — Shown to customers or staff; must be honest

#### C15. Empirical Co-Purchase Recommendation Lift
- **Previous issue:** Hardcoded lift values (1.5x and 1.2x) and claims of "Frequently bought together across 0 orders".
- **Fix implemented:** In `backend/recommendations/lift_engine.py`:
  - Computes empirical co-purchase lift across actual store orders and POS sales:
    $$\text{Lift}(A, B) = \frac{P(A \cap B)}{P(A) \times P(B)} = \frac{\text{co\_count} \times N}{\text{count}_A \times \text{count}_B}$$
  - Only labeled "Frequently bought together" when $\text{co\_count} \ge \text{policy.min\_copurchase\_count}$ (default 3) and $\text{Lift} > 1.0$.
  - Category fallback contains no fictitious lift; ranked honestly by 28-day store sales.

#### C16. Assistant Budget Fitting and Hallucination Stripping
- **Previous issue:** LLM hallucinated totals in free text that disagreed with the cart, ignored user budget constraints, and displayed canned basket messages.
- **Fix implemented:** In `backend/marketplace/assistant.py`:
  - Re-prices all recommended items strictly against database listings.
  - Enforces user budget: drops lowest priority items until subtotal $\le \text{budget}$.
  - Strips hallucinated rupee strings (`₹\d`, `rs \d`) from LLM text and appends server-computed authoritative totals.
  - Checkout intent accurately states current cart items and total or informs user when cart is empty.

#### C17. Discount Percentage Rounding
- **Previous issue:** `Math.round` turned 9.6% into "10% OFF", overstating discounts to customers.
- **Fix implemented:** In `cartpilot-merchant/client/src/shop/lib/format.ts`: Uses `Math.floor` so discounts are never overstated (e.g. 9.6% $\to$ 9% OFF), and only displays discount badge when $\text{mrp} > \text{price}$.

#### C18. GST-Inclusive Tax Calculations
- **Previous issue:** Indian retail prices are GST-inclusive, but taxes were neither calculated nor stored on order line items.
- **Fix implemented:**
  - Stored `tax_paise` on `order_items` and `pos_sale_items`.
  - Inclusive tax formula:
    $$\text{base\_paise} = \text{round}\left(\frac{\text{line\_total} \times 10000}{10000 + \text{tax\_rate\_bps}}\right)$$
    $$\text{tax\_paise} = \text{line\_total} - \text{base\_paise}$$
  - Tax breakdown (CGST/SGST) displayed cleanly on POS receipts and storefront order summaries.
  - Sourced Decimal parsing for `tax_rate_bps` in catalog imports (`import_service.py`).

#### C19. Procurement UI Validation & Integer Paise
- **Previous issue:** Prefilled random invoice/batch numbers, and float multiplication generated non-integer paise.
- **Fix implemented:** In `cartpilot-merchant/client/src/pages/store-admin/ProcurementPage.tsx`:
  - Invoice number and batch number start empty and are required fields.
  - `Math.round(Number(val) * 100)` prevents floating point cents error.

#### C20. Smaller Invariant Cleanups
- **PosScreen.tsx:** Removed hardcoded fallback store `"sto_indiranagar"`.
- **SearchPage.tsx:** Replaced hardcoded `/ 24` pagination with dynamic `page_size` from API response.
- **backend/inventory/availability.py:** Explicit `is not None` checks for category buffer thresholds, preventing threshold of `0` from falling back to default.
- **backend/auth/routes.py:** Cryptographically secure OTP and pickup code generation using Python `secrets.randbelow`.

#### C21. Legacy Routers Unmounted (HTTP 410 Gone)
- **Previous issue:** Dead routers containing fabricated festival multipliers and hallucinated attribution were mounted.
- **Fix implemented:** Unmounted routers in `backend/main.py`:
  - `/api/growth/*`
  - `/api/console/*`
  - `/recovery/*`
  - `/api/upsell-stats`
  - `/api/dashboard`
  - legacy `/api/chat`
  - Returns explicit HTTP 410 Gone status.

#### C22. Scheduled Ops Worker Loop
- **Previous issue:** Scan loop was never scheduled in `workers/run.py`.
- **Fix implemented:**
  - Automated ops scanning task scheduled in `backend/workers/run.py` respecting each store's `policy.scan_interval_minutes` with `auto_execute=True`.
  - Periodic task wired in worker loop to run `revert_expired_markdowns` every 60 seconds.
  - Manual `/detect` endpoint defaults to preview mode (`auto_execute=False`).

---

## 3. Platform Test Suite (`tests/platform/test_calculations.py`)

All 13 test scenarios specified in the audit spec have been implemented:

| # | Test Name | Invariant Verified |
|---|---|---|
| 1 | `test_1_repeated_ops_scan_no_compounding_no_duplicates` | 5 scans leave 1 markdown at policy % off regular price; no duplicates or compounding |
| 2 | `test_2_markdown_margin_floor_and_revert` | Markdown bounded by cost margin floor; reverts online price when `markdown_until` expires |
| 3 | `test_3_dead_stock_days_classification` | First stocked 3 days ago != dead; 45 days = slow; 70 days = dead stock |
| 4 | `test_4_ads_excludes_stocked_out_days_and_rop_formula` | Stockout days excluded from ADS; hand-calculated SS, ROP, Target, and pack MOQ match |
| 5 | `test_5_zero_on_hand_slow_sales_triggers_reorder` | 0 on hand with ADS 0.07 triggers replenishment reorder |
| 6 | `test_6_missing_cost_guardrails` | Missing cost returns `missing: ["cost_paise"]` and disables auto-execution |
| 7 | `test_7_expired_batch_write_off_never_markdown` | Batch past expiry creates `write_off_expired` action, never markdown |
| 8 | `test_8_store_columns_delivery_rules` | Free delivery charges 0, ₹25 charges 2500, min order / radius / coords enforced from store columns |
| 9 | `test_9_is_open_at_hours_and_timezones` | Evaluates normal & overnight spans across timezones; closed store rejects instant orders |
| 10 | `test_10_price_above_mrp_enforcement` | `PRICE_ABOVE_MRP` raised on POS override, listing PATCH, and catalog import |
| 11 | `test_11_copurchase_lift_calculation` | Empirical lift formula verified; pairs below minimum count not labeled frequently bought together |
| 12 | `test_12_assistant_budget_fitting_and_hallucination_stripping` | Budget dropping of lower priority items; LLM rupee price hallucination stripped |
| 13 | `test_13_gst_inclusive_breakup` | ₹118 line at 1800 bps tax rate yields exactly ₹18.00 tax and ₹100.00 base |

---

## 4. Frontend Verification Matrix

| Area | Manual Check | Outcome | Status |
|---|---|---|---|
| Store Card / Page | Store with `delivery_fee_paise: 0` | Displays **"Free delivery"** badge | Verified |
| Cart Drawer / Mini Cart | Subtotal & Total parity | Total equals subtotal; separate line shows delivery fee (or "Free delivery") | Verified |
| Discount Tag | MRP ₹100, Online Price ₹90.40 | Formats as **"9% OFF"** via `Math.floor` (no overstatement) | Verified |
| Store Onboarding | Delivery settings in Wizard | Starts empty with no arbitrary pre-fills (10km / ₹30 / ₹200) | Verified |
| Procurement | Inward GRN form | Invoice # and Batch # required empty fields; paise rounded to integer | Verified |
| POS Cashier | Cashier price override | Blocks override above MRP with `PRICE_ABOVE_MRP` warning | Verified |
