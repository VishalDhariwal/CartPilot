-- Migration 019: Optimize copilot.items view and add pos_sale_items composite index
-- Performance: Pre-aggregates last_sold_at to eliminate 12M row sequential scan,
-- and adds margin_pct and margin_rupees native columns.

-- 1. Composite Index for pos_sale_items
CREATE INDEX IF NOT EXISTS idx_pos_sale_items_store_product 
ON pos.pos_sale_items (store_id, product_id);

-- 2. Optimized copilot.items View
CREATE OR REPLACE VIEW copilot.items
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
    (ls.last_sold_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata')) AS last_sold_at,
    (CURRENT_DATE - (ls.last_sold_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date) AS days_since_last_sale,
    (
        SELECT MIN(b.expiry_date)
        FROM inventory.batches b
        WHERE b.store_id = sp.store_id AND b.product_id = sp.product_id AND b.current_qty > 0 AND b.expiry_date >= CURRENT_DATE
    ) AS nearest_expiry_date,
    CASE WHEN sp.reorder_point IS NULL THEN NULL WHEN p.unit IN ('g', 'ml') THEN ROUND(sp.reorder_point::numeric / 1000.0, 3) ELSE sp.reorder_point::numeric END AS reorder_point_qty,
    CASE WHEN sp.reorder_qty IS NULL THEN NULL WHEN p.unit IN ('g', 'ml') THEN ROUND(sp.reorder_qty::numeric / 1000.0, 3) ELSE sp.reorder_qty::numeric END AS reorder_qty,
    (sp.reorder_point IS NOT NULL AND COALESCE(sl.on_hand, 0) <= sp.reorder_point) AS is_low_stock,
    (COALESCE(sl.on_hand, 0) <= 0) AS is_out_of_stock,
    sup.name AS preferred_supplier,
    CASE WHEN p.unit IN ('g', 'ml') THEN ROUND(COALESCE(sl.reserved, 0)::numeric / 1000.0, 3) ELSE COALESCE(sl.reserved, 0)::numeric END AS reserved_for_orders_qty,
    CASE WHEN sp.price_paise > 0 AND sp.cost_paise IS NOT NULL THEN ROUND(100.0 * (sp.price_paise - sp.cost_paise)::numeric / sp.price_paise::numeric, 2) ELSE NULL END AS margin_pct,
    CASE WHEN sp.cost_paise IS NOT NULL THEN ROUND((sp.price_paise - sp.cost_paise)::numeric / 100.0, 2) ELSE NULL END AS margin_rupees
FROM catalog.store_products sp
JOIN catalog.products p ON p.id = sp.product_id
JOIN catalog.categories c ON c.id = p.category_id
JOIN identity.stores s ON s.id = sp.store_id
LEFT JOIN inventory.stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
LEFT JOIN procurement.suppliers sup ON sup.id = sp.preferred_supplier_id
LEFT JOIN (
    SELECT psi.product_id, psi.store_id,
           MAX(COALESCE(ps.sold_at, ps.created_at)) AS last_sold_at
    FROM pos.pos_sale_items psi
    JOIN pos.pos_sales ps ON ps.id = psi.pos_sale_id
    WHERE ps.status <> 'voided'
      AND ps.store_id = current_setting('app.store_id', true)
    GROUP BY psi.product_id, psi.store_id
) ls ON ls.product_id = sp.product_id AND ls.store_id = sp.store_id
WHERE sp.store_id = current_setting('app.store_id', true);

-- 3. Permissions
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'cartpilot_copilot') THEN
        GRANT SELECT ON copilot.items TO cartpilot_copilot;
    END IF;
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'cartpilot_app') THEN
        GRANT SELECT ON copilot.items TO cartpilot_app;
    END IF;
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'svc_copilot') THEN
        GRANT SELECT ON copilot.items TO svc_copilot;
    END IF;
END $$;

