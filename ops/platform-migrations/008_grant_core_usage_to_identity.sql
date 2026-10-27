-- Grant USAGE on schema core to svc_identity so it can read published cross-schema views:
-- core.v_store_listed_count, core.v_customer_regulars, core.v_customer_open_orders_count

GRANT USAGE ON SCHEMA core TO svc_identity;
