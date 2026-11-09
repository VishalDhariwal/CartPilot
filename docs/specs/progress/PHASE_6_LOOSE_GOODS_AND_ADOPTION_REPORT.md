# Phase 6 Report: Kirana Adoption & Loose Goods (Spec 09)

> **Document Status:** Active Implementation Report  
> **Based on:** [`docs/specs/09_KIRANA_ADOPTION_AND_LOOSE_GOODS_PLAN.md`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docs/specs/09_KIRANA_ADOPTION_AND_LOOSE_GOODS_PLAN.md)  
> **Builds on:** Migrations 001–007, Stock Ledger & Audit Hash Chains, Honest Calculations (Spec 08)

---

## 1. Technical & Product Roadmap Breakdown

Spec 09 addresses the ground reality of Indian kirana stores: bahi-khata diaries, unrecorded rush-hour cash sales, and loose staples (atta, dal, sugar, oil) sold by weight or rupee denomination (*"₹50 ka atta"*).

```mermaid
graph TD
    P1[Phase 1: Core Loose Goods & Pricing Foundations] --> P2[Phase 2: Digital Udhaar Khata]
    P1 --> P3[Phase 3: Kirana Counter POS Rework]
    P2 --> P4[Phase 4: Day-1 Diary Mode & Stock Reconciliation]
    P3 --> P4
```

| Phase | Core Deliverables | Success Signal | Status |
|---|---|---|---|
| **Phase 1: Core Foundations** | Migration 008 (`price_unit_qty`, `pack_options`, `quick_weights`, `repack_qty`), canonical integer pricing helpers, POS loose items support, store repacking | Integer math precision, migration applied cleanly, backend 200 OK | **COMPLETED** |
| **Phase 2: Digital Udhaar Khata** | `store_customers`, `khata_entries` ledger, POS Udhaar payment option, WhatsApp/SMS balance reminders | Regular customer credit tracking without paper diary | *Next* |
| **Phase 3: Kirana Counter POS Rework** | Top 40 fast-mover quick grid, loose goods presets (250g, 500g, 1kg), dynamic UPI QR code, print/WhatsApp bill | Speed faster than paper bahi-khata during rush hour | *Planned* |
| **Phase 4: Diary Mode & Reconciliation** | Wholesaler bill photo receiving, daily 2-min mini-counts, `SALE_UNRECORDED` adjustments, billing coverage metric, daily galla closing | Stock accuracy maintained even with unbilled counter sales | *Planned* |

---

## 2. Phase 1 Accomplishments & Changes

### 2.1 Database Schema Migration 008
- File: [`ops/migrations/008_loose_goods_and_adoption.sql`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/ops/migrations/008_loose_goods_and_adoption.sql)
- Applied via: [`ops/migrate.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/ops/migrate.py) with SHA-256 checksum verification.
- **Key Schema Changes:**
  1. `store_products`:
     - `price_unit_qty INT NOT NULL DEFAULT 1 CHECK (price_unit_qty > 0)`: Stored price is per `price_unit_qty` (e.g. 1000 for ₹55/kg).
     - `pack_options JSONB NULL`: Online pack choices (e.g. `[{"label": "500 g", "qty_g": 500}, {"label": "1 kg", "qty_g": 1000}]`).
     - `quick_weights JSONB NULL`: Counter POS preset buttons in grams (e.g. `[250, 500, 1000, 2000, 5000]`).
  2. `products`:
     - `repack_of_product_id TEXT NULL REFERENCES products(id)`: Links pre-packed packets to source loose staples.
     - `repack_qty INT NULL`: Grams or millilitres packaged per unit.
  3. `supplier_products`:
     - `purchase_unit_label TEXT NULL`: Wholesale purchase units ("bori 50 kg", "tin 15 L").
     - `purchase_unit_qty INT NULL`: Base unit quantity per purchase unit (e.g. 50000 g).
  4. `categories`:
     - `handling_loss_bps INT NOT NULL DEFAULT 0`: Expected natural handling drift/shrinkage (e.g. 50 = 0.5%).
  5. `pos_sale_items`:
     - `entered_as TEXT NULL CHECK (entered_as IN ('qty', 'weight', 'amount', 'scale'))`.
     - `requested_amount_paise BIGINT NULL`: When customer requests a fixed rupee amount ("₹50 ka atta").
     - `price_unit_qty INT NOT NULL DEFAULT 1`.
  6. `order_items`:
     - `price_unit_qty INT NOT NULL DEFAULT 1`.
     - `pack_label TEXT NULL`: e.g. "500 g", "1 kg".
  7. `stock_movements`:
     - Expanded `type` check constraint to include `REPACK_OUT`, `REPACK_IN`, and `SALE_UNRECORDED`.

---

### 2.2 Canonical Pricing Helper Engine
- File: [`backend/core/pricing.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/pricing.py)
- **Mathematical Formulations (No Floats):**
  - **Line Total:**
    $$\text{line\_total} = \left\lfloor \frac{2 \times \text{qty} \times \text{price\_paise} + \text{price\_unit\_qty}}{2 \times \text{price\_unit\_qty}} \right\rfloor$$
    *(Guarantees exact ROUND_HALF_UP in pure integer arithmetic).*
  - **Quantity from Rupee Amount ("₹50 ka atta"):**
    $$\text{qty\_g} = \left\lfloor \frac{\text{amount\_paise} \times \text{price\_unit\_qty}}{\text{price\_paise}} \right\rfloor$$
  - **GST Inclusive Breakdown:** Standardized integer breakdown across POS and Orders.
  - **Handling Loss Allowance:** Natural shrinkage calculation based on throughput.

---

### 2.3 Store POS Upgrades
- File: [`backend/pos/routes.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/pos/routes.py)
- **Lookup:** Product lookup returns `price_unit_qty`, `quick_weights`, and `pack_options`.
- **MRP Enforcement:** Legal Metrology check is strictly applied to packaged goods (`unit == 'piece'`), allowing loose staples to be priced freely per kg.
- **Amount & Weight Inputs:** Directly calculates base grams from `requested_amount_paise` and records `entered_as`.

---

### 2.4 Online Storefront & Availability
- Files: [`backend/inventory/availability.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/inventory/availability.py), [`backend/marketplace/listing_index.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/marketplace/listing_index.py)
- Loose staples (`unit != 'piece'`) are now displayed online whenever the store configures `pack_options`.
- Order placement calculates line totals via `calc_line_total` and stores `pack_label`.

---

### 2.5 Store Repacking Engine
- Files: [`backend/inventory/service.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/inventory/service.py), [`backend/inventory/routes.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/inventory/routes.py)
- Function: `repack_stock(...)`
- Endpoint: `POST /api/stores/{store_id}/inventory/repack`
- Atomically posts `REPACK_OUT` on bulk loose stock and `REPACK_IN` on pre-packed packets within a single transaction, preserving cryptographic audit hash chains.

---

## 3. Phase 3: Kirana Counter (POS) Rework (Completed)

Implemented full counter enhancements designed for high-speed Indian kirana operations:

### 3.1 Fast-Selling Items Grid (~40 products)
- **Visual Tap Grid:** Top fast-moving items ranked by counter volume with category pills (Grocery & Staples, Dairy, Snacks, Beverages, Personal Care).
- **One-Tap Addition:** Tapping packaged goods immediately adds +1 to bill; tapping loose goods opens the weighing sheet.

### 3.2 Loose Goods Weighing & Amount Modal
- **Tab 1: By Weight (तोल कर):**
  - Quick weight presets: `250g`, `500g`, `1kg`, `2kg`.
  - Custom weight input in grams with real-time price preview.
- **Tab 2: By Amount (रुपये से - "₹50 ka atta"):**
  - Cashier enters rupee amount (e.g. ₹50).
  - Calculates exact grams using `qty_from_amount(amount, price, 1000)` (e.g. 909g for atta at ₹55/kg).
  - Sends `entered_as: 'amount'` and `requested_amount_paise: 5000` to backend.

### 3.3 Dynamic UPI QR Code
- Built-in UPI QR code generator (`qrcode` library) generating standard `upi://pay?pa=...&am=...&pn=...` URIs.
- When UPI mode is selected, displays a dynamic QR code on screen with the exact bill amount. Customers can scan directly using PhonePe, Google Pay, Paytm, or BHIM.

### 3.4 Cash Change Tender Calculator
- Quick tender buttons (`₹100`, `₹200`, `₹500`, `₹2000`, `Exact`).
- Real-time "Change to return" display for the cashier.

### 3.5 Post-Sale Actions & WhatsApp Receipt
- **WhatsApp Digital Receipt:** One-tap button formatting an itemized bill receipt and opening `https://wa.me/91...` to send to customer mobile.
- **Thermal Slip Printing:** Direct `window.print()` trigger formatted for receipt slips.
- **Start Next Sale:** Quick reset button and autofocus for next customer in line.

