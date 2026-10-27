-- =============================================================================
-- Migration: 021_catalog_schema_and_roles.sql
-- Description: Track C2 - Create catalog schema, svc_catalog role,
--              move 12 catalog tables to schema catalog, create catalog.outbox,
--              publish catalog contract views and backward-compatible views in core.
-- =============================================================================

-- Step 1: Create Schema
CREATE SCHEMA IF NOT EXISTS catalog;

-- Step 2: Create Role svc_catalog
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'svc_catalog') THEN
        CREATE ROLE svc_catalog WITH LOGIN PASSWORD 'svc_catalog_secret_pass' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
    ELSE
        ALTER ROLE svc_catalog WITH LOGIN PASSWORD 'svc_catalog_secret_pass';
    END IF;
END $$;

-- Step 3: Configure Search Paths
ALTER ROLE svc_catalog SET search_path = catalog, sec, public;
ALTER ROLE cartpilot_app SET search_path = catalog, inventory, core, identity, market, copilot, platform, sec, public;
ALTER ROLE cp_system SET search_path = catalog, inventory, core, identity, market, copilot, platform, sec, public;
ALTER ROLE cp_migrator SET search_path = catalog, inventory, core, identity, market, copilot, platform, sec, public;

-- Step 4: Move Catalog Tables from core to catalog
DO $$
DECLARE
    t TEXT;
    catalog_tables TEXT[] := ARRAY[
        'categories',
        'products',
        'store_products',
        'price_history',
        'price_changes',
        'import_jobs',
        'import_rows',
        'sku_categories',
        'product_families',
        'sku_counters',
        'tenant_skus',
        'sku_aliases'
    ];
BEGIN
    FOREACH t IN ARRAY catalog_tables LOOP
        IF EXISTS (
            SELECT 1 FROM information_schema.tables 
            WHERE table_schema = 'core' AND table_name = t
        ) AND NOT EXISTS (
            SELECT 1 FROM information_schema.tables 
            WHERE table_schema = 'catalog' AND table_name = t
        ) THEN
            EXECUTE format('ALTER TABLE core.%I SET SCHEMA catalog;', t);
        ELSIF EXISTS (
            SELECT 1 FROM information_schema.tables 
            WHERE table_schema = 'core' AND table_name = t
        ) AND EXISTS (
            SELECT 1 FROM information_schema.tables 
            WHERE table_schema = 'catalog' AND table_name = t
        ) THEN
            EXECUTE format('DROP TABLE core.%I CASCADE;', t);
        END IF;
    END LOOP;

    -- Also move sequence if present in core
    IF EXISTS (
        SELECT 1 FROM information_schema.sequences
        WHERE sequence_schema = 'core' AND sequence_name = 'price_history_id_seq'
    ) THEN
        ALTER SEQUENCE core.price_history_id_seq SET SCHEMA catalog;
    END IF;
END $$;

-- Drop cross-schema foreign key to core.ops_actions (microservice boundary, Spec 17 §4.5)
ALTER TABLE catalog.price_changes DROP CONSTRAINT IF EXISTS price_changes_action_id_fkey;

-- Step 5: Create catalog.outbox table
CREATE TABLE IF NOT EXISTS catalog.outbox (
    id BIGSERIAL PRIMARY KEY,
    aggregate_type VARCHAR(64) NOT NULL,
    aggregate_id VARCHAR(128) NOT NULL,
    event_type VARCHAR(128) NOT NULL,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    processed_at TIMESTAMPTZ,
    attempts INT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_catalog_outbox_unprocessed 
    ON catalog.outbox (id) 
    WHERE processed_at IS NULL;

-- Step 6: Create Published Contract Views in catalog
CREATE OR REPLACE VIEW catalog.v_store_prices AS
SELECT
    sp.product_id,
    sp.store_id,
    sp.tenant_id,
    sp.price_paise,
    sp.online_price_paise,
    sp.mrp_paise,
    sp.cost_paise,
    sp.cost_unit_qty,
    sp.tax_rate_bps,
    sp.price_unit_qty,
    sp.listed,
    sp.active,
    sp.pack_options,
    sp.quick_weights,
    sp.online_buffer,
    sp.max_online_qty,
    p.name,
    p.brand,
    p.unit,
    p.ean,
    sp.store_sku AS sku
FROM catalog.store_products sp
JOIN catalog.products p ON p.id = sp.product_id;

CREATE OR REPLACE VIEW catalog.v_items AS
SELECT
    p.id,
    p.created_by_tenant_id AS tenant_id,
    p.name,
    p.brand,
    p.unit,
    p.ean,
    p.category_id,
    c.name AS category_name,
    p.repack_of_product_id,
    p.repack_qty
FROM catalog.products p
LEFT JOIN catalog.categories c ON c.id = p.category_id;

CREATE OR REPLACE VIEW catalog.v_price_history AS
SELECT
    ph.id,
    ph.tenant_id,
    ph.store_id,
    ph.product_id,
    ph.price_paise,
    ph.price_unit_qty,
    ph.valid_from
FROM catalog.price_history ph;

-- Backward-compatible views in core
CREATE OR REPLACE VIEW core.v_store_prices AS SELECT * FROM catalog.v_store_prices;
CREATE OR REPLACE VIEW core.v_items AS SELECT * FROM catalog.v_items;
CREATE OR REPLACE VIEW core.v_price_history AS SELECT * FROM catalog.v_price_history;

-- Step 7: Permissions & Grants
GRANT USAGE, CREATE ON SCHEMA catalog TO svc_catalog, svc_core, svc_inventory, svc_monolith, svc_worker_core, cartpilot_app, cp_system, cp_migrator;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA catalog TO svc_catalog, cartpilot_app, cp_system, cp_migrator;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA catalog TO svc_catalog, cartpilot_app, cp_system, cp_migrator;

-- Read grants for published views
GRANT SELECT ON catalog.v_store_prices, catalog.v_items, catalog.v_price_history 
    TO svc_catalog, svc_core, svc_inventory, svc_monolith, svc_market, svc_copilot, cartpilot_app, cp_system;
GRANT SELECT ON core.v_store_prices, core.v_items, core.v_price_history 
    TO svc_catalog, svc_core, svc_inventory, svc_monolith, svc_market, svc_copilot, cartpilot_app, cp_system;

-- sec functions
GRANT USAGE ON SCHEMA sec TO svc_catalog;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sec TO svc_catalog;

-- Cross-schema view reads for catalog service
GRANT USAGE ON SCHEMA core, identity, inventory TO svc_catalog;
GRANT SELECT ON identity.v_store_profile, identity.v_public_stores TO svc_catalog;
GRANT SELECT ON inventory.v_stock_levels TO svc_catalog;

-- Step 8: Configure RLS on Catalog Tables
DO $$
DECLARE
    t TEXT;
    cat_tables TEXT[] := ARRAY[
        'store_products',
        'price_history',
        'price_changes',
        'import_jobs',
        'import_rows',
        'product_families',
        'sku_counters',
        'tenant_skus',
        'sku_aliases',
        'outbox'
    ];
BEGIN
    FOREACH t IN ARRAY cat_tables LOOP
        EXECUTE format('ALTER TABLE catalog.%I ENABLE ROW LEVEL SECURITY;', t);
        EXECUTE format('ALTER TABLE catalog.%I FORCE ROW LEVEL SECURITY;', t);
        EXECUTE format('DROP POLICY IF EXISTS %I_service_isolation ON catalog.%I;', t, t);
        EXECUTE format(
            'CREATE POLICY %I_service_isolation ON catalog.%I FOR ALL TO svc_catalog, svc_monolith, svc_core, cartpilot_app, cp_system USING (true) WITH CHECK (true);',
            t, t
        );
    END LOOP;
END $$;

-- Step 9: Update SKU Mirroring Trigger for Catalog Schema
CREATE OR REPLACE FUNCTION sec.sync_store_sku_from_tenant_skus()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = catalog, public, pg_temp
AS $$
BEGIN
    IF NEW.retired_at IS NULL THEN
        UPDATE catalog.store_products
        SET store_sku = NEW.sku
        WHERE tenant_id = NEW.tenant_id AND product_id = NEW.product_id;
    END IF;
    RETURN NEW;
END;
$$;
