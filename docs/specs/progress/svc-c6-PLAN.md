# Track C6: Store Ops Microservice Implementation Plan

**Service:** Store Ops Microservice (`storeops`)  
**Port:** `8002`  
**Database Role:** `svc_storeops`  
**Database Schema:** `storeops`  
**Spec Reference:** Spec 17 (§2.1, §3.1, §4.4, §4.5, §4.6, §4.7, §4.8, §5, §6, §7, Track C6)  

---

## 1. Objective & Scope

Track C6 completes the Store Core decomposition (Spec 17) by renaming and formalizing `services/core` into the sovereign `storeops` microservice on port `8002` under dedicated credentials `svc_storeops` and schema `storeops`.

Store Ops is the store back-office nerve center:
- **Today Dashboard:** Unified real-time view of daily store metrics (sales, order queue, low stock items, supplier receipts) assembled strictly through published contract views.
- **Money Operations:** Cash drawer opening/closing, non-supplier store expenses, petty cash, and daily accounting reconciliations. (Supplier dues and payments are owned by Procurement).
- **Staff Activity & Audit:** Immutable chronological audit log of all store actions across all modules.
- **Approvals Bell Aggregator:** Aggregates pending counter approval requests from POS, automated operational suggestions from the Ops Agent, and flagged bills needing review.
- **Ops Agent:** AI/heuristic assistant that analyzes store metrics via views and acts purely via internal APIs (draft POs in Procurement, markdown changes in Catalog, stock count tasks in Inventory).
- **Push Subscriptions & Exports:** Web push token management and store CSV reports.
- **Cross-Service Consistency Checker:** Operational script verifying inventory, sales, receipts, and order event consistency across all microservices, with automated repair via event re-emission.

**Primary Success Criterion:** Store Ops' database login (`svc_storeops`) has **NO write grants** outside schema `storeops`, and all merchant console pages function seamlessly.

---

## 2. Database Schema & Role Design

### 2.1 Schema `storeops` and Role `svc_storeops`
- Dedicated role `svc_storeops` (`NOSUPERUSER`, `NOBYPASSRLS`) with password `svc_storeops_secret_pass`.
- Search path: `storeops, catalog, inventory, pos, orders, procurement, identity, platform, sec, public`.
- Relocate remaining 6 base tables from `core` to `storeops`:
  1. `day_closings`
  2. `expenses`
  3. `ops_actions`
  4. `ops_policies`
  5. `push_subscriptions`
  6. `store_activity`
  7. `outbox` → `storeops.outbox` with index `idx_storeops_outbox_unprocessed`
- Backward-compatibility views in `core`:
  - `core.day_closings` AS `SELECT * FROM storeops.day_closings`
  - `core.expenses` AS `SELECT * FROM storeops.expenses`
  - `core.ops_actions` AS `SELECT * FROM storeops.ops_actions`
  - `core.ops_policies` AS `SELECT * FROM storeops.ops_policies`
  - `core.push_subscriptions` AS `SELECT * FROM storeops.push_subscriptions`
  - `core.store_activity` AS `SELECT * FROM storeops.store_activity`

### 2.2 Permissions Matrix
- **Write (`ALL`):** On all tables and sequences in `storeops`.
- **Read (`SELECT`):** Only on published views:
  - `identity.v_store_profile`, `identity.v_public_stores`, `identity.v_staff_names`
  - `catalog.v_items`, `catalog.v_store_prices`
  - `inventory.v_stock_levels`, `inventory.v_movements`
  - `pos.v_sales`, `pos.v_sale_lines`, `pos.v_returns`
  - `orders.v_orders`, `orders.v_order_lines`
  - `procurement.v_receipts`, `procurement.v_supplier_dues`
- **Zero Write Grants Outside `storeops`:** `svc_storeops` has zero `INSERT`, `UPDATE`, or `DELETE` grants on `catalog`, `inventory`, `pos`, `orders`, `procurement`, or `identity`.

---

## 3. Microservice Structure (`services/storeops/`)

```
services/storeops/
├── pyproject.toml
├── README.md
└── app/
    ├── __init__.py
    ├── config.py             # Settings, role svc_storeops, port 8002, OUTBOX_SCHEMA="storeops"
    ├── main.py               # FastAPI app, healthz/readyz probes, logging middleware
    ├── routes_today.py       # Today dashboard (aggregating views)
    ├── routes_money.py       # Cash drawer, day closings, non-supplier expenses, financial reports
    ├── routes_staff.py       # Staff activity logs & audit
    ├── routes_approvals.py   # Approvals bell aggregator (POS + Ops + Flagged bills)
    ├── routes_export.py      # CSV export endpoints
    ├── routes_push.py        # Web push subscriptions
    └── ops/
        ├── __init__.py
        ├── models.py
        ├── routes.py         # Ops policies, suggestions, dismiss, execute
        └── service.py        # Detector runner calling internal APIs for execution
```

`services/core/` will retain backward-compatible forwarding shims importing from `services.storeops` to ensure no existing references break.

---

## 4. Cross-Service Consistency Checker (`ops/scripts/check_cross_service_consistency.py`)

Per Spec 17 §4.8, a standalone cross-service consistency script will be implemented to inspect and repair data drift across microservice event streams:
1. `pos_sale_items` vs `SALE_POS` stock movements.
2. `pos_returns` vs `RETURN` stock movements.
3. `grn_items` vs `RECEIPT` stock movements.
4. `orders` (COMPLETED/OUT_FOR_DELIVERY) vs `SALE_ONLINE` stock movements.
5. Active stock holds for completed/cancelled orders.
6. Orders in PENDING/RESERVED past reservation expiry.
7. Support `--repair` flag that re-emits missing outbox events (never directly writes another service's tables).

---

## 5. Gateway Dynamic Routing & Control Plane

1. **Traefik Gateway (`gateway/dynamic/routes.yml`):**
   - Replace `core-svc` with `storeops-svc` (`http://storeops:8002`, fallback `http://core:8002`).
   - Router `storeops-stores-router` (priority 80) matching `/api/stores/{store_id}/*`.
   - Router `storeops-push-router` (priority 80) matching `/api/push*`.
2. **Control Plane:**
   - Register `storeops` in `entrypoint.py` (port 8002, kind `web`).
   - Add `storeops` container to `docker-compose.yml`.
   - Update `bootstrap.sh` with `storeops` readiness check and `storeops.outbox` lag monitoring.

---

## 6. Verification Checklist (12 Checks)

1. **Check 1: Role Isolation & Zero Foreign Writes:** `svc_storeops` connects, can write `storeops`, CANNOT write `catalog`, `inventory`, `pos`, `orders`, `procurement`.
2. **Check 2: Table Relocation & Base Tables:** 6 base tables + outbox in `storeops`.
3. **Check 3: Published & Backward-Compatible Views:** `core.*` views active and queryable.
4. **Check 4: Today Dashboard:** `GET /api/stores/{store_id}/today` reads cross-service views.
5. **Check 5: Cash Drawer & Day Closings:** `POST /api/stores/{store_id}/money/day-closings`, `GET /today`.
6. **Check 6: Store Expenses:** `POST /api/stores/{store_id}/money/expenses`, `GET /expenses`.
7. **Check 7: Staff Activity Log:** `GET /api/stores/{store_id}/staff/activity`, audit logging.
8. **Check 8: Approvals Bell Aggregator:** `GET /api/stores/{store_id}/approvals` aggregates POS + Ops.
9. **Check 9: Ops Agent & Internal APIs:** Suggestion execution calls Procurement/Catalog internal APIs.
10. **Check 10: Web Push Subscriptions:** Subscribe/unsubscribe lifecycle in `storeops.push_subscriptions`.
11. **Check 11: Export Reports:** CSV export of sales and inventory without table mutations.
12. **Check 12: Health Probes & Consistency Checker:** `/healthz`, `/readyz`, and consistency checker script with 0 drift.
