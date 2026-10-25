# 17 — Splitting Store Core into Catalog, Inventory, POS, Orders, Procurement

**For:** the implementing agent
**Builds on:** `16_SERVICES_ARCHITECTURE_PLAN.md`. Same rules: single image, `CP_SERVICE`, one schema + one DB login per service, gateway forwardAuth via Identity, outbox → Redis Streams, `bootstrap.sh`.
**Starting point:** Tracks 0–6 of spec 16 are done. Store Core runs as `services/core` (port 8002).

---

## 0. Ground rules

1. **Don't commit or push anything.** The owner does all git work.
2. **Don't run test suites, `./bootstrap.sh smoke`, or contract/consistency scripts without the owner's permission.** You may run `doctor`, `up`, `status` and `logs`. `tsc --noEmit` and Python `ast.parse` checks are fine.
3. **One service at a time** (section 6). Each track: plan → build in its own folder → gateway rules → report → **stop and wait for the owner's OK**.
4. **Money, stock and availability rules don't change.** Same formulas (`pricing.py`, `availability.py`), same idempotency keys, same ledger hash chain, same movement types. Code moves; behaviour stays.
5. Table names stay the same. Tables only move between schemas.
6. The app must work after every track. Everything not yet split keeps running in `services/core`.

---

## 1. Check this first (found while reviewing the current code)

- **`services/core` is still a thin wrapper.** `services/core/app/main.py` imports 21 routers from `backend.*`, so Store Core's code was never physically moved (Identity, Market and Copilot were). Track C0 fixes this first. Splitting code that still lives in `backend/` would scatter it further.
- **CORS:** three services add `CORSMiddleware(allow_origins=["*"], allow_credentials=True)`. CORS belongs at the gateway only. Remove it from the services in C0 (wildcard + credentials is also rejected by browsers and hides real misconfigurations).

---

## 2. Target services

| Service | Port | Schema | Owns |
|---|---|---|---|
| **Catalog** | 8005 | `catalog` | master `products`, `categories`, SKU tables (`sku_categories`, `product_families`, `sku_counters`, `tenant_skus`, `sku_aliases`), `store_products` (prices, MRP, cost, listing flags, pack options, quick weights, online buffer/cap), `price_history`, `price_changes`, `import_jobs`, `import_rows` |
| **Inventory** | 8006 | `inventory` | `stock_levels`, `stock_movements`, `store_chain_heads`, `reservations`, `batches`, `count_sessions`, `count_lines`, `reconciliation_runs`. **The only writer of stock** (`record_movement`) and the only place availability is computed. |
| **POS** | 8007 | `pos` | `pos_sales`, `pos_sale_items`, `pos_returns`, `pos_return_items`, `approval_requests` (discount, cancel bill, return and price-override approvals are counter approvals) |
| **Orders** | 8008 | `orders` | `orders`, `order_items`, `order_events`, `order_issues`, `processed_webhooks` (payments route stays here, still out of scope) |
| **Procurement** | 8009 | `procurement` | `suppliers`, `supplier_products`, `purchase_orders`, `po_items`, `goods_receipts`, `grn_items`, `supplier_payments`, `supplier_returns` |
| **Store Ops** (what's left of Core; rename `core` → `storeops`) | 8002 | `storeops` | `day_closings`, `expenses`, `store_activity`, `ops_policies`, `ops_actions`, `push_subscriptions`. Pages: Today, Money (except supplier dues writes), Staff activity, Approvals bell (aggregates), exports, ops agent. |

**Why each split is safe:**
- **Inventory** becomes the single writer of stock. Everyone else *asks* it: synchronously only for online reservations, by event for everything else.
- **POS** can be eventual for stock: a counter bill is final the moment it's made, stock may already go negative today (`allow_negative`), and offline bills already arrive late.
- **Procurement → stock** (goods received) and **Catalog → opening stock** (import, add item) are naturally eventual.
- **Orders** is the only flow that needs a synchronous step (reserve before accepting), handled by the reservation protocol in 4.2.

---

## 3. Data access rules (same as spec 16, extended)

1. A service writes only its own schema. All logins: NOSUPERUSER, NOBYPASSRLS, own no tables, RLS policies `TO` the login.
2. **Reads of other services' data go through published read-only views** in the owner's schema (`catalog.v_store_prices`, `inventory.v_stock_levels`, …). Each one is listed in `docs/architecture/contracts.md` with owner, consumers and columns.
3. **Writes to another service's data happen only via its internal API or its events.** Never through a view or SQL.
4. Store Ops (Today/Money/exports/ops agent) and Copilot read across services through published views only. Copilot's `copilot.*` views are rebuilt on the new schemas (section 7).

### 3.1 Published views (v1)

| View | Owner | Readers | Purpose |
|---|---|---|---|
| `catalog.v_store_prices` | Catalog | POS, Orders | price, online price, MRP, `price_unit_qty`, tax rate, cost + `cost_unit_qty`, unit, name, brand, ean, sku, listed, active, pack options, quick weights |
| `catalog.v_price_history` | Catalog | POS | offline-price check at `sold_at` |
| `catalog.v_items` | Catalog | Inventory (labels), Store Ops, Copilot | item name, brand, unit, category, sku |
| `inventory.v_stock_levels` | Inventory | POS (stock shown at counter), Catalog (stock page), Store Ops, Copilot | on_hand, reserved, available, availability state |
| `inventory.v_movements` | Inventory | Store Ops (Today/Money), Copilot | movement rows, plain types, `occurred_at` |
| `pos.v_sales`, `pos.v_sale_lines`, `pos.v_returns` | POS | Store Ops, Copilot, Inventory (ledger labels) | bills, lines (incl. cost snapshot), returns |
| `orders.v_orders`, `orders.v_order_lines` | Orders | Store Ops, Copilot, Inventory (ledger labels) | — |
| `procurement.v_receipts`, `procurement.v_supplier_dues` | Procurement | Store Ops, Copilot, Inventory (ledger labels) | — |
| `identity.v_staff_names`, `identity.v_store_profile` | Identity | all | (exist) |

A view is allowed to be stale by **0 seconds** (it reads the owner's live table). It's still read-only and still RLS-scoped. If a database is ever split physically, views get replaced by event-fed read models; the list above is the migration checklist.

---

## 4. Cross-service flows (the important part)

### 4.1 Inventory internal API (sync, internal network only)

Every call carries the caller's `X-CP-Ctx` plus `X-CP-Service-Token`. All writes are **idempotent by key**.

| Endpoint | Body | Behaviour |
|---|---|---|
| `POST /internal/reservations` | `{order_id, items:[{product_id, qty}], hold_until}` | All-or-nothing reserve (current `reserve_items`, including the loose pack checks and buffers). Idempotent by `order_id`: a retry returns the same result. Returns `{reserved:true}` or `409 {unavailable:[product_id…]}`. |
| `POST /internal/reservations/{order_id}/hold` | `{hold_until: null\|ts}` | Extend or make open-ended (paid/confirmed orders) |
| `POST /internal/reservations/{order_id}/release` | `{reason}` | Release active holds (idempotent) |
| `GET /internal/availability?product_ids=` | – | `{product_id: {available_qty, state}}` (for POS/Orders screens if needed) |

Everything else (sale, return, receipt, opening, fixes) arrives **as events** (4.3).

Inventory needs the listing rules to compute availability and enforce buffers on reserve (listed, active, unit, online_buffer, max_online_qty, pack_options, category defaults, store settings). It keeps a local mirror, **`inventory.sellable_rules`**, filled from `catalog.store_product.updated` and `identity.store.updated` events, and it **never** reads `catalog.*` tables at reserve time. That keeps reservation fast and independent.

### 4.2 Online order: the reservation protocol

```
Orders: validate → order_id = new id
Orders → Inventory: POST /internal/reservations {order_id, items(base qty), hold_until = now + payment/reserve TTL}
   409 → return "some items just went out of stock" (no order row written)
   200 → Orders inserts order + items + order_events (status PENDING_PAYMENT or RESERVED) in ONE txn, commit
         if that insert fails → Orders calls /release (best effort); the hold also expires by itself at hold_until
On CONFIRMED (paid / accepted)      → Orders: POST /hold {hold_until: null} (open-ended), plus emits order.status_changed
On OUT_FOR_DELIVERY or COMPLETED    → event order.status_changed → Inventory converts holds to SALE_ONLINE movements
                                       (idempotent key per order line, exactly as today)
On CANCELLED / EXPIRED              → event → Inventory releases holds; if already converted (cancel from OUT_FOR_DELIVERY)
                                       → RETURN movements (same rule as today's state machine)
Inventory sweeper (every 30 s)      → releases holds past hold_until, emits reservation.expired {order_id}
Orders consumer of reservation.expired → if order still PENDING_PAYMENT/RESERVED → transition to EXPIRED
```

- **Inventory never decides order status; Orders never touches stock.** Today's `reservation_expiry.py` logic is split along exactly this line.
- The reserve call has a **2 s timeout**. On timeout, Orders returns a friendly "please try again" and calls `/release` in the background (the idempotent `order_id` makes a later retry safe).
- **Pickup-code check, collected mode and the state machine** stay entirely in Orders.

### 4.3 Events into Inventory (eventual; all idempotent)

| Event (producer) | Inventory does | Idempotency key (unchanged from today) |
|---|---|---|
| `pos.sale_recorded` (POS): `{sale_id, store_id, sold_at, offline, lines:[{line_no, product_id, qty, cost_paise, cost_unit_qty}]}` | `SALE_POS` movements, `allow_negative`, `occurred_at = sold_at` | `pos:{client_txn_id}:{line_no}:{product_id}` |
| `pos.return_recorded` (POS): `{return_id, restock, lines}` | `RETURN` (+ `DAMAGE` if not restocked) | `ret:{txn}:{i}:{product_id}` |
| `orders.order_status_changed` (Orders) | convert / release / RETURN as in 4.2 | per order line |
| `procurement.goods_received` (Procurement): `{grn_id, lines:[{product_id, qty, unit_cost_paise, cost_unit_qty, batch_number, expiry_date}]}` | `RECEIPT` + batch upsert | `grn:{grn_id}:{product_id}` |
| `procurement.supplier_return_recorded` | `RETURN_TO_SUPPLIER` | `supret:{id}:{product_id}` |
| `catalog.item_added` / `catalog.import_committed` with opening stock | `OPENING` (first time) or `ADJUSTMENT_COUNT` (re-import) | `import:{job_id}:{product_id}` / `add:{store}:{product}:{request_id}` |
| `catalog.store_product.updated` | refresh `sellable_rules`; recompute availability | — |

**Produced by Inventory:**
- `inventory.availability_changed {store_id, product_id, on_hand, reserved, available_qty, state}` → Market indexer (merged with catalog fields; 4.4) and Catalog's stock page cache (if any).
- `reservation.expired`.
- `stock.negative` → Store Ops "needs you" list.

**Stock fixes, counts and repack** stay inside Inventory (they're its own endpoints), so they don't need events.

**Lag target:** a counter sale reduces `on_hand` within **2 s p95**. The POS screen shows stock from `inventory.v_stock_levels`; a 1–2 s delay on the number is acceptable at a counter.

### 4.4 Marketplace listing (replaces the single `listing.snapshot`)

The market-indexer merges two event streams into `market.listing_search`:
- `catalog.listing_updated`: name, brand, image, category, price/online price, MRP, unit, `price_unit_qty`, pack options, listed, active, store info;
- `inventory.availability_changed`: availability state and available qty.

Rows upsert by `(store_id, product_id)`, and each half updates only its own columns. Visibility is computed in the indexer with the same rule as `availability.compute_availability`, using the merged fields. Import the function from `cartpilot_common` (move `availability.py` there; it's a pure function). `rebuild_read_models.py` asks both Catalog and Inventory to re-emit.

### 4.5 Catalog ↔ others
- **POS and Orders read prices from `catalog.v_store_prices` inside their own transaction** for the quote/sale/order. This is the same consistency as today (read at the moment of the sale). The cost snapshot comes from the same view.
- **Goods received updates cost:** Catalog consumes `procurement.goods_received` and sets `store_products.cost_paise/cost_unit_qty` (today this happens inside the GRN transaction). This becomes eventual, which is fine for a cost field.
- **Bulk price change and markdowns:** Catalog endpoints. The ops agent calls Catalog's internal API `POST /internal/price-changes` (idempotent by action id) instead of writing `store_products`.

### 4.6 Approvals and activity log
- **Counter approvals move with POS** (`approval_requests`): POS validates and consumes `approval_id` in the same transaction as the sale, exactly as today.
- **The Approvals bell** (Store Ops) aggregates: POS `GET /internal/approvals/pending`, Store Ops' own `ops_actions`, and flagged bills via `pos.v_sales`. Decisions are forwarded to the owning service's internal API.
- **Activity log:** every service emits `activity.logged {actor, action, entity, summary, amount}`. Store Ops consumes it into `store_activity`. Replace direct `log_activity` inserts with `cartpilot_common.activity.emit()` (outbox), keeping the same summaries.

### 4.7 Ops agent (Store Ops)
- Reads stock, sales and receipts through the published views.
- Acts only through internal APIs:
  - draft PO → `procurement /internal/purchase-orders`;
  - markdown / revert → `catalog /internal/price-changes`;
  - count task → `inventory /internal/count-tasks`.
- Every call is idempotent by `ops_action.id`.

### 4.8 Consistency checker (write it; the owner runs it)

`ops/scripts/check_cross_service_consistency.py --store … --since 7d` reports:
- POS lines without a matching `SALE_POS` movement (and the reverse);
- returns without `RETURN`;
- goods-receipt lines without `RECEIPT`;
- completed or dispatched orders without `SALE_ONLINE`;
- active holds for orders that are finished;
- orders in PENDING/RESERVED past their deadline with no hold.

Each finding can be fixed with `--repair`, which **re-emits** the source event (never writes another service's table). Add its last result to `bootstrap.sh status`.

---

## 5. Gateway routes (added above the Store Ops catch-all)

All under `/api/stores/{id}/`. Exact regexes go in `gateway/dynamic/routes.yml`; update `gateway/check_routes.py`.

| Prefix | Service |
|---|---|
| `products`, `products/*`, `import/*`, `catalog/*`, `stock/bulk-price`, `skus/*`, `settings/sku*` | Catalog |
| `inventory/*`, `stock/overview`, `stock/fix`, `stock/movements/*`, `stock/batches/*`, `stock/ledger`, `counts/*` | Inventory |
| `pos/*` (incl. approvals requests from the counter: `approvals/requests*`) | POS |
| `orders/*`, `orders/inbox-summary`, `issues*` + `/api/orders*` (customer) + payments webhook | Orders |
| `procurement/*`, `buying/*`, `money/supplier-dues`, `money/supplier-payments*` | Procurement |
| everything else (`today`, `money/*`, `approvals` (bell list/decide), `staff/*`, `export/*`, `ops/*`, `push/*`) | Store Ops |

Frontend URLs don't change. The gateway hides the split.

---

## 6. Tracks (one at a time; stop after each)

Each track follows the spec 16 cycle:
1. `docs/specs/progress/svc-<name>-PLAN.md`
2. Build in `services/<name>/` (add to `entrypoint.py`, single image)
3. Gateway rules + compose + `bootstrap.sh`
4. Unmount from Store Ops (keep the old files until approval)
5. Checks (boot, `status`, tsc, parse; manual checklist for the owner)
6. `svc-<name>-REPORT.md` → **stop for the owner's OK**

**Rollback per track:** remove that service's gateway rules, re-mount the routers in Store Ops, and switch the in-process client back (C0 makes this a config flag).

### Track C0: Make Core real, add seams (no new service yet)
1. **Move Store Core's code out of `backend/`** into `services/core/app/{catalog,inventory,pos,orders,procurement,storeapp,ops}`, with imports via `cartpilot_common`. No behaviour change. Remove the CORS middleware from all services (the gateway owns CORS).
2. **Branch by abstraction:** create in-process clients that wrap today's direct calls:
   - `inventory_client.reserve / hold / release / record_movements`;
   - `catalog_client.prices(...)`;
   - `pos_client.approvals_pending`;
   - `activity.emit`.
   Replace every direct call. Today that's `record_movement` / `reserve_items` / `convert_reservations` / `release_reservations` / `extend_reservations` in:
   - `catalog/import_service.py`, `catalog/routes.py`;
   - `inventory/routes.py`, `inventory/service.py`;
   - `ops_agent/service.py`;
   - `orders/service.py`, `orders/state_machine.py`;
   - `pos/routes.py`;
   - `procurement/service.py`;
   - `storeapp/buying.py`, `storeapp/stock.py`;
   - `workers/reservation_expiry.py`.
   Each client has `mode = "local" | "remote"` (env per client). In C0, all are `local`.
3. Add the event producers (outbox) for every event in 4.3/4.4, **written but not yet consumed** (consumers come with Inventory).
4. Move `availability.py` and `activity` into `cartpilot_common`.

**Done when:** the app behaves identically, no module outside `inventory/` calls stock functions directly, and the events show up in `core.outbox`.

### Track C1: Inventory (`services/inventory`, 8006, schema `inventory`)
- Move the tables, plus `sellable_rules` (backfilled from `store_products` + store settings once).
- Internal API (4.1), sweeper, consumers for all events in 4.3, `availability_changed` producer, stock pages + ledger routes.
- Switch `inventory_client` in Store Ops to `remote`. Order flows use the 4.2 protocol; POS/procurement/catalog movements arrive by events.
- Ledger labels read `pos.v_*`, `orders.v_*`, `procurement.v_*` views. Until those services exist, the views are created in their current schema (`core`) and **moved with their tables later**, so the names stay stable.

**Done when:**
- a counter sale, online order (reserve → dispatch → complete, and cancel/expire), goods receipt, import and stock fix all produce the same movements and balances as before;
- the consistency checker (owner runs) reports zero drift.

### Track C2: Catalog (`services/catalog`, 8005, schema `catalog`)
- Tables, product/SKU/import/pricing routes, `v_store_prices`, `v_price_history`, `v_items`.
- `listing_updated`, `store_product.updated` and `item_added`/`import_committed` producers.
- Goods-received cost consumer. Internal price-change API for the ops agent.
- POS and Orders (still in Store Ops) read prices from the views.

**Done when:** add item, import, price edit, bulk price, pack sizes and the SKU screens work, and marketplace search reflects price changes within 3 s.

### Track C3: Procurement (`services/procurement`, 8009)
- Tables + routes (buying, POs, receipts, suppliers, dues, payments, supplier returns).
- `goods_received` / `supplier_return_recorded` producers. Internal PO API for the ops agent. `v_receipts` and `v_supplier_dues`.

**Done when:** a receipt raises stock (via event) and cost (via event), and dues and payments work.

### Track C4: Orders (`services/orders`, 8008)
- Tables + store and customer order routes, issues, live board, inbox summary, the 4.2 protocol owned here, `reservation.expired` consumer.
- The web push notifier keeps consuming `order.*` events.

**Done when:**
- place, pay-at-store, accept, pack, ready, hand over (code), deliver, cancel and expire all work;
- stock matches;
- the new-order alert still fires within ~10 s.

### Track C5: POS (`services/pos`, 8007)
- Tables + all `/pos/*` routes, quote/sale/returns, counter approvals, `sale_recorded`/`return_recorded` producers.
- Offline sync unchanged (same `client_txn_id` idempotency).

**Done when:**
- online and offline bills, price-changed 409, staff discount approval, return/cancel and hold bill all work;
- stock is reduced within 2 s.

### Track C6: Store Ops (rename `services/core` → `services/storeops`, schema `core` → `storeops`)
- Only Today, Money (non-supplier), Staff activity, the Approvals bell aggregator, exports, ops agent and push subscriptions remain.
- All cross-service reads go via views; all cross-service writes via internal APIs/events.
- Remove all now-unused code. Update Copilot's views to the new schemas.

**Done when:** Store Ops' DB login has **no write grants** outside `storeops`, and every page works.

---

## 7. Copilot after the split
- Rebuild the `copilot.*` views on the new schemas (same view names and columns as spec 14, so prompts and metadata don't change). Grant the copilot view-owner role SELECT on the needed `catalog/inventory/pos/orders/procurement/storeops` tables.
- The startup self-test (spec 14 §6.3) must still pass.

---

## 8. Operations additions
- `bootstrap.sh status` adds the five services, consumer lag per consumer group (inventory consumers matter most), the hold sweeper heartbeat and the last consistency-check result.
- **Alerts in logs (ERROR):**
  - inventory consumer lag > 30 s;
  - DLQ > 0 for `pos.*`, `orders.*`, `procurement.*` events;
  - reserve call error rate > 2%.
- **Runbook additions:**
  - replay DLQ for one store;
  - re-emit a POS bill's `sale_recorded`;
  - release stuck holds for one order;
  - roll back one track.

---

## 9. Acceptance checklist
- [ ] Six app services from one image: catalog, inventory, pos, orders, procurement, storeops (+ identity, market, copilot, workers). Gateway routes as in section 5; the frontend is unchanged.
- [ ] Only Inventory writes stock tables. Only Catalog writes prices. No service writes another's schema (enforced by grants).
- [ ] Online orders: no overselling (reserve is synchronous, all-or-nothing, idempotent by order id). Holds expire or extend as today. Order status is owned by Orders only.
- [ ] Counter, receipt, return, import and fix movements arrive by idempotent events with the same keys as before. Stock lag ≤ 2 s p95.
- [ ] The consistency checker exists, reports drift, and repairs by re-emitting events (owner runs it).
- [ ] Marketplace listings merge catalog + inventory events. Price/stock changes show in search ≤ 3 s.
- [ ] Copilot answers are unchanged (same views).
- [ ] CORS only at the gateway. All services still use the single image.
- [ ] No commits/pushes. No tests or scripts run without the owner's OK.
