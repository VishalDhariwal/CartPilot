-- Migration 012: Ask CartPilot Copilot Schema, Views, Roles, and Memory Tables
-- Spec: 14_ASK_CARTPILOT_TEXT2SQL_PLAN.md

-- 1. Create NOLOGIN View Owner Role
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'cartpilot_copilot_owner') THEN
        CREATE ROLE cartpilot_copilot_owner NOLOGIN NOSUPERUSER NOBYPASSRLS;
    END IF;
END
$$;

-- 2. Create Schema 'copilot' Owned by cartpilot_copilot_owner
CREATE SCHEMA IF NOT EXISTS copilot AUTHORIZATION cartpilot_copilot_owner;

-- Ensure view owner can read necessary base tables
GRANT USAGE ON SCHEMA public TO cartpilot_copilot_owner;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO cartpilot_copilot_owner;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO cartpilot_copilot_owner;

-- 3. Memory & Logging Tables (Owned by app role with strict RLS)
CREATE TABLE IF NOT EXISTS copilot_conversations (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS idx_copilot_conv_store_user ON copilot_conversations (store_id, user_id, last_at DESC);

CREATE TABLE IF NOT EXISTS copilot_messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES copilot_conversations(id) ON DELETE CASCADE,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    question TEXT NOT NULL,
    language TEXT NOT NULL DEFAULT 'en',
    source TEXT NOT NULL CHECK (source IN ('rules', 'ai')),
    sql_generated TEXT NULL,
    sql_executed TEXT NULL,
    views_used TEXT[] NULL,
    row_count INT NOT NULL DEFAULT 0,
    truncated BOOLEAN NOT NULL DEFAULT false,
    duration_ms INT NOT NULL DEFAULT 0,
    llm_ms INT NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (status IN ('ok', 'clarify', 'rejected', 'exec_error', 'timeout', 'llm_error')),
    error TEXT NULL,
    repaired BOOLEAN NOT NULL DEFAULT false,
    summary_rejected BOOLEAN NOT NULL DEFAULT false,
    provider TEXT NULL,
    model TEXT NULL,
    helpful BOOLEAN NULL,
    feedback_note TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_copilot_msg_conv ON copilot_messages (conversation_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_copilot_msg_store ON copilot_messages (store_id, created_at DESC);

-- Enable & Force RLS on Memory Tables
ALTER TABLE copilot_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE copilot_conversations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS copilot_conversations_isolation ON copilot_conversations;
CREATE POLICY copilot_conversations_isolation ON copilot_conversations
AS PERMISSIVE FOR ALL
USING (
    current_setting('app.bypass_rls', true) = 'on'
    OR (
        tenant_id = current_setting('app.tenant_id', true)
        AND (COALESCE(current_setting('app.store_id', true), '') = '' OR store_id = current_setting('app.store_id', true))
    )
)
WITH CHECK (
    current_setting('app.bypass_rls', true) = 'on'
    OR (
        tenant_id = current_setting('app.tenant_id', true)
        AND (COALESCE(current_setting('app.store_id', true), '') = '' OR store_id = current_setting('app.store_id', true))
    )
);

ALTER TABLE copilot_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE copilot_messages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS copilot_messages_isolation ON copilot_messages;
CREATE POLICY copilot_messages_isolation ON copilot_messages
AS PERMISSIVE FOR ALL
USING (
    current_setting('app.bypass_rls', true) = 'on'
    OR (
        tenant_id = current_setting('app.tenant_id', true)
        AND (COALESCE(current_setting('app.store_id', true), '') = '' OR store_id = current_setting('app.store_id', true))
    )
)
WITH CHECK (
    current_setting('app.bypass_rls', true) = 'on'
    OR (
        tenant_id = current_setting('app.tenant_id', true)
        AND (COALESCE(current_setting('app.store_id', true), '') = '' OR store_id = current_setting('app.store_id', true))
    )
);

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'cartpilot_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON copilot_conversations, copilot_messages TO cartpilot_app;
    END IF;
END
$$;

-- 4. Additional Indexes for Copilot Performance
CREATE INDEX IF NOT EXISTS idx_pos_sales_store_sold_at ON pos_sales (store_id, sold_at);
CREATE INDEX IF NOT EXISTS idx_stock_movements_store_product_created ON stock_movements (store_id, product_id, created_at);

-- 5. The 16 Copilot Read-Only Views

-- View 1: copilot.items
CREATE OR REPLACE VIEW copilot.items
WITH (security_barrier = true) AS
SELECT 
    sp.store_id,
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

-- View 2: copilot.daily_sales
CREATE OR REPLACE VIEW copilot.daily_sales
WITH (security_barrier = true) AS
WITH dates AS (
    SELECT (ps.sold_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS d, ps.store_id
    FROM pos_sales ps
    JOIN stores s ON s.id = ps.store_id
    WHERE ps.store_id = current_setting('app.store_id', true)
    UNION
    SELECT (o.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS d, o.store_id
    FROM orders o
    JOIN stores s ON s.id = o.store_id
    WHERE o.store_id = current_setting('app.store_id', true)
    UNION
    SELECT (pr.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS d, pr.store_id
    FROM pos_returns pr
    JOIN stores s ON s.id = pr.store_id
    WHERE pr.store_id = current_setting('app.store_id', true)
),
counter_agg AS (
    SELECT 
        (ps.sold_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS d,
        COUNT(*) AS bills_count,
        ROUND(COALESCE(SUM(ps.total_paise), 0)::numeric / 100.0, 2) AS counter_sales_rupees
    FROM pos_sales ps
    JOIN stores s ON s.id = ps.store_id
    WHERE ps.store_id = current_setting('app.store_id', true)
      AND ps.status <> 'voided' AND ps.status <> 'cancelled'
    GROUP BY 1
),
online_agg AS (
    SELECT 
        (o.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS d,
        COUNT(*) AS online_orders_completed,
        ROUND(COALESCE(SUM(o.total_paise), 0)::numeric / 100.0, 2) AS online_sales_rupees
    FROM orders o
    JOIN stores s ON s.id = o.store_id
    WHERE o.store_id = current_setting('app.store_id', true)
      AND o.status = 'COMPLETED'
    GROUP BY 1
),
return_agg AS (
    SELECT 
        (pr.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS d,
        ROUND(COALESCE(SUM(pr.refund_paise), 0)::numeric / 100.0, 2) AS counter_returns_rupees
    FROM pos_returns pr
    JOIN stores s ON s.id = pr.store_id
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

-- View 3: copilot.counter_bills
CREATE OR REPLACE VIEW copilot.counter_bills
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
FROM pos_sales ps
JOIN stores s ON s.id = ps.store_id
LEFT JOIN users u ON u.id = ps.cashier_user_id
WHERE ps.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.counter_bills OWNER TO cartpilot_copilot_owner;

-- View 4: copilot.counter_bill_lines
CREATE OR REPLACE VIEW copilot.counter_bill_lines
WITH (security_barrier = true) AS
SELECT 
    ps.store_id,
    UPPER(SUBSTRING(ps.id, 1, 8)) AS bill_code,
    (COALESCE(ps.sold_at, ps.created_at) AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS sale_date,
    EXTRACT(HOUR FROM (COALESCE(ps.sold_at, ps.created_at) AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata')))::int AS hour,
    COALESCE(u.name, 'Staff') AS cashier_name,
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
LEFT JOIN users u ON u.id = ps.cashier_user_id
WHERE ps.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.counter_bill_lines OWNER TO cartpilot_copilot_owner;

-- View 5: copilot.online_orders
CREATE OR REPLACE VIEW copilot.online_orders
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
    COALESCE((SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id), 0)::int AS items_count,
    ROUND(o.total_paise::numeric / 100.0, 2) AS order_total_rupees,
    CASE WHEN o.payment_status = 'pay_at_store' THEN 'at store' ELSE 'online' END AS paid_where,
    CASE WHEN o.status = 'COMPLETED' THEN (o.updated_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata')) ELSE NULL END AS completed_at,
    CASE WHEN o.status = 'COMPLETED' THEN ROUND(EXTRACT(EPOCH FROM (o.updated_at - o.created_at)) / 60.0)::int ELSE NULL END AS minutes_to_complete
FROM orders o
JOIN stores s ON s.id = o.store_id
LEFT JOIN customers cust ON cust.id = o.customer_id
WHERE o.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.online_orders OWNER TO cartpilot_copilot_owner;

-- View 6: copilot.online_order_lines
CREATE OR REPLACE VIEW copilot.online_order_lines
WITH (security_barrier = true) AS
SELECT 
    o.store_id,
    UPPER(SUBSTRING(o.id, 1, 8)) AS order_code,
    (o.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS order_date,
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
WHERE o.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.online_order_lines OWNER TO cartpilot_copilot_owner;

-- View 7: copilot.stock_changes
CREATE OR REPLACE VIEW copilot.stock_changes
WITH (security_barrier = true) AS
SELECT 
    sm.store_id,
    (COALESCE(sm.occurred_at, sm.created_at) AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata')) AS changed_at,
    (COALESCE(sm.occurred_at, sm.created_at) AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS change_date,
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
LEFT JOIN users u ON u.id = sm.actor_id
WHERE sm.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.stock_changes OWNER TO cartpilot_copilot_owner;

-- View 8: copilot.counter_returns
CREATE OR REPLACE VIEW copilot.counter_returns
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
FROM pos_returns pr
JOIN stores s ON s.id = pr.store_id
LEFT JOIN users u ON u.id = pr.created_by
WHERE pr.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.counter_returns OWNER TO cartpilot_copilot_owner;

-- View 9: copilot.goods_received
CREATE OR REPLACE VIEW copilot.goods_received
WITH (security_barrier = true) AS
SELECT 
    gr.store_id,
    (gr.received_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata')) AS received_at,
    (gr.received_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS received_date,
    sup.name AS supplier_name,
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
WHERE gr.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.goods_received OWNER TO cartpilot_copilot_owner;

-- View 10: copilot.suppliers
CREATE OR REPLACE VIEW copilot.suppliers
WITH (security_barrier = true) AS
SELECT 
    current_setting('app.store_id', true) AS store_id,
    s.name AS supplier_name,
    COUNT(DISTINCT gi.product_id)::int AS items_supplied_count,
    ROUND(COALESCE(SUM(ROUND(gi.received_qty::numeric * gi.unit_cost_paise::numeric / COALESCE(NULLIF(gi.cost_unit_qty, 0), 1))), 0)::numeric / 100.0, 2) AS total_received_rupees,
    ROUND(COALESCE((
        SELECT SUM(spay.amount_paise) 
        FROM supplier_payments spay 
        WHERE spay.store_id = current_setting('app.store_id', true) 
          AND spay.supplier_id = s.id 
          AND spay.deleted_at IS NULL
    ), 0)::numeric / 100.0, 2) AS total_paid_rupees,
    ROUND((
        COALESCE(SUM(ROUND(gi.received_qty::numeric * gi.unit_cost_paise::numeric / COALESCE(NULLIF(gi.cost_unit_qty, 0), 1))), 0) -
        COALESCE((
            SELECT SUM(spay.amount_paise) 
            FROM supplier_payments spay 
            WHERE spay.store_id = current_setting('app.store_id', true) 
              AND spay.supplier_id = s.id 
              AND spay.deleted_at IS NULL
        ), 0)
    )::numeric / 100.0, 2) AS amount_due_rupees,
    s.payment_terms_days,
    MAX(gr.received_at AT TIME ZONE COALESCE(str.timezone, 'Asia/Kolkata'))::date AS last_delivery_date
FROM suppliers s
JOIN purchase_orders po ON po.supplier_id = s.id AND po.store_id = current_setting('app.store_id', true)
JOIN stores str ON str.id = po.store_id
LEFT JOIN goods_receipts gr ON gr.po_id = po.id AND gr.store_id = po.store_id
LEFT JOIN grn_items gi ON gi.grn_id = gr.id
WHERE s.active = true
GROUP BY s.id, s.name, s.payment_terms_days, str.timezone;
ALTER VIEW copilot.suppliers OWNER TO cartpilot_copilot_owner;

-- View 11: copilot.expenses (sensitive money)
CREATE OR REPLACE VIEW copilot.expenses
WITH (security_barrier = true) AS
SELECT 
    e.store_id,
    e.spent_on,
    e.category,
    ROUND(e.amount_paise::numeric / 100.0, 2) AS amount_rupees,
    e.paid_from,
    e.note
FROM expenses e
WHERE e.store_id = current_setting('app.store_id', true)
  AND e.deleted_at IS NULL;
ALTER VIEW copilot.expenses OWNER TO cartpilot_copilot_owner;

-- View 12: copilot.cash_closings (sensitive money)
CREATE OR REPLACE VIEW copilot.cash_closings
WITH (security_barrier = true) AS
SELECT 
    dc.store_id,
    dc.business_date,
    ROUND(dc.expected_cash_paise::numeric / 100.0, 2) AS expected_cash_rupees,
    ROUND(dc.counted_cash_paise::numeric / 100.0, 2) AS counted_cash_rupees,
    ROUND(dc.difference_paise::numeric / 100.0, 2) AS difference_rupees,
    dc.closed_by,
    dc.note
FROM day_closings dc
WHERE dc.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.cash_closings OWNER TO cartpilot_copilot_owner;

-- View 13: copilot.staff_activity
CREATE OR REPLACE VIEW copilot.staff_activity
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
FROM store_activity sa
JOIN stores s ON s.id = sa.store_id
WHERE sa.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.staff_activity OWNER TO cartpilot_copilot_owner;

-- View 14: copilot.expiring_batches
CREATE OR REPLACE VIEW copilot.expiring_batches
WITH (security_barrier = true) AS
SELECT 
    b.store_id,
    p.name AS item_name,
    b.batch_number,
    b.expiry_date,
    (b.expiry_date - (now() AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date) AS days_to_expiry,
    CASE WHEN p.unit IN ('g', 'ml') THEN ROUND(b.current_qty::numeric / 1000.0, 3) ELSE b.current_qty::numeric END AS qty,
    CASE WHEN p.unit = 'g' THEN 'kg' WHEN p.unit = 'ml' THEN 'L' ELSE 'pcs' END AS unit_label
FROM batches b
JOIN products p ON p.id = b.product_id
JOIN stores s ON s.id = b.store_id
WHERE b.store_id = current_setting('app.store_id', true)
  AND b.current_qty > 0;
ALTER VIEW copilot.expiring_batches OWNER TO cartpilot_copilot_owner;

-- View 15: copilot.ratings
CREATE OR REPLACE VIEW copilot.ratings
WITH (security_barrier = true) AS
SELECT 
    r.store_id,
    (r.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS rated_date,
    UPPER(SUBSTRING(r.order_id, 1, 8)) AS order_code,
    r.stars,
    r.tags,
    r.comment
FROM order_ratings r
JOIN stores s ON s.id = r.store_id
WHERE r.store_id = current_setting('app.store_id', true)
  AND r.hidden = false;
ALTER VIEW copilot.ratings OWNER TO cartpilot_copilot_owner;

-- View 16: copilot.customer_issues
CREATE OR REPLACE VIEW copilot.customer_issues
WITH (security_barrier = true) AS
SELECT 
    i.store_id,
    (i.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'))::date AS reported_date,
    UPPER(SUBSTRING(i.order_id, 1, 8)) AS order_code,
    i.kind,
    i.status,
    i.resolution
FROM order_issues i
JOIN stores s ON s.id = i.store_id
WHERE i.store_id = current_setting('app.store_id', true);
ALTER VIEW copilot.customer_issues OWNER TO cartpilot_copilot_owner;

-- 6. Grant to cartpilot_copilot role if it exists (create_copilot_role.py will re-apply)
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'cartpilot_copilot') THEN
        GRANT USAGE ON SCHEMA copilot TO cartpilot_copilot;
        GRANT SELECT ON ALL TABLES IN SCHEMA copilot TO cartpilot_copilot;
        ALTER DEFAULT PRIVILEGES IN SCHEMA copilot GRANT SELECT ON TABLES TO cartpilot_copilot;
    END IF;
END
$$;
