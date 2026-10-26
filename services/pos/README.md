# CartPilot POS Microservice (`pos`)

**Port:** `8007`  
**Database Role:** `svc_pos`  
**Database Schema:** `pos`  
**Spec Reference:** Spec 17 (§2.1, §3.1, §4.3, §4.5, §4.6, §5, §6, Track C5)

## Overview
The POS Microservice is an independent, sovereign domain service owning counter sales, bill quoting, cash/UPI/card payments, offline bill synchronization, counter approvals (`approval_requests`), and item returns / bill voids.

## Architecture & Integration
1. **Authoritative Pricing:** Counter quotes and sales read live prices, tax rates, pack options, and cost snapshots authoritatively from `catalog.v_store_prices`. For offline sales, historical prices are validated against `catalog.v_price_history` at `sold_at`.
2. **Decoupled Stock Writes:** POS does not directly alter stock tables. On sale or return, POS emits `pos.sale_recorded` and `pos.return_recorded` into `pos.outbox`. The Inventory consumer asynchronously records `SALE_POS`, `RETURN`, and `DAMAGE` stock movements.
3. **Counter Approvals:** Cashiers request approvals for discounts over limit, bill cancellations, returns, and price overrides via `/api/stores/{store_id}/approvals/requests*`. Store Ops aggregates pending requests via `/internal/approvals/pending`.
4. **Contract Views Published:**
   - `pos.v_sales`
   - `pos.v_sale_lines`
   - `pos.v_returns`
