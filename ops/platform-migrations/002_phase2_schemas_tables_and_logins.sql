-- =============================================================================
-- Migration: 002_phase2_schemas_tables_and_logins.sql
-- CartPilot Phase 2: Schemas and Logins (Spec 16 §4, §11)
-- 1. Create service schemas: identity, core, market, platform, legacy
-- 2. Move tables from public to service schemas (names unchanged)
-- 3. Create per-schema outbox tables (identity.outbox, market.outbox)
-- 4. Create new read model tables: market.store_directory, market.ratable_orders, platform.event_consumers
-- 5. Create published cross-schema views: identity.v_store_profile, identity.v_public_stores, identity.v_staff_names
-- 6. Attach RLS isolation policies to service roles + svc_monolith
-- 7. Configure search_path, permissions, and security boundaries
-- =============================================================================

-- Step 1: Create Schemas
CREATE SCHEMA IF NOT EXISTS identity;
CREATE SCHEMA IF NOT EXISTS core;
CREATE SCHEMA IF NOT EXISTS market;
CREATE SCHEMA IF NOT EXISTS platform;
CREATE SCHEMA IF NOT EXISTS legacy;

ALTER SCHEMA identity OWNER TO cp_migrator;
ALTER SCHEMA core OWNER TO cp_migrator;
ALTER SCHEMA market OWNER TO cp_migrator;
ALTER SCHEMA platform OWNER TO cp_migrator;
ALTER SCHEMA legacy OWNER TO cp_migrator;

-- Step 2: Helper to safely move tables if present in public
CREATE OR REPLACE FUNCTION pg_temp.move_tbl(p_tbl TEXT, p_schema TEXT) RETURNS VOID AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = p_tbl AND table_type = 'BASE TABLE'
    ) THEN
        EXECUTE format('ALTER TABLE public.%I SET SCHEMA %I;', p_tbl, p_schema);
    END IF;
END;
$$ LANGUAGE plpgsql;

-- Move Identity tables (Spec 16 §4.1)
SELECT pg_temp.move_tbl('tenants', 'identity');
SELECT pg_temp.move_tbl('stores', 'identity');
SELECT pg_temp.move_tbl('memberships', 'identity');
SELECT pg_temp.move_tbl('users', 'identity');
SELECT pg_temp.move_tbl('customers', 'identity');
SELECT pg_temp.move_tbl('customer_addresses', 'identity');
SELECT pg_temp.move_tbl('otp_codes', 'identity');

-- Move Core tables (Spec 16 §4.1)
-- Catalog & SKUs
SELECT pg_temp.move_tbl('products', 'core');
SELECT pg_temp.move_tbl('categories', 'core');
SELECT pg_temp.move_tbl('sku_categories', 'core');
SELECT pg_temp.move_tbl('product_families', 'core');
SELECT pg_temp.move_tbl('sku_counters', 'core');
SELECT pg_temp.move_tbl('tenant_skus', 'core');
SELECT pg_temp.move_tbl('sku_aliases', 'core');
SELECT pg_temp.move_tbl('store_products', 'core');
SELECT pg_temp.move_tbl('price_history', 'core');
SELECT pg_temp.move_tbl('price_changes', 'core');
SELECT pg_temp.move_tbl('import_jobs', 'core');
SELECT pg_temp.move_tbl('import_rows', 'core');

-- Inventory & Stock
SELECT pg_temp.move_tbl('stock_levels', 'core');
SELECT pg_temp.move_tbl('stock_movements', 'core');
SELECT pg_temp.move_tbl('store_chain_heads', 'core');
SELECT pg_temp.move_tbl('reservations', 'core');
SELECT pg_temp.move_tbl('batches', 'core');
SELECT pg_temp.move_tbl('count_sessions', 'core');
SELECT pg_temp.move_tbl('count_lines', 'core');
SELECT pg_temp.move_tbl('reconciliation_runs', 'core');

-- Orders
SELECT pg_temp.move_tbl('orders', 'core');
SELECT pg_temp.move_tbl('order_items', 'core');
SELECT pg_temp.move_tbl('order_events', 'core');
SELECT pg_temp.move_tbl('order_issues', 'core');

-- Counter / POS
SELECT pg_temp.move_tbl('pos_sales', 'core');
SELECT pg_temp.move_tbl('pos_sale_items', 'core');
SELECT pg_temp.move_tbl('pos_returns', 'core');
SELECT pg_temp.move_tbl('pos_return_items', 'core');

-- Procurement
SELECT pg_temp.move_tbl('suppliers', 'core');
SELECT pg_temp.move_tbl('supplier_products', 'core');
SELECT pg_temp.move_tbl('purchase_orders', 'core');
SELECT pg_temp.move_tbl('po_items', 'core');
SELECT pg_temp.move_tbl('goods_receipts', 'core');
SELECT pg_temp.move_tbl('grn_items', 'core');
SELECT pg_temp.move_tbl('supplier_payments', 'core');
SELECT pg_temp.move_tbl('supplier_returns', 'core');

-- Money
SELECT pg_temp.move_tbl('expenses', 'core');
SELECT pg_temp.move_tbl('day_closings', 'core');

-- Ops & Admin
SELECT pg_temp.move_tbl('approval_requests', 'core');
SELECT pg_temp.move_tbl('store_activity', 'core');
SELECT pg_temp.move_tbl('ops_policies', 'core');
SELECT pg_temp.move_tbl('ops_actions', 'core');
SELECT pg_temp.move_tbl('push_subscriptions', 'core');

-- Payments
SELECT pg_temp.move_tbl('processed_webhooks', 'core');

-- Core Outbox (Existing public.outbox moved to core.outbox)
SELECT pg_temp.move_tbl('outbox', 'core');

-- Move Market tables (Spec 16 §4.1)
SELECT pg_temp.move_tbl('listing_search', 'market');
SELECT pg_temp.move_tbl('order_ratings', 'market');

-- Move Copilot tables (Spec 16 §4.1)
SELECT pg_temp.move_tbl('copilot_conversations', 'copilot');
SELECT pg_temp.move_tbl('copilot_messages', 'copilot');

-- Move Platform tables (Spec 16 §4.1)
SELECT pg_temp.move_tbl('worker_heartbeats', 'platform');

-- Step 3: Create Per-Schema Outbox Tables (Spec 16 §5.1)
CREATE TABLE IF NOT EXISTS identity.outbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id TEXT NOT NULL,
    store_id TEXT,
    event_type TEXT NOT NULL,
    event_version INT NOT NULL DEFAULT 1,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    processed_at TIMESTAMPTZ,
    retry_count INT NOT NULL DEFAULT 0,
    last_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_identity_outbox_unprocessed
    ON identity.outbox (processed_at) WHERE processed_at IS NULL;
ALTER TABLE identity.outbox OWNER TO cp_migrator;

CREATE TABLE IF NOT EXISTS market.outbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id TEXT NOT NULL,
    store_id TEXT,
    event_type TEXT NOT NULL,
    event_version INT NOT NULL DEFAULT 1,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    processed_at TIMESTAMPTZ,
    retry_count INT NOT NULL DEFAULT 0,
    last_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_market_outbox_unprocessed
    ON market.outbox (processed_at) WHERE processed_at IS NULL;
ALTER TABLE identity.outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.outbox FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS outbox_isolation ON identity.outbox;
CREATE POLICY outbox_isolation ON identity.outbox FOR ALL TO cartpilot_app, svc_monolith, svc_identity, cp_system
    USING (tenant_id = (SELECT sec.ctx_tenant()) OR current_user = 'cp_system')
    WITH CHECK (tenant_id = (SELECT sec.ctx_tenant()) OR current_user = 'cp_system');

ALTER TABLE market.outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE market.outbox FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS outbox_isolation ON market.outbox;
CREATE POLICY outbox_isolation ON market.outbox FOR ALL TO cartpilot_app, svc_monolith, svc_market, cp_system
    USING (tenant_id = (SELECT sec.ctx_tenant()) OR current_user = 'cp_system')
    WITH CHECK (tenant_id = (SELECT sec.ctx_tenant()) OR current_user = 'cp_system');

-- Create New Read Model Tables (Spec 16 §4.1)
CREATE TABLE IF NOT EXISTS market.store_directory (
    store_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    phone TEXT,
    address_line TEXT,
    city TEXT,
    state TEXT,
    pincode TEXT,
    lat NUMERIC(9,6),
    lng NUMERIC(9,6),
    status TEXT NOT NULL DEFAULT 'active',
    settings JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_store_directory_slug ON market.store_directory (slug);
ALTER TABLE market.store_directory OWNER TO cp_migrator;
ALTER TABLE market.store_directory ENABLE ROW LEVEL SECURITY;
ALTER TABLE market.store_directory FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS store_directory_isolation ON market.store_directory;
CREATE POLICY store_directory_isolation ON market.store_directory FOR ALL TO cartpilot_app, svc_monolith, svc_market, cp_system
    USING (true)
    WITH CHECK (tenant_id = (SELECT sec.ctx_tenant()) OR current_user = 'cp_system');

CREATE TABLE IF NOT EXISTS market.ratable_orders (
    order_id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL,
    store_id TEXT NOT NULL,
    completed_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ratable_orders_cust ON market.ratable_orders (customer_id);
ALTER TABLE market.ratable_orders OWNER TO cp_migrator;

CREATE TABLE IF NOT EXISTS platform.event_consumers (
    consumer TEXT NOT NULL,
    event_id TEXT NOT NULL,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (consumer, event_id)
);
ALTER TABLE platform.event_consumers OWNER TO cp_migrator;

-- Step 4: Published Cross-Schema Views (Spec 16 §3.3 & §4.1)
CREATE OR REPLACE VIEW identity.v_store_profile AS
SELECT
    id,
    tenant_id,
    slug,
    name,
    phone,
    address_line,
    city,
    state,
    pincode,
    lat,
    lng,
    status,
    settings,
    created_at,
    updated_at
FROM identity.stores;
ALTER VIEW identity.v_store_profile OWNER TO cp_migrator;

CREATE OR REPLACE VIEW identity.v_public_stores AS
SELECT
    id,
    tenant_id,
    slug,
    name,
    phone,
    address_line,
    city,
    state,
    pincode,
    lat,
    lng,
    status,
    settings
FROM identity.stores
WHERE status = 'active';
ALTER VIEW identity.v_public_stores OWNER TO cp_migrator;

CREATE OR REPLACE VIEW identity.v_staff_names AS
SELECT
    id,
    name,
    email,
    phone
FROM identity.users;
ALTER VIEW identity.v_staff_names OWNER TO cp_migrator;

-- Step 5: Update/Add RLS Isolation Policies on Moved Tables
-- Attach isolation policies to service roles + svc_monolith
DO $$
DECLARE
    r RECORD;
    expr TEXT;
BEGIN
    FOR r IN
        SELECT
            n.nspname AS schema_name,
            c.relname AS tbl_name,
            EXISTS (
                SELECT 1 FROM information_schema.columns col
                WHERE col.table_schema = n.nspname AND col.table_name = c.relname AND col.column_name = 'store_id'
            ) AS has_store
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN ('identity', 'core', 'market')
          AND c.relkind = 'r'
          AND c.relrowsecurity = true
          AND EXISTS (
              SELECT 1 FROM information_schema.columns col
              WHERE col.table_schema = n.nspname AND col.table_name = c.relname AND col.column_name = 'tenant_id'
          )
    LOOP
        IF r.tbl_name = 'stores' THEN
            expr := '(tenant_id = (SELECT sec.ctx_tenant())) AND (((SELECT sec.ctx_store()) IS NULL) OR (id = (SELECT sec.ctx_store())))';
        ELSIF r.has_store THEN
            expr := '(tenant_id = (SELECT sec.ctx_tenant())) AND (((SELECT sec.ctx_store()) IS NULL) OR (store_id IS NULL) OR (store_id = (SELECT sec.ctx_store())))';
        ELSE
            expr := 'tenant_id = (SELECT sec.ctx_tenant())';
        END IF;

        -- Recreate app policy including new service roles and svc_monolith
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I;', r.tbl_name || '_app_isolation', r.schema_name, r.tbl_name);
        EXECUTE format(
            'CREATE POLICY %I ON %I.%I FOR ALL TO cartpilot_app, svc_monolith, svc_core, svc_identity, svc_market, svc_worker_core, svc_worker_market USING (%s) WITH CHECK (%s);',
            r.tbl_name || '_app_isolation', r.schema_name, r.tbl_name, expr, expr
        );
    END LOOP;
END;
$$;

-- Step 6: Grants & Search Paths for Roles (Spec 16 §3.3 & §4.1)

-- 6.1 svc_monolith (Transitional login with wide search path)
ALTER ROLE svc_monolith SET search_path = core, identity, market, copilot, platform, sec, public;
GRANT USAGE ON SCHEMA core, identity, market, copilot, platform, sec, public TO svc_monolith;
GRANT ALL ON ALL TABLES IN SCHEMA core, identity, market, copilot, platform, public TO svc_monolith;
GRANT ALL ON ALL SEQUENCES IN SCHEMA core, identity, market, copilot, platform, public TO svc_monolith;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sec, public TO svc_monolith;

-- svc_monolith cannot write legacy.* (Spec 16 §11 Acceptance)
GRANT USAGE ON SCHEMA legacy TO svc_monolith;
GRANT SELECT ON ALL TABLES IN SCHEMA legacy TO svc_monolith;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA legacy FROM svc_monolith;

-- svc_monolith cannot read sec.context_keys (Spec 16 §11 Acceptance)
REVOKE ALL ON TABLE sec.context_keys FROM svc_monolith;

-- 6.2 svc_identity
ALTER ROLE svc_identity SET search_path = identity, sec, public;
GRANT USAGE ON SCHEMA identity, sec, platform, public TO svc_identity;
GRANT ALL ON ALL TABLES IN SCHEMA identity TO svc_identity;
GRANT ALL ON ALL SEQUENCES IN SCHEMA identity TO svc_identity;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sec TO svc_identity;
REVOKE ALL ON TABLE sec.context_keys FROM svc_identity;

-- 6.3 svc_core
ALTER ROLE svc_core SET search_path = core, sec, public;
GRANT USAGE ON SCHEMA core, identity, sec, platform, public TO svc_core;
GRANT ALL ON ALL TABLES IN SCHEMA core TO svc_core;
GRANT ALL ON ALL SEQUENCES IN SCHEMA core TO svc_core;
GRANT SELECT ON identity.v_store_profile, identity.v_public_stores, identity.v_staff_names TO svc_core;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sec TO svc_core;

-- 6.4 svc_market
ALTER ROLE svc_market SET search_path = market, sec, public;
GRANT USAGE ON SCHEMA market, identity, sec, platform, public TO svc_market;
GRANT ALL ON ALL TABLES IN SCHEMA market TO svc_market;
GRANT ALL ON ALL SEQUENCES IN SCHEMA market TO svc_market;
GRANT SELECT ON identity.v_public_stores TO svc_market;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sec TO svc_market;

-- 6.5 svc_copilot
ALTER ROLE svc_copilot SET search_path = copilot, sec, public;
GRANT USAGE ON SCHEMA copilot, sec, platform, public TO svc_copilot;
GRANT ALL ON copilot.copilot_conversations, copilot.copilot_messages TO svc_copilot;
GRANT SELECT ON ALL TABLES IN SCHEMA copilot TO svc_copilot;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sec TO svc_copilot;

-- 6.6 svc_worker_core & svc_worker_market
ALTER ROLE svc_worker_core SET search_path = core, sec, public;
GRANT USAGE ON SCHEMA core, identity, sec, platform, public TO svc_worker_core;
GRANT ALL ON ALL TABLES IN SCHEMA core, platform TO svc_worker_core;
GRANT ALL ON ALL SEQUENCES IN SCHEMA core, platform TO svc_worker_core;
GRANT SELECT ON identity.v_store_profile, identity.v_public_stores, identity.v_staff_names TO svc_worker_core;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sec TO svc_worker_core;

ALTER ROLE svc_worker_market SET search_path = market, sec, public;
GRANT USAGE ON SCHEMA market, identity, sec, platform, public TO svc_worker_market;
GRANT ALL ON ALL TABLES IN SCHEMA market, platform TO svc_worker_market;
GRANT ALL ON ALL SEQUENCES IN SCHEMA market, platform TO svc_worker_market;
GRANT SELECT ON identity.v_public_stores TO svc_worker_market;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sec TO svc_worker_market;

-- 6.7 Keep cartpilot_app, cp_system, and copilot owner operational
ALTER ROLE cartpilot_app SET search_path = core, identity, market, copilot, platform, sec, public;
ALTER ROLE cp_system SET search_path = core, identity, market, copilot, platform, sec, public;
GRANT USAGE ON SCHEMA core, identity, market, copilot, platform, sec TO cartpilot_app, cp_system;
GRANT ALL ON ALL TABLES IN SCHEMA core, identity, market, copilot, platform TO cartpilot_app, cp_system;
GRANT ALL ON ALL SEQUENCES IN SCHEMA core, identity, market, copilot, platform TO cartpilot_app, cp_system;

GRANT USAGE ON SCHEMA core, identity, market, copilot, platform, sec TO cartpilot_copilot_owner;
GRANT SELECT ON ALL TABLES IN SCHEMA core, identity, market, copilot, platform TO cartpilot_copilot_owner;

GRANT USAGE ON SCHEMA identity TO cp_customer;
GRANT SELECT, UPDATE ON identity.customers, identity.customer_addresses TO cp_customer;
