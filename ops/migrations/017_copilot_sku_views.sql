-- Migration: 017_copilot_sku_views.sql
-- Add item_sku to copilot.items, copilot.counter_bill_lines, copilot.online_order_lines, copilot.stock_changes, copilot.goods_received

DROP VIEW IF EXISTS copilot.items CASCADE;
DROP VIEW IF EXISTS copilot.counter_bill_lines CASCADE;
DROP VIEW IF EXISTS copilot.online_order_lines CASCADE;
DROP VIEW IF EXISTS copilot.stock_changes CASCADE;
DROP VIEW IF EXISTS copilot.goods_received CASCADE;

-- 1. copilot.items with item_sku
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
        FROM pos_sale_items psi
        JOIN pos_sales ps ON ps.id = psi.pos_sale_id
        WHERE ps.store_id = sp.store_id AND psi.product_id = sp.product_id AND ps.status <> 'voided'
    ) AS last_sold_at,
    (
        SELECT (CURRENT_DATE - (MAX(COALESCE(ps.sold_at, ps.created_at)) AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date)
        FROM pos_sale_items psi
        JOIN pos_sales ps ON ps.id = psi.pos_sale_id
        WHERE ps.store_id = sp.store_id AND psi.product_id = sp.product_id AND ps.status <> 'voided'
    ) AS days_since_last_sale,
    (
        SELECT MIN(b.expiry_date)
        FROM batches b
        WHERE b.store_id = sp.store_id AND b.product_id = sp.product_id AND b.current_qty > 0 AND b.expiry_date >= CURRENT_DATE
    ) AS nearest_expiry_date
FROM store_products sp
JOIN products p ON p.id = sp.product_id
JOIN categories c ON c.id = p.category_id
JOIN stores s ON s.id = sp.store_id
LEFT JOIN stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
WHERE sp.store_id = current_setting('app.store_id', true);

ALTER VIEW copilot.items OWNER TO cartpilot_copilot_owner;

-- 2. copilot.counter_bill_lines with item_sku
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
FROM pos_sale_items psi
JOIN pos_sales ps ON ps.id = psi.pos_sale_id
JOIN products p ON p.id = psi.product_id
JOIN categories c ON c.id = p.category_id
JOIN stores s ON s.id = ps.store_id
LEFT JOIN store_products sp ON sp.store_id = ps.store_id AND sp.product_id = psi.product_id
LEFT JOIN users u ON u.id = ps.cashier_user_id
WHERE ps.store_id = current_setting('app.store_id', true);

ALTER VIEW copilot.counter_bill_lines OWNER TO cartpilot_copilot_owner;

-- 3. copilot.online_order_lines with item_sku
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
FROM order_items oi
JOIN orders o ON o.id = oi.order_id
JOIN products p ON p.id = oi.product_id
JOIN categories c ON c.id = p.category_id
JOIN stores s ON s.id = o.store_id
LEFT JOIN store_products sp ON sp.store_id = o.store_id AND sp.product_id = oi.product_id
WHERE o.store_id = current_setting('app.store_id', true);

ALTER VIEW copilot.online_order_lines OWNER TO cartpilot_copilot_owner;

-- 4. copilot.stock_changes with item_sku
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
FROM stock_movements sm
JOIN products p ON p.id = sm.product_id
JOIN stores s ON s.id = sm.store_id
LEFT JOIN store_products sp ON sp.store_id = sm.store_id AND sp.product_id = sm.product_id
LEFT JOIN users u ON u.id = sm.actor_id
WHERE sm.store_id = current_setting('app.store_id', true);

ALTER VIEW copilot.stock_changes OWNER TO cartpilot_copilot_owner;

-- 5. copilot.goods_received with item_sku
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
FROM grn_items gi
JOIN goods_receipts gr ON gr.id = gi.grn_id
JOIN purchase_orders po ON po.id = gr.po_id
JOIN suppliers sup ON sup.id = po.supplier_id
JOIN products p ON p.id = gi.product_id
JOIN stores s ON s.id = gr.store_id
LEFT JOIN store_products sp ON sp.store_id = gr.store_id AND sp.product_id = gi.product_id
WHERE gr.store_id = current_setting('app.store_id', true);

ALTER VIEW copilot.goods_received OWNER TO cartpilot_copilot_owner;

-- Grants
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'cartpilot_copilot') THEN
        GRANT SELECT ON copilot.items TO cartpilot_copilot;
        GRANT SELECT ON copilot.counter_bill_lines TO cartpilot_copilot;
        GRANT SELECT ON copilot.online_order_lines TO cartpilot_copilot;
        GRANT SELECT ON copilot.stock_changes TO cartpilot_copilot;
        GRANT SELECT ON copilot.goods_received TO cartpilot_copilot;
    END IF;
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'cartpilot_app') THEN
        GRANT SELECT ON copilot.items TO cartpilot_app;
        GRANT SELECT ON copilot.counter_bill_lines TO cartpilot_app;
        GRANT SELECT ON copilot.online_order_lines TO cartpilot_app;
        GRANT SELECT ON copilot.stock_changes TO cartpilot_app;
        GRANT SELECT ON copilot.goods_received TO cartpilot_app;
    END IF;
END
$$;
