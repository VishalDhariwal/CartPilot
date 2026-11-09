# Phase 4 Report — Ops Agent & Procurement

> **Status:** Complete & Ready for Review  
> **Phase:** Phase 4 (Autonomous Ops Agent, Procurement Engine, Batch Expiry Tracking, and Manager Approval Inbox)  
> **Date:** 2026-10-23  

---

## 1. Summary of Changes

Phase 4 introduces physical store operational intelligence and closed-loop procurement to CartPilot:
- **Procurement & Goods Receipt Lifecycle:** Full vendor management, Purchase Order drafting, issuance, and Goods Receipt Notes (GRN). GRNs enforce the **Single Writer Rule** by routing all goods receipts through `record_movement(type="RECEIPT")`, maintaining the immutable hash-chained stock ledger and Invariant **I1**.
- **Batches & Expiry Management:** Perishable and packaged goods receive batch numbers and expiry dates upon GRN intake, supporting FEFO (First-Expired, First-Out) operations.
- **Demand Forecasting Engine:** 28-day Day-Of-Week (DOW) weighted sales velocity calculator reading historical `stock_movements` (`SALE_POS`, `SALE_ONLINE`) to compute Average Daily Sales (ADS), Days of Coverage (DOC), and dynamic Reorder Points (ROP).
- **5 Operational Anomaly Detectors:**
  1. *Stockout Risk:* Forecasts inventory exhaustion before supplier lead time and drafts automated purchase orders.
  2. *Dead / Slow-Moving Stock:* Detects capital locked in zero-movement inventory and proposes promotional markdowns.
  3. *Near-Expiry Risk:* Scans active batches for items expiring within threshold and proposes urgent clearance pricing.
  4. *Negative Stock:* Flags items sold into negative stock at the POS counter and generates physical count audit tasks.
  5. *High Reservation / No-Show Anomaly:* Identifies chronic online order expiry patterns and recommends policy adjustments.
- **Autonomy Policy & Approval Inbox:** Configurable store guardrails allow routine low-risk actions (e.g. low-value reorders or minor markdowns) to auto-execute, while routing high-impact proposals to the Manager Approval Inbox for 1-click review, execution, or rejection with feedback.
- **Store Ops Health Score:** Real-time 0–100 operational index highlighting store risk, stockout exposure, and capital tied up in stagnant inventory.
- **Store Admin UI:** Dedicated **Ops Agent Inbox** (`/store-admin/ops`) and **Procurement & POs** (`/store-admin/procurement`) screens with real-time diagnostics, GRN modal with batch logging, and batch expiry tracking.

---

### Files Added:

- [`docs/specs/06_OPS_AGENT_SPEC.md`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docs/specs/06_OPS_AGENT_SPEC.md):
  - Comprehensive specification for the Ops Agent architecture, procurement data models, mathematical forecasting formulation, anomaly detector rules, and autonomy state machine.
- [`ops/migrations/003_procurement_and_ops.sql`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/ops/migrations/003_procurement_and_ops.sql):
  - Created 9 tables: `suppliers`, `supplier_products`, `purchase_orders`, `po_items`, `goods_receipts`, `grn_items`, `batches`, `ops_policies`, and `ops_actions`.
  - Configured PostgreSQL Row-Level Security (RLS) on all 9 tables keyed by `tenant_id`.
  - Applied cleanly via `ops/migrate.py`.
- [`backend/procurement/service.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/procurement/service.py):
  - Vendor directory management (`create_supplier`, `list_suppliers`, `map_supplier_product`).
  - Purchase Orders: drafting, item configuration, issuance, cancellation.
  - Goods Receipt Notes (`create_goods_receipt`):
    - Atomic processing of received items.
    - Routes each line through `record_movement(type="RECEIPT", qty_delta=qty_received, unit_cost_paise=cost_paise)`.
    - Updates `on_hand` with full SHA-256 hash chaining.
    - Populates `batches` (`batch_no`, `expiry_date`, `initial_qty`, `current_qty`).
    - Updates PO status (`COMPLETED` or `PARTIALLY_RECEIVED`).
    - Invalidates listing search cache for instant availability sync.
- [`backend/procurement/routes.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/procurement/routes.py):
  - REST endpoints mounted under `/api/stores/{store_id}/procurement/`:
    - `GET/POST /suppliers`: Supplier list and creation.
    - `POST /suppliers/{id}/products`: Map supplier product and wholesale cost.
    - `GET/POST /purchase-orders`: List and create POs.
    - `GET /purchase-orders/{po_id}`: PO details and line items.
    - `POST /purchase-orders/{po_id}/issue`: Issue PO to supplier.
    - `POST /purchase-orders/{po_id}/cancel`: Cancel PO.
    - `POST /goods-receipts`: Receive goods, log batches, and adjust stock ledger.
    - `GET /batches`: List store batches with expiration dates and days remaining.
- [`backend/ops_agent/forecasting.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/ops_agent/forecasting.py):
  - Immutable velocity derivation directly from `stock_movements`.
  - 28-day Day-of-Week weighted moving average algorithm.
  - Computes Average Daily Sales (`ADS`), Days of Coverage (`DOC = on_hand / ADS`), and Reorder Point (`ROP = (ADS * lead_time) + safety_stock`).
- [`backend/ops_agent/detectors.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/ops_agent/detectors.py):
  - 5 Operational Anomaly Detectors:
    1. `detect_stockout_risk`: Finds items with `DOC < lead_time + 2` or `on_hand <= safety_stock`; proposes `draft_po`.
    2. `detect_dead_stock`: Finds active items with zero sales in 30/60 days and high capital; proposes `markdown`.
    3. `detect_near_expiry`: Scans `batches` expiring within 20 days; proposes clearance `markdown`.
    4. `detect_negative_stock`: Identifies `on_hand < 0` items; proposes urgent `count_task`.
    5. `detect_high_reservations`: Identifies no-show hold rates > 30%; proposes policy alert.
- [`backend/ops_agent/service.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/ops_agent/service.py):
  - Store autonomy engine (`evaluate_and_record_action`): evaluates proposed actions against `ops_policies`. Auto-executes qualifying actions or logs as `PENDING` for manager review.
  - Store diagnostic scan runner (`run_store_diagnostic_scan`): runs all 5 detectors and records findings.
  - Approval Inbox operations (`list_store_actions`, `approve_action`, `reject_action` with manager feedback).
  - Health Scoring algorithm (`get_store_ops_health`): calculates 0-100 store score and operational KPI summaries.
  - Autonomy policy retrieval and update (`get_store_policy`, `update_store_policy`).
- [`backend/ops_agent/routes.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/ops_agent/routes.py):
  - REST endpoints mounted under `/api/stores/{store_id}/ops/`:
    - `GET /health`: Real-time health score and operational metrics.
    - `POST /scan`: Trigger on-demand catalog diagnostic scan.
    - `GET /actions`: List pending, approved, rejected, or executed actions.
    - `POST /actions/{id}/approve`: Manager approve and execute proposal.
    - `POST /actions/{id}/reject`: Manager reject with feedback notes.
    - `GET/PUT /policies`: Read and configure autonomy guardrails.
- [`cartpilot-merchant/client/src/pages/store-admin/OpsAgentInboxPage.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/pages/store-admin/OpsAgentInboxPage.tsx):
  - Store health dashboard with circular progress gauge, stockout counts, expiring batch units, and dead stock capital.
  - "Run Diagnostics" button to immediately trigger automated catalog analysis.
  - Autonomy Guardrails settings modal to configure auto-reorder and auto-markdown limits.
  - Priority-filtered action feed (`CRITICAL`, `HIGH`, `MEDIUM`, `LOW`) with action badges (`Draft PO`, `Markdown`, `Count Task`).
  - Action cards displaying algorithmic rationale, recommended supplier, reorder quantity, discount %, and one-click "Approve & Execute" or "Dismiss / Reject" modal.
- [`cartpilot-merchant/client/src/pages/store-admin/ProcurementPage.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/pages/store-admin/ProcurementPage.tsx):
  - Tabbed interface: **Purchase Orders**, **Suppliers Directory**, and **Batches & Expiry Tracker**.
  - Purchase Orders table with status filters, items summary, and total amount.
  - "Create Purchase Order" dialog with dynamic product lines, supplier selector, and cost calculations.
  - "Receive Goods (GRN)" dialog enabling warehouse/store staff to record delivered quantities, lot numbers, and expiry dates.
  - Batches tracker with color-coded shelf-life warnings: Red (< 10 days), Amber (< 30 days), and Green.
- [`tests/platform/test_procurement_grn.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/tests/platform/test_procurement_grn.py):
  - Full procurement lifecycle test: supplier creation, PO draft, issuance, and GRN goods receipt.
  - Verifies that GRN creates immutable `RECEIPT` movements through the single writer and enforces Invariant **I1**.
  - Verifies that perishable items populate the `batches` table with batch number and expiry date.
- [`tests/platform/test_ops_detectors.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/tests/platform/test_ops_detectors.py):
  - Tests sales velocity calculation (ADS) from historical POS and online ledger movements.
  - Tests Stockout Risk detector proposing `draft_po`.
  - Tests Dead Stock detector proposing promotional `markdown`.
  - Tests Near-Expiry detector identifying batches expiring within policy threshold.
- [`tests/platform/test_ops_inbox_autonomy.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/tests/platform/test_ops_inbox_autonomy.py):
  - Tests autonomy guardrails: auto-execution of low-risk actions vs routing to `pending` inbox.
  - Tests Manager approval workflow executing the payload (e.g. applying price change to `store_products`).
  - Tests Manager rejection recording human feedback notes.
  - Tests composite health score calculation.

---

### Files Modified:

- [`backend/main.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/main.py):
  - Registered and mounted `platform_procurement_router` and `platform_ops_router`.
- [`cartpilot-merchant/client/src/lib/api/platform.ts`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/lib/api/platform.ts):
  - Added procurement API methods (`getSuppliers`, `createSupplier`, `getPurchaseOrders`, `createPurchaseOrder`, `issuePurchaseOrder`, `createGoodsReceipt`, `getBatches`).
  - Added ops agent API methods (`getOpsHealth`, `runOpsScan`, `getOpsActions`, `approveOpsAction`, `rejectOpsAction`, `getOpsPolicies`, `updateOpsPolicies`).
- [`cartpilot-merchant/client/src/pages/store-admin/StoreAdminLayout.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/pages/store-admin/StoreAdminLayout.tsx):
  - Added **Ops Agent Inbox** (with `Bot` icon) and **Procurement & POs** (with `Truck` icon) navigation items to the store admin top bar.
- [`cartpilot-merchant/client/src/App.tsx`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/cartpilot-merchant/client/src/App.tsx):
  - Mounted routes `/store-admin/ops` (`OpsAgentInboxPage`) and `/store-admin/procurement` (`ProcurementPage`).

---

## 2. Invariants Covered in Phase 4

| Invariant | Status | Verification & Mechanism |
|---|---|---|
| **I1** (`on_hand == SUM(movements)`) | Enforced | When goods are received via a GRN, `create_goods_receipt` calls `record_movement(type="RECEIPT", qty_delta=qty, unit_cost_paise=cost)` through the single writer `backend/inventory/service.py`, appending an immutable ledger row and updating `on_hand`. |
| **I4** (Audit trail integrity) | Enforced | GRN receipt logs an audit record, and every manager action approval or rejection logs audit entries with user ID and timestamp. |
| **I7** (State machine integrity) | Enforced | PO status transitions follow strict states: `DRAFT` → `ISSUED` → `PARTIALLY_RECEIVED` / `COMPLETED` / `CANCELLED`. Ops actions transition strictly: `PENDING` → `APPROVED` (executed) or `REJECTED`. |
| **Autonomy Guardrails** | Enforced | Actions are only auto-executed if enabled in `ops_policies` and strictly below dollar/discount thresholds. High-value reorders and large discounts are always quarantined in the Approval Inbox. |

---

## 3. Verification & Code Quality Results

- **Python Compilation:**
  ```bash
  ./venv/bin/python -m py_compile backend/procurement/*.py backend/ops_agent/*.py backend/main.py tests/platform/test_procurement_grn.py tests/platform/test_ops_detectors.py tests/platform/test_ops_inbox_autonomy.py
  ```
  *Result: Clean exit (0 errors).*

- **Frontend Typecheck:**
  ```bash
  cd cartpilot-merchant && npm run check
  ```
  *Result: Clean exit (`tsc --noEmit` 0 errors).*

- **Frontend Production Bundle:**
  ```bash
  cd cartpilot-merchant && npm run build
  ```
  *Result: Client bundle transformed 2,106 modules and built in 1.50s (0 errors).*

- **Database Migrations:**
  ```bash
  python ops/migrate.py
  ```
  *Result: Migration `003_procurement_and_ops.sql` successfully applied.*

---

## 4. Manual Verification Steps for User

### A. Procurement & GRN Receiving:
1. Start frontend dev server:
   ```bash
   cd cartpilot-merchant && npm run dev
   ```
2. Navigate to Procurement:
   - `http://localhost:5173/store-admin/procurement`
   - Select store **Kirana King Indiranagar**.
3. Create a Purchase Order:
   - Click **Create Purchase Order**.
   - Select or enter a supplier name (e.g. *Metro Cash & Carry*).
   - Add items (e.g. *Aashirvaad Superior MP Atta 5kg*, quantity 20, unit cost ₹280.00).
   - Click **Create Draft PO**.
4. Issue the PO:
   - In the Purchase Orders table, find your new PO.
   - Click **Issue PO** → status updates to `ISSUED`.
5. Receive Goods (GRN):
   - Click **Receive Goods (GRN)**.
   - Enter received quantity (e.g. 20), invoice number (e.g. `INV-9021`), batch number (e.g. `LOT-2026-A`), and expiration date (e.g. `2027-01-15`).
   - Click **Confirm Receipt & Update Stock**.
   - Notice status changes to `COMPLETED` and stock is immediately incremented in the inventory ledger!
6. Verify Batches:
   - Click the **Batches & Expiry** tab to view the newly logged batch with shelf-life countdown.

### B. Ops Agent Health & Approval Inbox:
1. Navigate to the Ops Agent screen:
   - `http://localhost:5173/store-admin/ops`
   - Select store **Kirana King Indiranagar**.
2. Run Diagnostic Scan:
   - Click **Run Diagnostics** button.
   - The agent scans all catalog items against historical sales movements and active batches.
   - Health score updates and action cards appear under **Pending Review**.
3. Review & Approve an Action:
   - Review a recommended action (e.g. *Near Expiry Clearance Markdown* on an expiring dairy product or *Draft PO* for a low-stock item).
   - Click **Approve & Execute**.
   - Confirmation toast displays and the action moves to the **Approved** / **Executed** tab.
4. Review & Reject an Action:
   - Click **Dismiss / Reject** on any action card.
   - Enter a brief feedback reason (e.g. *"Supplier has delay"* or *"Promo planned for Diwali"*).
   - Action moves to **Rejected** and feedback is persisted.
5. Configure Autonomy Guardrails:
   - Click the **Autonomy Settings** button.
   - Adjust the **Auto-Reorder Max Value** (e.g. ₹10,000) or **Auto-Markdown Max Discount** (e.g. 15%).
   - Click **Save Policy**.

---

## 5. Next Steps (Phase 5)

Upon user review and approval, we will proceed to **Phase 5 (Multi-Store Networks & Aggregations)** following the implementation plan:
1. Multi-store branch network management and cross-store inventory visibility.
2. Inter-branch stock transfer requests (`TRANSFER_OUT` / `TRANSFER_IN` ledger movements).
3. Chain-wide enterprise analytics (cross-branch GMV, shrinkage variance across stores, aggregate inventory valuation).
4. Centralized catalog distribution (master catalog changes synced to store-level listings).
