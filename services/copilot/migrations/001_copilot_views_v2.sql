-- Copilot views v2 (Ask CartPilot)
-- * copilot.items: reorder point, reorder qty, is_low_stock, is_out_of_stock, preferred_supplier,
--   reserved_for_orders_qty (new columns are appended, existing ones unchanged)
-- * copilot.online_orders: PICKING shows as 'Packing' (it leaked the raw status before)
-- * copilot.staff_activity: plain labels for the actions the app really logs (day_close, goods_received, ...)
-- * copilot.stock_changes: labels for supplier returns and transfers

CREATE OR REPLACE VIEW copilot.items
WITH (security_barrier = true) AS
SELECT sp.store_id,
    sp.store_sku AS item_sku,
    p.name AS item_name,
    p.brand,
    c.name AS category,
        CASE
            WHEN (p.unit = ANY (ARRAY['g'::text, 'ml'::text])) THEN 'loose'::text
            ELSE 'pack'::text
        END AS sold_as,
        CASE
            WHEN (p.unit = 'g'::text) THEN 'kg'::text
            WHEN (p.unit = 'ml'::text) THEN 'L'::text
            ELSE 'pcs'::text
        END AS unit_label,
        CASE
            WHEN (p.unit = ANY (ARRAY['g'::text, 'ml'::text])) THEN round(((COALESCE(sl.on_hand, 0))::numeric / 1000.0), 3)
            ELSE (COALESCE(sl.on_hand, 0))::numeric
        END AS in_stock_qty,
    round(((sp.price_paise)::numeric / 100.0), 2) AS counter_price_rupees,
        CASE
            WHEN (sp.online_price_paise IS NOT NULL) THEN round(((sp.online_price_paise)::numeric / 100.0), 2)
            ELSE NULL::numeric
        END AS online_price_rupees,
        CASE
            WHEN (sp.mrp_paise IS NOT NULL) THEN round(((sp.mrp_paise)::numeric / 100.0), 2)
            ELSE NULL::numeric
        END AS mrp_rupees,
        CASE
            WHEN (sp.cost_paise IS NOT NULL) THEN round(((sp.cost_paise)::numeric / 100.0), 2)
            ELSE NULL::numeric
        END AS cost_price_rupees,
    round(((((COALESCE(sl.on_hand, 0))::numeric * (COALESCE(sp.cost_paise, (0)::bigint))::numeric) / (COALESCE(NULLIF(sp.cost_unit_qty, 0), 1))::numeric) / 100.0), 2) AS stock_value_at_cost_rupees,
    sp.listed AS listed_online,
    sp.active AS is_active,
    ( SELECT (max(COALESCE(ps.sold_at, ps.created_at)) AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'::text)) AS timezone
           FROM (pos.pos_sale_items psi
             JOIN pos.pos_sales ps ON ((ps.id = psi.pos_sale_id)))
          WHERE ((ps.store_id = sp.store_id) AND (psi.product_id = sp.product_id) AND (ps.status <> 'voided'::text))) AS last_sold_at,
    ( SELECT (CURRENT_DATE - ((max(COALESCE(ps.sold_at, ps.created_at)) AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'::text)))::date)
           FROM (pos.pos_sale_items psi
             JOIN pos.pos_sales ps ON ((ps.id = psi.pos_sale_id)))
          WHERE ((ps.store_id = sp.store_id) AND (psi.product_id = sp.product_id) AND (ps.status <> 'voided'::text))) AS days_since_last_sale,
    ( SELECT min(b.expiry_date) AS min
           FROM inventory.batches b
          WHERE ((b.store_id = sp.store_id) AND (b.product_id = sp.product_id) AND (b.current_qty > 0) AND (b.expiry_date >= CURRENT_DATE))) AS nearest_expiry_date
,
        CASE
            WHEN (sp.reorder_point IS NULL) THEN NULL::numeric
            WHEN (p.unit = ANY (ARRAY['g'::text, 'ml'::text])) THEN round(((sp.reorder_point)::numeric / 1000.0), 3)
            ELSE (sp.reorder_point)::numeric
        END AS reorder_point_qty,
        CASE
            WHEN (sp.reorder_qty IS NULL) THEN NULL::numeric
            WHEN (p.unit = ANY (ARRAY['g'::text, 'ml'::text])) THEN round(((sp.reorder_qty)::numeric / 1000.0), 3)
            ELSE (sp.reorder_qty)::numeric
        END AS reorder_qty,
    ((sp.reorder_point IS NOT NULL) AND (COALESCE(sl.on_hand, 0) <= sp.reorder_point)) AS is_low_stock,
    (COALESCE(sl.on_hand, 0) <= 0) AS is_out_of_stock,
    sup.name AS preferred_supplier,
        CASE
            WHEN (p.unit = ANY (ARRAY['g'::text, 'ml'::text])) THEN round(((COALESCE(sl.reserved, 0))::numeric / 1000.0), 3)
            ELSE (COALESCE(sl.reserved, 0))::numeric
        END AS reserved_for_orders_qty
   FROM (((((catalog.store_products sp
     JOIN catalog.products p ON ((p.id = sp.product_id)))
     JOIN catalog.categories c ON ((c.id = p.category_id)))
     JOIN identity.stores s ON ((s.id = sp.store_id)))
     LEFT JOIN inventory.stock_levels sl ON (((sl.store_id = sp.store_id) AND (sl.product_id = sp.product_id))))
     LEFT JOIN procurement.suppliers sup ON ((sup.id = sp.preferred_supplier_id)))
  WHERE (sp.store_id = current_setting('app.store_id'::text, true));
ALTER VIEW copilot.items OWNER TO cartpilot_copilot_owner;
GRANT SELECT ON copilot.items TO cartpilot_copilot;

CREATE OR REPLACE VIEW copilot.online_orders
WITH (security_barrier = true) AS
SELECT o.store_id,
    upper("substring"(o.id, 1, 8)) AS order_code,
    (o.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'::text)) AS placed_at,
    ((o.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'::text)))::date AS order_date,
    (EXTRACT(hour FROM (o.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'::text))))::integer AS hour,
        CASE o.status
            WHEN 'CONFIRMED'::text THEN 'New'::text
            WHEN 'RESERVED'::text THEN 'New'::text
            WHEN 'PICKING'::text THEN 'Packing'::text
            WHEN 'PACKED'::text THEN 'Packing'::text
            WHEN 'READY_FOR_PICKUP'::text THEN 'Ready'::text
            WHEN 'OUT_FOR_DELIVERY'::text THEN 'On the way'::text
            WHEN 'COMPLETED'::text THEN 'Done'::text
            WHEN 'CANCELLED'::text THEN 'Cancelled'::text
            WHEN 'EXPIRED'::text THEN 'Timed out'::text
            WHEN 'FAILED_STOCK'::text THEN 'Cancelled'::text
            WHEN 'PENDING_PAYMENT'::text THEN 'Waiting for payment'::text
            ELSE o.status
        END AS status,
    o.fulfillment AS pickup_or_delivery,
    COALESCE(split_part(TRIM(BOTH FROM cust.name), ' '::text, 1), split_part(TRIM(BOTH FROM (o.delivery_address ->> 'name'::text)), ' '::text, 1), 'Customer'::text) AS customer_first_name,
    (COALESCE(( SELECT count(*) AS count
           FROM orders.order_items oi
          WHERE (oi.order_id = o.id)), (0)::bigint))::integer AS items_count,
    round(((o.total_paise)::numeric / 100.0), 2) AS order_total_rupees,
        CASE
            WHEN (o.payment_status = 'pay_at_store'::text) THEN 'at store'::text
            ELSE 'online'::text
        END AS paid_where,
        CASE
            WHEN (o.status = 'COMPLETED'::text) THEN (o.updated_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'::text))
            ELSE NULL::timestamp without time zone
        END AS completed_at,
        CASE
            WHEN (o.status = 'COMPLETED'::text) THEN (round((EXTRACT(epoch FROM (o.updated_at - o.created_at)) / 60.0)))::integer
            ELSE NULL::integer
        END AS minutes_to_complete
   FROM ((orders.orders o
     JOIN identity.stores s ON ((s.id = o.store_id)))
     LEFT JOIN identity.customers cust ON ((cust.id = o.customer_id)))
  WHERE (o.store_id = current_setting('app.store_id'::text, true));
ALTER VIEW copilot.online_orders OWNER TO cartpilot_copilot_owner;
GRANT SELECT ON copilot.online_orders TO cartpilot_copilot;

CREATE OR REPLACE VIEW copilot.staff_activity
WITH (security_barrier = true) AS
SELECT sa.store_id,
    (sa.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'::text)) AS happened_at,
    ((sa.created_at AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'::text)))::date AS activity_date,
    sa.actor_name AS person,
    sa.actor_role AS role,
        CASE sa.action
            WHEN 'cancel_bill'::text THEN 'Cancelled bill'::text
            WHEN 'void_bill'::text THEN 'Cancelled bill'::text
            WHEN 'return'::text THEN 'Processed return'::text
            WHEN 'day_closing'::text THEN 'Day closing'::text
            WHEN 'stock_adjustment'::text THEN 'Stock count fix'::text
            WHEN 'price_override'::text THEN 'Price override'::text
            WHEN 'discount_over_limit'::text THEN 'Discount over limit'::text
            WHEN 'day_close'::text THEN 'Day closing'::text
            WHEN 'day_reopen'::text THEN 'Reopened day'::text
            WHEN 'goods_received'::text THEN 'Received stock'::text
            WHEN 'expense_add'::text THEN 'Added expense'::text
            WHEN 'expense_delete'::text THEN 'Deleted expense'::text
            WHEN 'supplier_paid'::text THEN 'Paid supplier'::text
            WHEN 'supplier_return'::text THEN 'Returned to supplier'::text
            WHEN 'price_change'::text THEN 'Changed price'::text
            WHEN 'bulk_price_change'::text THEN 'Changed price'::text
            WHEN 'stock_fix'::text THEN 'Stock count fix'::text
            WHEN 'stock_count'::text THEN 'Stock count'::text
            WHEN 'item_add'::text THEN 'Added item'::text
            WHEN 'item_edit'::text THEN 'Edited item'::text
            WHEN 'item_archive'::text THEN 'Archived item'::text
            WHEN 'item_restore'::text THEN 'Restored item'::text
            WHEN 'import_commit'::text THEN 'Imported items'::text
            WHEN 'order_status'::text THEN 'Updated online order'::text
            WHEN 'order_cancel'::text THEN 'Cancelled online order'::text
            WHEN 'issue_update'::text THEN 'Updated customer complaint'::text
            WHEN 'rating_reply'::text THEN 'Replied to rating'::text
            WHEN 'sale_pos'::text THEN 'Counter sale'::text
            WHEN 'sale_reviewed'::text THEN 'Reviewed bill'::text
            WHEN 'bill_reviewed'::text THEN 'Reviewed bill'::text
            ELSE sa.action
        END AS what,
    sa.summary,
        CASE
            WHEN (sa.amount_paise IS NOT NULL) THEN round(((sa.amount_paise)::numeric / 100.0), 2)
            ELSE NULL::numeric
        END AS amount_rupees
   FROM (storeops.store_activity sa
     JOIN identity.stores s ON ((s.id = sa.store_id)))
  WHERE (sa.store_id = current_setting('app.store_id'::text, true));
ALTER VIEW copilot.staff_activity OWNER TO cartpilot_copilot_owner;
GRANT SELECT ON copilot.staff_activity TO cartpilot_copilot;

CREATE OR REPLACE VIEW copilot.stock_changes
WITH (security_barrier = true) AS
SELECT sm.store_id,
    (COALESCE(sm.occurred_at, sm.created_at) AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'::text)) AS changed_at,
    ((COALESCE(sm.occurred_at, sm.created_at) AT TIME ZONE COALESCE(s.timezone, 'Asia/Kolkata'::text)))::date AS change_date,
    sp.store_sku AS item_sku,
    p.name AS item_name,
        CASE
            WHEN (p.unit = 'g'::text) THEN 'kg'::text
            WHEN (p.unit = 'ml'::text) THEN 'L'::text
            ELSE 'pcs'::text
        END AS unit_label,
        CASE
            WHEN (p.unit = ANY (ARRAY['g'::text, 'ml'::text])) THEN round(((sm.qty_delta)::numeric / 1000.0), 3)
            ELSE (sm.qty_delta)::numeric
        END AS change_qty,
        CASE sm.type
            WHEN 'SALE_POS'::text THEN 'Sold at counter'::text
            WHEN 'SALE_ONLINE'::text THEN 'Online order'::text
            WHEN 'RECEIPT'::text THEN 'Received from supplier'::text
            WHEN 'ADJUSTMENT_COUNT'::text THEN 'Stock count fix'::text
            WHEN 'DAMAGE'::text THEN 'Damaged'::text
            WHEN 'EXPIRED'::text THEN 'Expired'::text
            WHEN 'RETURN'::text THEN 'Returned by customer'::text
            WHEN 'OPENING'::text THEN 'Opening stock'::text
            WHEN 'REPACK_IN'::text THEN 'Repacked'::text
            WHEN 'REPACK_OUT'::text THEN 'Repacked'::text
            WHEN 'SALE_UNRECORDED'::text THEN 'Sold at counter'::text
            WHEN 'RETURN_TO_SUPPLIER'::text THEN 'Returned to supplier'::text
            WHEN 'TRANSFER_IN'::text THEN 'Transferred in'::text
            WHEN 'TRANSFER_OUT'::text THEN 'Transferred out'::text
            ELSE sm.type
        END AS reason_label,
    COALESCE(u.name, sm.actor_type, 'System'::text) AS by_person,
    sm.reason AS note
   FROM ((((inventory.stock_movements sm
     JOIN catalog.products p ON ((p.id = sm.product_id)))
     JOIN identity.stores s ON ((s.id = sm.store_id)))
     LEFT JOIN catalog.store_products sp ON (((sp.store_id = sm.store_id) AND (sp.product_id = sm.product_id))))
     LEFT JOIN identity.users u ON ((u.id = sm.actor_id)))
  WHERE (sm.store_id = current_setting('app.store_id'::text, true));
ALTER VIEW copilot.stock_changes OWNER TO cartpilot_copilot_owner;
GRANT SELECT ON copilot.stock_changes TO cartpilot_copilot;

-- The copilot views run as cartpilot_copilot_owner. identity.users and identity.customers had no
-- row-security rule for that role, so every cashier showed as 'Staff' and every customer as 'Customer'
-- (and "how many bills did Raju make" could never work). Read-only, limited to this tenant/store
-- through the existing memberships / orders copilot policies.
DROP POLICY IF EXISTS users_copilot_isolation ON identity.users;
CREATE POLICY users_copilot_isolation ON identity.users
    FOR SELECT TO cartpilot_copilot_owner
    USING (EXISTS (SELECT 1 FROM identity.memberships m WHERE m.user_id = users.id));

DROP POLICY IF EXISTS customers_copilot_isolation ON identity.customers;
CREATE POLICY customers_copilot_isolation ON identity.customers
    FOR SELECT TO cartpilot_copilot_owner
    USING (EXISTS (SELECT 1 FROM orders.orders o WHERE o.customer_id = customers.id));
