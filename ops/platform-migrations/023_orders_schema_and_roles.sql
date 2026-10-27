-- =============================================================================
-- Migration: 023_orders_schema_and_roles.sql
-- Description: Track C4 - Create orders schema, svc_orders role,
--              move 5 order tables & sequence to schema orders, create orders.outbox,
--              publish orders contract views and backward-compatible views in core.
-- =============================================================================

-- Step 1: Create Schema
CREATE SCHEMA IF NOT EXISTS orders;

-- Step 2: Create Role svc_orders
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'svc_orders') THEN
        CREATE ROLE svc_orders WITH LOGIN PASSWORD 'svc_orders_secret_pass' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
    ELSE
        ALTER ROLE svc_orders WITH LOGIN PASSWORD 'svc_orders_secret_pass';
    END IF;
END $$;

-- Step 3: Configure Search Paths
ALTER ROLE svc_orders SET search_path = orders, sec, public;
ALTER ROLE cartpilot_app SET search_path = orders, procurement, catalog, inventory, core, identity, market, copilot, platform, sec, public;
ALTER ROLE cp_system SET search_path = orders, procurement, catalog, inventory, core, identity, market, copilot, platform, sec, public;
ALTER ROLE cp_migrator SET search_path = core, identity, orders, procurement, catalog, inventory, market, copilot, platform, sec, public;

-- Step 4: Move Order Tables & Sequences from core to orders
DO $$
DECLARE
    t TEXT;
    order_tables TEXT[] := ARRAY[
        'orders',
        'order_items',
        'order_events',
        'order_issues',
        'processed_webhooks'
    ];
BEGIN
    FOREACH t IN ARRAY order_tables LOOP
        IF EXISTS (
            SELECT 1 FROM information_schema.tables 
            WHERE table_schema = 'core' AND table_name = t
        ) THEN
            EXECUTE format('ALTER TABLE core.%I SET SCHEMA orders;', t);
        END IF;
    END LOOP;
END $$;

-- Move order_events sequence if present in core
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.sequences 
        WHERE sequence_schema = 'core' AND sequence_name = 'order_events_id_seq'
    ) THEN
        ALTER SEQUENCE core.order_events_id_seq SET SCHEMA orders;
    END IF;
END $$;

-- Step 5: Create orders.outbox table
CREATE TABLE IF NOT EXISTS orders.outbox (
    id BIGSERIAL PRIMARY KEY,
    aggregate_type VARCHAR(64) NOT NULL,
    aggregate_id VARCHAR(128) NOT NULL,
    event_type VARCHAR(128) NOT NULL,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    processed_at TIMESTAMPTZ,
    attempts INT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_orders_outbox_unprocessed 
    ON orders.outbox (id) 
    WHERE processed_at IS NULL;

-- Step 6: Create Published Contract Views in orders
DROP VIEW IF EXISTS core.v_orders CASCADE;
DROP VIEW IF EXISTS core.v_order_lines CASCADE;
DROP VIEW IF EXISTS orders.v_orders CASCADE;
DROP VIEW IF EXISTS orders.v_order_lines CASCADE;

CREATE OR REPLACE VIEW orders.v_orders AS
SELECT
    o.id,
    o.store_id,
    o.tenant_id,
    o.customer_id,
    o.channel,
    o.fulfillment,
    o.status,
    o.total_paise,
    o.subtotal_paise,
    o.delivery_fee_paise,
    o.discount_paise,
    o.payment_status,
    o.pickup_code,
    o.collected_mode,
    o.slot_start,
    o.slot_end,
    o.expires_at,
    o.idempotency_key,
    o.created_at,
    o.updated_at,
    c.name AS customer_name,
    c.phone AS customer_phone
FROM orders.orders o
LEFT JOIN identity.customers c ON c.id = o.customer_id;

CREATE OR REPLACE VIEW orders.v_order_lines AS
SELECT
    oi.id,
    oi.order_id,
    oi.store_id,
    oi.tenant_id,
    oi.product_id,
    oi.name_snapshot,
    oi.qty,
    oi.unit_price_paise,
    oi.line_total_paise,
    oi.tax_paise,
    oi.price_unit_qty,
    oi.pack_label,
    oi.cost_paise,
    oi.cost_unit_qty,
    oi.created_at
FROM orders.order_items oi;

-- Backward-compatible views in core
CREATE OR REPLACE VIEW core.v_orders AS SELECT * FROM orders.v_orders;
CREATE OR REPLACE VIEW core.v_order_lines AS SELECT * FROM orders.v_order_lines;

-- Step 7: Permissions & Grants
GRANT USAGE, CREATE ON SCHEMA orders TO svc_orders, svc_core, svc_inventory, svc_catalog, svc_procurement, svc_monolith, svc_worker_core, cartpilot_copilot, cartpilot_copilot_owner, cartpilot_app, cp_system, cp_customer, cp_migrator;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA orders TO svc_orders, cartpilot_app, cp_system, cp_migrator, svc_worker_core;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA orders TO svc_orders, cartpilot_app, cp_system, cp_migrator, svc_worker_core;

-- Grant customer role limited insert/select for customer orders transactions
GRANT SELECT, INSERT, UPDATE ON orders.orders, orders.order_items, orders.order_events, orders.order_issues, orders.outbox TO cp_customer;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA orders TO cp_customer;

-- Read grants for published contract views
GRANT SELECT ON orders.v_orders, orders.v_order_lines 
    TO svc_orders, svc_core, svc_inventory, svc_catalog, svc_procurement, svc_monolith, svc_market, svc_copilot, cartpilot_copilot, cartpilot_copilot_owner, cartpilot_app, cp_system, cp_customer;
GRANT SELECT ON core.v_orders, core.v_order_lines 
    TO svc_orders, svc_core, svc_inventory, svc_catalog, svc_procurement, svc_monolith, svc_market, svc_copilot, cartpilot_copilot, cartpilot_copilot_owner, cartpilot_app, cp_system, cp_customer;

-- Allow copilot roles and svc_core to read underlying tables for analytics and dashboard views
GRANT SELECT ON ALL TABLES IN SCHEMA orders TO svc_core, svc_monolith, cartpilot_copilot, cartpilot_copilot_owner;

-- sec functions
GRANT USAGE ON SCHEMA sec TO svc_orders;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sec TO svc_orders;

-- Cross-schema view reads for orders service
GRANT USAGE ON SCHEMA core, identity, catalog, inventory, procurement TO svc_orders;
GRANT SELECT ON identity.v_store_profile, identity.v_public_stores, identity.v_staff_names TO svc_orders;
GRANT SELECT ON identity.customers, identity.customer_addresses TO svc_orders;
GRANT SELECT ON catalog.v_items, catalog.v_store_prices TO svc_orders;
GRANT SELECT ON inventory.v_stock_levels, inventory.v_movements TO svc_orders;

-- Step 8: Configure RLS on Orders Tables
DO $$
DECLARE
    t TEXT;
    ord_tables TEXT[] := ARRAY[
        'orders',
        'order_items',
        'order_events',
        'order_issues',
        'processed_webhooks',
        'outbox'
    ];
BEGIN
    FOREACH t IN ARRAY ord_tables LOOP
        EXECUTE format('ALTER TABLE orders.%I ENABLE ROW LEVEL SECURITY;', t);
        EXECUTE format('ALTER TABLE orders.%I FORCE ROW LEVEL SECURITY;', t);
        EXECUTE format('DROP POLICY IF EXISTS %I_service_isolation ON orders.%I;', t, t);
        EXECUTE format(
            'CREATE POLICY %I_service_isolation ON orders.%I FOR ALL TO svc_orders, svc_monolith, svc_core, cartpilot_app, cp_system, cp_customer USING (true) WITH CHECK (true);',
            t, t
        );
    END LOOP;

    -- Update identity RLS policies to allow svc_orders service reads
    IF EXISTS (SELECT 1 FROM pg_policy WHERE polname = 'customers_service_isolation') THEN
        ALTER POLICY customers_service_isolation ON identity.customers TO svc_identity, svc_monolith, svc_orders;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policy WHERE polname = 'customer_addresses_service_isolation') THEN
        ALTER POLICY customer_addresses_service_isolation ON identity.customer_addresses TO svc_identity, svc_monolith, svc_orders;
    END IF;
END $$;

