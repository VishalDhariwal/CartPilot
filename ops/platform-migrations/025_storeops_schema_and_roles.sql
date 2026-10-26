-- =============================================================================
-- Migration 025: Store Ops Schema, Role, Table Relocation & Copilot Views
-- Spec 17 (§2.1, §3.1, §4.4, §4.5, §6, §7 Track C6)
--
-- 1. Create schema storeops and role svc_storeops (NOSUPERUSER, NOBYPASSRLS).
-- 2. Relocate 7 remaining base tables from core to storeops:
--    day_closings, expenses, ops_actions, ops_policies,
--    push_subscriptions, store_activity, outbox.
-- 3. Publish backward-compatible views in core.
-- 4. Rebuild all 16 copilot views explicitly against the new schemas.
-- 5. Configure grants and RLS service isolation policies.
-- =============================================================================

-- Step 1: Create storeops Schema
CREATE SCHEMA IF NOT EXISTS storeops;

-- Step 2: Create svc_storeops Role
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'svc_storeops') THEN
        CREATE ROLE svc_storeops WITH LOGIN PASSWORD 'svc_storeops_secret_pass' NOSUPERUSER NOBYPASSRLS;
    END IF;
END $$;

ALTER ROLE svc_storeops SET search_path = storeops, catalog, inventory, pos, orders, procurement, identity, platform, sec, public;

-- Step 3: Relocate Base Tables from core to storeops
ALTER TABLE IF EXISTS core.day_closings SET SCHEMA storeops;
ALTER TABLE IF EXISTS core.expenses SET SCHEMA storeops;
ALTER TABLE IF EXISTS core.ops_actions SET SCHEMA storeops;
ALTER TABLE IF EXISTS core.ops_policies SET SCHEMA storeops;
ALTER TABLE IF EXISTS core.push_subscriptions SET SCHEMA storeops;
ALTER TABLE IF EXISTS core.store_activity SET SCHEMA storeops;
ALTER TABLE IF EXISTS core.outbox SET SCHEMA storeops;

-- Rename outbox index if needed
ALTER INDEX IF EXISTS core.idx_core_outbox_unprocessed RENAME TO idx_storeops_outbox_unprocessed;
CREATE INDEX IF NOT EXISTS idx_storeops_outbox_unprocessed 
    ON storeops.outbox (id) 
    WHERE processed_at IS NULL;

-- Step 4: Backward-Compatible Contract Views in core
CREATE OR REPLACE VIEW core.day_closings AS SELECT * FROM storeops.day_closings;
CREATE OR REPLACE VIEW core.expenses AS SELECT * FROM storeops.expenses;
CREATE OR REPLACE VIEW core.ops_actions AS SELECT * FROM storeops.ops_actions;
CREATE OR REPLACE VIEW core.ops_policies AS SELECT * FROM storeops.ops_policies;
CREATE OR REPLACE VIEW core.push_subscriptions AS SELECT * FROM storeops.push_subscriptions;
CREATE OR REPLACE VIEW core.store_activity AS SELECT * FROM storeops.store_activity;
CREATE OR REPLACE VIEW core.outbox AS SELECT * FROM storeops.outbox;

-- Allow legacy writes to core.outbox to route seamlessly into storeops.outbox
CREATE OR REPLACE RULE core_outbox_insert AS ON INSERT TO core.outbox DO INSTEAD
    INSERT INTO storeops.outbox (
        aggregate_type, aggregate_id, event_type, payload,
        created_at, processed_at, attempts, last_error
    )
    VALUES (
        NEW.aggregate_type, NEW.aggregate_id, NEW.event_type, NEW.payload,
        COALESCE(NEW.created_at, now()), NEW.processed_at, COALESCE(NEW.attempts, 0), NEW.last_error
    )
    RETURNING *;

-- Step 5: Grants on storeops Schema
GRANT USAGE ON SCHEMA storeops TO 
    svc_storeops, 
    svc_monolith, 
    svc_core, 
    cartpilot_app, 
    cp_system,
    cartpilot_copilot,
    cartpilot_copilot_owner;

GRANT ALL ON ALL TABLES IN SCHEMA storeops TO svc_storeops, cp_system, cartpilot_app;
GRANT ALL ON ALL SEQUENCES IN SCHEMA storeops TO svc_storeops, cp_system, cartpilot_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA storeops GRANT ALL ON TABLES TO svc_storeops, cp_system;
ALTER DEFAULT PRIVILEGES IN SCHEMA storeops GRANT ALL ON SEQUENCES TO svc_storeops, cp_system;

GRANT SELECT ON ALL TABLES IN SCHEMA storeops TO 
    cartpilot_copilot, 
    cartpilot_copilot_owner;

-- Cross-schema view reads for Store Ops (strictly read-only)
GRANT SELECT ON identity.v_store_profile, identity.v_public_stores, identity.v_staff_names TO svc_storeops;

-- Ensure timezone is published on identity.v_store_profile
CREATE OR REPLACE VIEW identity.v_store_profile AS
SELECT
    id, tenant_id, slug, name, phone, address_line, city, state, pincode,
    lat, lng, status, settings, created_at, updated_at, timezone
FROM identity.stores;
GRANT USAGE ON SCHEMA identity, catalog, inventory, pos, orders, market, procurement TO svc_storeops;
GRANT SELECT ON identity.v_store_profile TO svc_storeops, svc_core, svc_monolith, cartpilot_app;
GRANT SELECT ON catalog.v_items, catalog.v_store_prices, catalog.v_price_history TO svc_storeops;
GRANT SELECT ON inventory.v_stock_levels, inventory.v_movements TO svc_storeops;
GRANT SELECT ON pos.v_sales, pos.v_sale_lines, pos.v_returns TO svc_storeops;
GRANT SELECT ON orders.v_orders, orders.v_order_lines, orders.order_issues TO svc_storeops;
GRANT SELECT ON market.order_ratings TO svc_storeops;
GRANT SELECT ON procurement.v_receipts, procurement.v_supplier_dues TO svc_storeops;

CREATE OR REPLACE VIEW catalog.v_categories AS
SELECT id, name, default_online_buffer, few_left_threshold, restricted
FROM catalog.categories;
GRANT SELECT ON catalog.v_categories TO svc_storeops, svc_core, svc_monolith, cartpilot_app;

CREATE OR REPLACE VIEW inventory.v_batches AS
SELECT id, store_id, tenant_id, product_id, batch_number, expiry_date, current_qty, cost_paise, cost_unit_qty, created_at, updated_at
FROM inventory.batches;
GRANT SELECT ON inventory.v_batches TO svc_storeops, svc_core, svc_monolith, cartpilot_app;

CREATE OR REPLACE VIEW pos.v_return_items AS 
SELECT id, tenant_id, store_id, pos_return_id, pos_sale_item_id, product_id, qty, refund_paise
FROM pos.pos_return_items;
GRANT SELECT ON pos.v_return_items TO svc_storeops, svc_core, svc_monolith, cartpilot_app;

CREATE OR REPLACE VIEW procurement.v_supplier_payments AS 
SELECT id, store_id, tenant_id, supplier_id, amount_paise, paid_from, paid_on, reference, note, created_by, created_at, deleted_at 
FROM procurement.supplier_payments;
GRANT SELECT ON procurement.v_supplier_payments TO svc_storeops, svc_core, svc_monolith, cartpilot_app;

-- sec functions
GRANT USAGE ON SCHEMA sec TO svc_storeops;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sec TO svc_storeops;
GRANT SELECT ON identity.customers TO svc_storeops;

-- Step 6: Configure RLS on storeops Tables
DO $$
DECLARE
    t TEXT;
    storeops_tbls TEXT[] := ARRAY[
        'day_closings',
        'expenses',
        'ops_actions',
        'ops_policies',
        'push_subscriptions',
        'store_activity',
        'outbox'
    ];
BEGIN
    FOREACH t IN ARRAY storeops_tbls LOOP
        EXECUTE format('ALTER TABLE storeops.%I ENABLE ROW LEVEL SECURITY;', t);
        EXECUTE format('ALTER TABLE storeops.%I FORCE ROW LEVEL SECURITY;', t);
        EXECUTE format('DROP POLICY IF EXISTS %I_service_isolation ON storeops.%I;', t, t);
        EXECUTE format(
            'CREATE POLICY %I_service_isolation ON storeops.%I FOR ALL TO svc_storeops, svc_monolith, svc_core, cartpilot_app, cp_system USING (true) WITH CHECK (true);',
            t, t
        );
    END LOOP;
END $$;

-- Step 7: Rebuild all 16 copilot views explicitly against relocated schemas (Spec 17 §7)
GRANT USAGE ON SCHEMA catalog, inventory, pos, orders, procurement, storeops, market, identity TO cartpilot_copilot_owner;
GRANT SELECT ON ALL TABLES IN SCHEMA catalog, inventory, pos, orders, procurement, storeops, market, identity TO cartpilot_copilot_owner;

-- 1. copilot.items
DROP VIEW IF EXISTS copilot.items CASCADE;
CREATE VIEW copilot.items
WITH (security_barrier = true) AS
SELECT 
    sp.store_id,
    sp.store_sku AS item_sku,
    p.name AS item_name,
    p.brand,
    c.name AS category,
    CASE WHEN p.unit IN ('g', 'ml') THEN 'loose' ELSE 'pack' END AS sold_as,
    CASE WHEN p.unit = 'g' THEN 'kg' WHEN p.unit = 'ml' THEN 'L' ELSE 'pcs' END AS unit_label,
    CASE 
        WHEN p.unit IN ('g', 'ml') THEN ROUND(COALESCE(sl.on_hand, 0)::numeric / 1000.0, 3)
        ELSE COALESCE(sl.on_hand, 0)::numeric 
    END AS in_stock_qty,
    ROUND(sp.price_paise::numeric / 100.0, 2) AS counter_price_rupees,
    CASE WHEN sp.online_price_paise IS NOT NULL THEN ROUND(sp.online_price_paise::numeric / 100.0, 2) ELSE NULL END AS online_price_rupees,
    CASE WHEN sp.mrp_paise IS NOT NULL THEN ROUND(sp.mrp_paise::numeric / 100.0, 2) ELSE NULL END AS mrp_rupees,
    CASE WHEN sp.cost_paise IS NOT NULL THEN ROUND(sp.cost_paise::numeric / 100.0, 2) ELSE NULL END AS cost_price_rupees,
    ROUND((COALESCE(sl.on_hand, 0)::numeric * COALESCE(sp.cost_paise, 0)::numeric / COALESCE(NULLIF(sp.cost_unit_qty, 0), 1)) / 100.0, 2) AS stock_value_at_cost_rupees,
    sp.listed AS listed_online,
    sp.active AS is_active,
    (
        SELECT MAX(COALESCE(ps.sold_at, ps.created_at)) AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata')
        FROM pos.pos_sale_items psi
        JOIN pos.pos_sales ps ON ps.id = psi.pos_sale_id
        WHERE ps.store_id = sp.store_id AND psi.product_id = sp.product_id AND ps.status <> 'voided'
    ) AS last_sold_at,
    (
        SELECT (CURRENT_DATE - (MAX(COALESCE(ps.sold_at, ps.created_at)) AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date)
        FROM pos.pos_sale_items psi
        JOIN pos.pos_sales ps ON ps.id = psi.pos_sale_id
        WHERE ps.store_id = sp.store_id AND psi.product_id = sp.product_id AND ps.status <> 'voided'
    ) AS days_since_last_sale,
    (
        SELECT MIN(b.expiry_date)
        FROM inventory.batches b
        WHERE b.store_id = sp.store_id AND b.product_id = sp.product_id AND b.current_qty > 0 AND b.expiry_date >= CURRENT_DATE
    ) AS nearest_expiry_date
FROM catalog.store_products sp
JOIN catalog.products p ON p.id = sp.product_id
JOIN catalog.categories c ON c.id = p.category_id
JOIN identity.stores s ON s.id = sp.store_id
LEFT JOIN inventory.stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
WHERE sp.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.items OWNER TO cartpilot_copilot_owner;

-- 2. copilot.daily_sales
DROP VIEW IF EXISTS copilot.daily_sales CASCADE;
CREATE VIEW copilot.daily_sales
WITH (security_barrier = true) AS
WITH dates AS (
    SELECT (ps.sold_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS d, ps.store_id
    FROM pos.pos_sales ps
    JOIN identity.stores s ON s.id = ps.store_id
    WHERE ps.store_id = current_setting('app.store_id', true)
    UNION
    SELECT (o.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS d, o.store_id
    FROM orders.orders o
    JOIN identity.stores s ON s.id = o.store_id
    WHERE o.store_id = current_setting('app.store_id', true)
    UNION
    SELECT (pr.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS d, pr.store_id
    FROM pos.pos_returns pr
    JOIN identity.stores s ON s.id = pr.store_id
    WHERE pr.store_id = current_setting('app.store_id', true)
),
counter_agg AS (
    SELECT 
        (ps.sold_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS d,
        COUNT(*) AS bills_count,
        ROUND(COALESCE(SUM(ps.total_paise), 0)::numeric / 100.0, 2) AS counter_sales_rupees
    FROM pos.pos_sales ps
    JOIN identity.stores s ON s.id = ps.store_id
    WHERE ps.store_id = current_setting('app.store_id', true)
      AND ps.status <> 'voided' AND ps.status <> 'cancelled'
    GROUP BY 1
),
online_agg AS (
    SELECT 
        (o.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS d,
        COUNT(*) AS online_orders_completed,
        ROUND(COALESCE(SUM(o.total_paise), 0)::numeric / 100.0, 2) AS online_sales_rupees
    FROM orders.orders o
    JOIN identity.stores s ON s.id = o.store_id
    WHERE o.store_id = current_setting('app.store_id', true)
      AND o.status = 'COMPLETED'
    GROUP BY 1
),
return_agg AS (
    SELECT 
        (pr.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS d,
        ROUND(COALESCE(SUM(pr.refund_paise), 0)::numeric / 100.0, 2) AS counter_returns_rupees
    FROM pos.pos_returns pr
    JOIN identity.stores s ON s.id = pr.store_id
    WHERE pr.store_id = current_setting('app.store_id', true)
    GROUP BY 1
)
SELECT 
    d.store_id,
    d.d AS sale_date,
    COALESCE(ca.counter_sales_rupees, 0.00) AS counter_sales_rupees,
    COALESCE(oa.online_sales_rupees, 0.00) AS online_sales_rupees,
    COALESCE(ra.counter_returns_rupees, 0.00) AS counter_returns_rupees,
    ROUND((COALESCE(ca.counter_sales_rupees, 0.00) + COALESCE(oa.online_sales_rupees, 0.00) - COALESCE(ra.counter_returns_rupees, 0.00)), 2) AS total_sales_rupees,
    COALESCE(ca.bills_count, 0)::int AS bills_count,
    COALESCE(oa.online_orders_completed, 0)::int AS online_orders_completed,
    CASE 
        WHEN COALESCE(ca.bills_count, 0) > 0 
        THEN ROUND(COALESCE(ca.counter_sales_rupees, 0.00) / ca.bills_count, 2)
        ELSE 0.00 
    END AS avg_bill_rupees
FROM dates d
LEFT JOIN counter_agg ca ON ca.d = d.d
LEFT JOIN online_agg oa ON oa.d = d.d
LEFT JOIN return_agg ra ON ra.d = d.d
WHERE d.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.daily_sales OWNER TO cartpilot_copilot_owner;

-- 3. copilot.counter_bills
DROP VIEW IF EXISTS copilot.counter_bills CASCADE;
CREATE VIEW copilot.counter_bills
WITH (security_barrier = true) AS
SELECT 
    ps.store_id,
    UPPER(SUBSTRING(ps.id, 1, 8)) AS bill_code,
    (COALESCE(ps.sold_at, ps.created_at) AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata')) AS sold_at,
    (COALESCE(ps.sold_at, ps.created_at) AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS sale_date,
    EXTRACT(HOUR FROM (COALESCE(ps.sold_at, ps.created_at) AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata')))::int AS hour,
    TO_CHAR((COALESCE(ps.sold_at, ps.created_at) AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata')), 'Dy') AS weekday,
    COALESCE(u.name, 'Staff') AS cashier_name,
    ps.payment_mode,
    ROUND(COALESCE(ps.items_total_paise, ps.total_paise)::numeric / 100.0, 2) AS items_total_rupees,
    ROUND(COALESCE(ps.discount_paise, 0)::numeric / 100.0, 2) AS discount_rupees,
    ROUND(COALESCE(ps.round_off_paise, 0)::numeric / 100.0, 2) AS round_off_rupees,
    ROUND(ps.total_paise::numeric / 100.0, 2) AS bill_total_rupees,
    CASE WHEN ps.status = 'voided' THEN 'cancelled' ELSE ps.status END AS status,
    (ps.price_source = 'offline_snapshot') AS made_offline,
    ps.needs_review AS needs_check
FROM pos.pos_sales ps
JOIN identity.stores s ON s.id = ps.store_id
LEFT JOIN identity.users u ON u.id = ps.cashier_user_id
WHERE ps.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.counter_bills OWNER TO cartpilot_copilot_owner;

-- 4. copilot.counter_bill_lines
DROP VIEW IF EXISTS copilot.counter_bill_lines CASCADE;
CREATE VIEW copilot.counter_bill_lines
WITH (security_barrier = true) AS
SELECT 
    ps.store_id,
    UPPER(SUBSTRING(ps.id, 1, 8)) AS bill_code,
    (COALESCE(ps.sold_at, ps.created_at) AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS sale_date,
    EXTRACT(HOUR FROM (COALESCE(ps.sold_at, ps.created_at) AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata')))::int AS hour,
    COALESCE(u.name, 'Staff') AS cashier_name,
    sp.store_sku AS item_sku,
    p.name AS item_name,
    c.name AS category,
    CASE WHEN p.unit = 'g' THEN 'kg' WHEN p.unit = 'ml' THEN 'L' ELSE 'pcs' END AS unit_label,
    CASE WHEN p.unit IN ('g', 'ml') THEN ROUND(psi.qty::numeric / 1000.0, 3) ELSE psi.qty::numeric END AS qty,
    ROUND(psi.line_total_paise::numeric / 100.0, 2) AS line_total_rupees,
    ROUND(COALESCE(psi.discount_paise, 0)::numeric / 100.0, 2) AS discount_share_rupees,
    ROUND((psi.line_total_paise - COALESCE(psi.discount_paise, 0))::numeric / 100.0, 2) AS net_rupees,
    CASE 
        WHEN psi.cost_paise IS NOT NULL 
        THEN ROUND((ROUND(psi.qty::numeric * psi.cost_paise::numeric / COALESCE(NULLIF(psi.cost_unit_qty, 0), 1)))::numeric / 100.0, 2)
        ELSE NULL 
    END AS cost_rupees,
    CASE 
        WHEN psi.cost_paise IS NOT NULL 
        THEN ROUND(((psi.line_total_paise - COALESCE(psi.discount_paise, 0)) - ROUND(psi.qty::numeric * psi.cost_paise::numeric / COALESCE(NULLIF(psi.cost_unit_qty, 0), 1)))::numeric / 100.0, 2)
        ELSE NULL 
    END AS profit_rupees,
    CASE WHEN p.unit IN ('g', 'ml') THEN ROUND(COALESCE(psi.returned_qty, 0)::numeric / 1000.0, 3) ELSE COALESCE(psi.returned_qty, 0)::numeric END AS returned_qty,
    COALESCE(psi.entered_as, 'qty') AS entered_as
FROM pos.pos_sale_items psi
JOIN pos.pos_sales ps ON ps.id = psi.pos_sale_id
JOIN catalog.products p ON p.id = psi.product_id
JOIN catalog.categories c ON c.id = p.category_id
JOIN identity.stores s ON s.id = ps.store_id
LEFT JOIN catalog.store_products sp ON sp.store_id = ps.store_id AND sp.product_id = psi.product_id
LEFT JOIN identity.users u ON u.id = ps.cashier_user_id
WHERE ps.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.counter_bill_lines OWNER TO cartpilot_copilot_owner;

-- 5. copilot.online_orders
DROP VIEW IF EXISTS copilot.online_orders CASCADE;
CREATE VIEW copilot.online_orders
WITH (security_barrier = true) AS
SELECT 
    o.store_id,
    UPPER(SUBSTRING(o.id, 1, 8)) AS order_code,
    (o.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata')) AS placed_at,
    (o.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS order_date,
    EXTRACT(HOUR FROM (o.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata')))::int AS hour,
    CASE o.status
        WHEN 'CONFIRMED' THEN 'New'
        WHEN 'RESERVED' THEN 'New'
        WHEN 'PACKED' THEN 'Packing'
        WHEN 'READY_FOR_PICKUP' THEN 'Ready'
        WHEN 'OUT_FOR_DELIVERY' THEN 'On the way'
        WHEN 'COMPLETED' THEN 'Done'
        WHEN 'CANCELLED' THEN 'Cancelled'
        WHEN 'EXPIRED' THEN 'Timed out'
        ELSE o.status
    END AS status,
    o.fulfillment AS pickup_or_delivery,
    COALESCE(
        SPLIT_PART(TRIM(cust.name), ' ', 1),
        SPLIT_PART(TRIM(o.delivery_address->>'name'), ' ', 1),
        'Customer'
    ) AS customer_first_name,
    COALESCE((SELECT COUNT(*) FROM orders.order_items oi WHERE oi.order_id = o.id), 0)::int AS items_count,
    ROUND(o.total_paise::numeric / 100.0, 2) AS order_total_rupees,
    CASE WHEN o.payment_status = 'pay_at_store' THEN 'at store' ELSE 'online' END AS paid_where,
    CASE WHEN o.status = 'COMPLETED' THEN (o.updated_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata')) ELSE NULL END AS completed_at,
    CASE WHEN o.status = 'COMPLETED' THEN ROUND(EXTRACT(EPOCH FROM (o.updated_at - o.created_at)) / 60.0)::int ELSE NULL END AS minutes_to_complete
FROM orders.orders o
JOIN identity.stores s ON s.id = o.store_id
LEFT JOIN identity.customers cust ON cust.id = o.customer_id
WHERE o.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.online_orders OWNER TO cartpilot_copilot_owner;

-- 6. copilot.online_order_lines
DROP VIEW IF EXISTS copilot.online_order_lines CASCADE;
CREATE VIEW copilot.online_order_lines
WITH (security_barrier = true) AS
SELECT 
    o.store_id,
    UPPER(SUBSTRING(o.id, 1, 8)) AS order_code,
    (o.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS order_date,
    sp.store_sku AS item_sku,
    oi.name_snapshot AS item_name,
    c.name AS category,
    CASE WHEN p.unit = 'g' THEN 'kg' WHEN p.unit = 'ml' THEN 'L' ELSE 'pcs' END AS unit_label,
    CASE WHEN p.unit IN ('g', 'ml') THEN ROUND(oi.qty::numeric / 1000.0, 3) ELSE oi.qty::numeric END AS qty,
    oi.pack_label,
    ROUND(oi.line_total_paise::numeric / 100.0, 2) AS line_total_rupees,
    CASE 
        WHEN oi.cost_paise IS NOT NULL 
        THEN ROUND((ROUND(oi.qty::numeric * oi.cost_paise::numeric / COALESCE(NULLIF(oi.cost_unit_qty, 0), 1)))::numeric / 100.0, 2)
        ELSE NULL 
    END AS cost_rupees,
    CASE 
        WHEN oi.cost_paise IS NOT NULL 
        THEN ROUND((oi.line_total_paise - ROUND(oi.qty::numeric * oi.cost_paise::numeric / COALESCE(NULLIF(oi.cost_unit_qty, 0), 1)))::numeric / 100.0, 2)
        ELSE NULL 
    END AS profit_rupees
FROM orders.order_items oi
JOIN orders.orders o ON o.id = oi.order_id
JOIN catalog.products p ON p.id = oi.product_id
JOIN catalog.categories c ON c.id = p.category_id
JOIN identity.stores s ON s.id = o.store_id
LEFT JOIN catalog.store_products sp ON sp.store_id = o.store_id AND sp.product_id = oi.product_id
WHERE o.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.online_order_lines OWNER TO cartpilot_copilot_owner;

-- 7. copilot.stock_changes
DROP VIEW IF EXISTS copilot.stock_changes CASCADE;
CREATE VIEW copilot.stock_changes
WITH (security_barrier = true) AS
SELECT 
    sm.store_id,
    (COALESCE(sm.occurred_at, sm.created_at) AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata')) AS changed_at,
    (COALESCE(sm.occurred_at, sm.created_at) AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS change_date,
    sp.store_sku AS item_sku,
    p.name AS item_name,
    CASE WHEN p.unit = 'g' THEN 'kg' WHEN p.unit = 'ml' THEN 'L' ELSE 'pcs' END AS unit_label,
    CASE WHEN p.unit IN ('g', 'ml') THEN ROUND(sm.qty_delta::numeric / 1000.0, 3) ELSE sm.qty_delta::numeric END AS change_qty,
    CASE sm.type
        WHEN 'SALE_POS' THEN 'Sold at counter'
        WHEN 'SALE_ONLINE' THEN 'Online order'
        WHEN 'RECEIPT' THEN 'Received from supplier'
        WHEN 'ADJUSTMENT_COUNT' THEN 'Stock count fix'
        WHEN 'DAMAGE' THEN 'Damaged'
        WHEN 'EXPIRED' THEN 'Expired'
        WHEN 'RETURN' THEN 'Returned by customer'
        WHEN 'OPENING' THEN 'Opening stock'
        WHEN 'REPACK_IN' THEN 'Repacked'
        WHEN 'REPACK_OUT' THEN 'Repacked'
        WHEN 'SALE_UNRECORDED' THEN 'Sold at counter'
        ELSE sm.type
    END AS reason_label,
    COALESCE(u.name, sm.actor_type, 'System') AS by_person,
    sm.reason AS note
FROM inventory.stock_movements sm
JOIN catalog.products p ON p.id = sm.product_id
JOIN identity.stores s ON s.id = sm.store_id
LEFT JOIN catalog.store_products sp ON sp.store_id = sm.store_id AND sp.product_id = sm.product_id
LEFT JOIN identity.users u ON u.id = sm.actor_id
WHERE sm.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.stock_changes OWNER TO cartpilot_copilot_owner;

-- 8. copilot.counter_returns
DROP VIEW IF EXISTS copilot.counter_returns CASCADE;
CREATE VIEW copilot.counter_returns
WITH (security_barrier = true) AS
SELECT 
    pr.store_id,
    (pr.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata')) AS returned_at,
    (pr.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS return_date,
    UPPER(SUBSTRING(pr.pos_sale_id, 1, 8)) AS bill_code,
    CASE WHEN pr.kind = 'void' THEN 'cancelled bill' ELSE 'return' END AS kind,
    ROUND(pr.refund_paise::numeric / 100.0, 2) AS amount_given_back_rupees,
    pr.refund_mode AS given_back_by,
    COALESCE(u.name, 'Staff') AS by_person,
    pr.reason,
    pr.restock AS put_back_on_shelf
FROM pos.pos_returns pr
JOIN identity.stores s ON s.id = pr.store_id
LEFT JOIN identity.users u ON u.id = pr.created_by
WHERE pr.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.counter_returns OWNER TO cartpilot_copilot_owner;

-- 9. copilot.goods_received
DROP VIEW IF EXISTS copilot.goods_received CASCADE;
CREATE VIEW copilot.goods_received
WITH (security_barrier = true) AS
SELECT 
    gr.store_id,
    (gr.received_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata')) AS received_at,
    (gr.received_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS received_date,
    sup.name AS supplier_name,
    sp.store_sku AS item_sku,
    p.name AS item_name,
    CASE WHEN p.unit = 'g' THEN 'kg' WHEN p.unit = 'ml' THEN 'L' ELSE 'pcs' END AS unit_label,
    CASE WHEN p.unit IN ('g', 'ml') THEN ROUND(gi.received_qty::numeric / 1000.0, 3) ELSE gi.received_qty::numeric END AS qty,
    ROUND(gi.unit_cost_paise::numeric / 100.0, 2) AS cost_per_unit_rupees,
    ROUND((ROUND(gi.received_qty::numeric * gi.unit_cost_paise::numeric / COALESCE(NULLIF(gi.cost_unit_qty, 0), 1)))::numeric / 100.0, 2) AS value_rupees,
    gi.batch_number,
    gi.expiry_date
FROM procurement.grn_items gi
JOIN procurement.goods_receipts gr ON gr.id = gi.grn_id
JOIN procurement.purchase_orders po ON po.id = gr.po_id
JOIN procurement.suppliers sup ON sup.id = po.supplier_id
JOIN catalog.products p ON p.id = gi.product_id
JOIN identity.stores s ON s.id = gr.store_id
LEFT JOIN catalog.store_products sp ON sp.store_id = gr.store_id AND sp.product_id = gi.product_id
WHERE gr.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.goods_received OWNER TO cartpilot_copilot_owner;

-- 10. copilot.suppliers
DROP VIEW IF EXISTS copilot.suppliers CASCADE;
CREATE VIEW copilot.suppliers
WITH (security_barrier = true) AS
SELECT 
    current_setting('app.store_id', true) AS store_id,
    s.name AS supplier_name,
    COUNT(DISTINCT gi.product_id)::int AS items_supplied_count,
    ROUND(COALESCE(SUM(ROUND(gi.received_qty::numeric * gi.unit_cost_paise::numeric / COALESCE(NULLIF(gi.cost_unit_qty, 0), 1))), 0)::numeric / 100.0, 2) AS total_received_rupees,
    ROUND(COALESCE((
        SELECT SUM(spay.amount_paise) 
        FROM procurement.supplier_payments spay 
        WHERE spay.store_id = current_setting('app.store_id', true) 
          AND spay.supplier_id = s.id 
          AND spay.deleted_at IS NULL
    ), 0)::numeric / 100.0, 2) AS total_paid_rupees,
    ROUND((
        COALESCE(SUM(ROUND(gi.received_qty::numeric * gi.unit_cost_paise::numeric / COALESCE(NULLIF(gi.cost_unit_qty, 0), 1))), 0) -
        COALESCE((
            SELECT SUM(spay.amount_paise) 
            FROM procurement.supplier_payments spay 
            WHERE spay.store_id = current_setting('app.store_id', true) 
              AND spay.supplier_id = s.id 
              AND spay.deleted_at IS NULL
        ), 0)
    )::numeric / 100.0, 2) AS amount_due_rupees,
    s.payment_terms_days,
    MAX(gr.received_at AT TIME ZONE COALESCE(str.timezone, 'Asia/Kolkata'))::date AS last_delivery_date
FROM procurement.suppliers s
JOIN procurement.purchase_orders po ON po.supplier_id = s.id AND po.store_id = current_setting('app.store_id', true)
JOIN identity.stores str ON str.id = po.store_id
LEFT JOIN procurement.goods_receipts gr ON gr.po_id = po.id AND gr.store_id = po.store_id
LEFT JOIN procurement.grn_items gi ON gi.grn_id = gr.id
WHERE s.active = true
GROUP BY s.id, s.name, s.payment_terms_days, str.timezone;
ALTER VIEW copilot.suppliers OWNER TO cartpilot_copilot_owner;

-- 11. copilot.expenses
DROP VIEW IF EXISTS copilot.expenses CASCADE;
CREATE VIEW copilot.expenses
WITH (security_barrier = true) AS
SELECT 
    e.store_id,
    e.spent_on,
    e.category,
    ROUND(e.amount_paise::numeric / 100.0, 2) AS amount_rupees,
    e.paid_from,
    e.note
FROM storeops.expenses e
WHERE e.store_id = current_setting('app.store_id', true)
  AND e.deleted_at IS NULL;
ALTER VIEW copilot.expenses OWNER TO cartpilot_copilot_owner;

-- 12. copilot.cash_closings
DROP VIEW IF EXISTS copilot.cash_closings CASCADE;
CREATE VIEW copilot.cash_closings
WITH (security_barrier = true) AS
SELECT 
    dc.store_id,
    dc.business_date,
    ROUND(dc.expected_cash_paise::numeric / 100.0, 2) AS expected_cash_rupees,
    ROUND(dc.counted_cash_paise::numeric / 100.0, 2) AS counted_cash_rupees,
    ROUND(dc.difference_paise::numeric / 100.0, 2) AS difference_rupees,
    dc.closed_by,
    dc.note
FROM storeops.day_closings dc
WHERE dc.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.cash_closings OWNER TO cartpilot_copilot_owner;

-- 13. copilot.staff_activity
DROP VIEW IF EXISTS copilot.staff_activity CASCADE;
CREATE VIEW copilot.staff_activity
WITH (security_barrier = true) AS
SELECT 
    sa.store_id,
    (sa.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata')) AS happened_at,
    (sa.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS activity_date,
    sa.actor_name AS person,
    sa.actor_role AS role,
    CASE sa.action
        WHEN 'cancel_bill' THEN 'Cancelled bill'
        WHEN 'void_bill' THEN 'Cancelled bill'
        WHEN 'return' THEN 'Processed return'
        WHEN 'day_closing' THEN 'Day closing'
        WHEN 'stock_adjustment' THEN 'Stock count fix'
        WHEN 'price_override' THEN 'Price override'
        WHEN 'discount_over_limit' THEN 'Discount over limit'
        ELSE sa.action
    END AS what,
    sa.summary,
    CASE WHEN sa.amount_paise IS NOT NULL THEN ROUND(sa.amount_paise::numeric / 100.0, 2) ELSE NULL END AS amount_rupees
FROM storeops.store_activity sa
JOIN identity.stores s ON s.id = sa.store_id
WHERE sa.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.staff_activity OWNER TO cartpilot_copilot_owner;

-- 14. copilot.expiring_batches
DROP VIEW IF EXISTS copilot.expiring_batches CASCADE;
CREATE VIEW copilot.expiring_batches
WITH (security_barrier = true) AS
SELECT 
    b.store_id,
    p.name AS item_name,
    b.batch_number,
    b.expiry_date,
    (b.expiry_date - (now() AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date) AS days_to_expiry,
    CASE WHEN p.unit IN ('g', 'ml') THEN ROUND(b.current_qty::numeric / 1000.0, 3) ELSE b.current_qty::numeric END AS qty,
    CASE WHEN p.unit = 'g' THEN 'kg' WHEN p.unit = 'ml' THEN 'L' ELSE 'pcs' END AS unit_label
FROM inventory.batches b
JOIN catalog.products p ON p.id = b.product_id
JOIN identity.stores s ON s.id = b.store_id
WHERE b.store_id = current_setting('app.store_id', true)
  AND b.current_qty > 0;
ALTER VIEW copilot.expiring_batches OWNER TO cartpilot_copilot_owner;

-- 15. copilot.ratings
DROP VIEW IF EXISTS copilot.ratings CASCADE;
CREATE VIEW copilot.ratings
WITH (security_barrier = true) AS
SELECT 
    r.store_id,
    (r.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS rated_date,
    UPPER(SUBSTRING(r.order_id, 1, 8)) AS order_code,
    r.stars,
    r.tags,
    r.comment
FROM market.order_ratings r
JOIN identity.stores s ON s.id = r.store_id
WHERE r.store_id = current_setting('app.store_id', true)
  AND r.hidden = false;
ALTER VIEW copilot.ratings OWNER TO cartpilot_copilot_owner;

-- 16. copilot.customer_issues
DROP VIEW IF EXISTS copilot.customer_issues CASCADE;
CREATE VIEW copilot.customer_issues
WITH (security_barrier = true) AS
SELECT 
    i.store_id,
    (i.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS reported_date,
    UPPER(SUBSTRING(i.order_id, 1, 8)) AS order_code,
    i.kind,
    i.status,
    i.resolution
FROM orders.order_issues i
JOIN identity.stores s ON s.id = i.store_id
WHERE i.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.customer_issues OWNER TO cartpilot_copilot_owner;

-- Grants for copilot views
GRANT SELECT ON ALL TABLES IN SCHEMA copilot TO cartpilot_copilot, cartpilot_app;

