# CartPilot Store Core Microservice (`services/core`)

**Port:** `8002`  
**Database Role:** `svc_core`  
**Schema Owned:** `core`  
**Spec Reference:** [`docs/specs/16_SERVICES_ARCHITECTURE_PLAN.md`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docs/specs/16_SERVICES_ARCHITECTURE_PLAN.md) §2.1, §2.2, §3.3, §4.1, Track 5  

---

## 1. Responsibilities

The Store Core service is the transactional engine of CartPilot. It manages all store-side and customer-side retail operations:
- **Catalog & SKUs:** Products, categories, pack sizes, MRP, tax rates, CSV bulk imports.
- **Inventory & Stock:** Stock on hand, reserve hold allocations, stock movements, batches, counts, reconciliations.
- **Point of Sale (POS):** Fast cashier sales, barcode scanning, customer billing, item returns.
- **Orders:** Store order fulfillment workflow (pending -> confirmed -> picking -> ready -> completed) and shopper order placement.
- **Procurement & Buying:** Suppliers, purchase orders, goods receipt notes (GRN), restock suggestions.
- **Money & Cashflow:** Day close records, petty cash expenses, supplier ledger, GST breakdown.
- **Store Operations:** Automated ops scans, approvals, store policy enforcement, staff activity audit.
- **Customer Notifications:** Push notifications for order state changes.

---

## 2. Security & Database Isolation

- **Role:** Connects exclusively as `svc_core` (or `cp_system` for system transactions).
- **Schema:** Read/Write on `core.*`. Direct access to `identity.*` or `market.*` is blocked.
- **Published Cross-Schema Contracts:**
  - `identity.v_store_profile`: Store status, slug, name, settings.
  - `identity.v_public_stores`: Verified merchant listings.
  - `identity.v_staff_names`: Display names for activity logs without exposing user credentials.
- **Request Context:** Forwarded by gateway with verified `X-CP-Ctx` signed token; session context set via `SELECT sec.ctx_tenant(), sec.ctx_store(), sec.ctx_user(), sec.ctx_role()`.

---

## 3. Endpoints

- `GET /healthz` - Fast liveness probe.
- `GET /readyz` - Readiness probe (checks DB pool & store profile access).
- `/api/stores/{store_id}/*` - Store management (catalog, inventory, pos, orders, procurement, money, ops).
- `/api/orders/*` - Customer order placement & tracking.
- `/api/push/*` - Web push subscriptions.
- `/webhook`, `/api/payments/webhook*` - Payment provider webhooks.
