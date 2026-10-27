-- Migration: 005_core_customer_views.sql
-- Published views from Core to Identity for customer order stats (Spec 16 §1.3 Invariant 3).

CREATE OR REPLACE VIEW core.v_customer_regulars AS
SELECT 
    o.customer_id,
    oi.product_id,
    COALESCE(p.name, oi.name_snapshot) AS name,
    p.brand,
    p.images,
    p.unit,
    oi.price_unit_qty,
    oi.pack_label,
    oi.unit_price_paise,
    COUNT(DISTINCT o.id) AS order_count,
    SUM(oi.qty) AS total_qty_ordered,
    MAX(o.store_id) AS last_store_id
FROM core.orders o
JOIN core.order_items oi ON oi.order_id = o.id
LEFT JOIN core.products p ON p.id = oi.product_id
WHERE o.status = 'COMPLETED'
  AND o.created_at >= now() - interval '90 days'
GROUP BY o.customer_id, oi.product_id, p.name, oi.name_snapshot, p.brand, p.images, p.unit, oi.price_unit_qty, oi.pack_label, oi.unit_price_paise;

CREATE OR REPLACE VIEW core.v_customer_open_orders_count AS
SELECT 
    customer_id,
    COUNT(*) AS open_count
FROM core.orders
WHERE status NOT IN ('COMPLETED', 'CANCELLED', 'EXPIRED', 'VOIDED')
GROUP BY customer_id;

GRANT SELECT ON core.v_customer_regulars TO svc_identity, svc_monolith;
GRANT SELECT ON core.v_customer_open_orders_count TO svc_identity, svc_monolith;
