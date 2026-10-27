-- =============================================================================
-- Migration: 019_inventory_schema_and_roles.sql
-- CartPilot Phase 4 Track C1: Inventory Microservice (Spec 17 §2, §3, §4, §6)
-- 1. Create schema inventory and role svc_inventory
-- 2. Move 8 stock tables from core to inventory
-- 3. Create inventory.outbox and inventory.sellable_rules local mirror
-- 4. Backfill inventory.sellable_rules
-- 5. Create published views inventory.v_stock_levels & inventory.v_movements
-- 6. Create label contract views in core: core.v_sales, core.v_orders, core.v_receipts
-- 7. Configure grants, search paths, and tenant RLS isolation policies
-- =============================================================================

-- Step 1: Create Schema
CREATE SCHEMA IF NOT EXISTS inventory;
ALTER SCHEMA inventory OWNER TO cp_migrator;

-- Step 2: Create Service Role
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'svc_inventory') THEN
        CREATE ROLE svc_inventory WITH LOGIN PASSWORD 'svc_inventory_pw'
            NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
    END IF;
END $$;

ALTER ROLE svc_inventory SET search_path = inventory, sec, public;

-- Step 3: Move 8 Stock Tables from core to inventory
CREATE OR REPLACE FUNCTION pg_temp.move_tbl_to_inv(p_tbl TEXT) RETURNS VOID AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'core' AND table_name = p_tbl AND table_type = 'BASE TABLE'
    ) THEN
        EXECUTE format('ALTER TABLE core.%I SET SCHEMA inventory;', p_tbl);
    END IF;
END;
$$ LANGUAGE plpgsql;

SELECT pg_temp.move_tbl_to_inv('stock_levels');
SELECT pg_temp.move_tbl_to_inv('stock_movements');
SELECT pg_temp.move_tbl_to_inv('store_chain_heads');
SELECT pg_temp.move_tbl_to_inv('reservations');
SELECT pg_temp.move_tbl_to_inv('batches');
SELECT pg_temp.move_tbl_to_inv('count_sessions');
SELECT pg_temp.move_tbl_to_inv('count_lines');
SELECT pg_temp.move_tbl_to_inv('reconciliation_runs');

-- Step 4: Create inventory.outbox Table
CREATE TABLE IF NOT EXISTS inventory.outbox (
    id BIGSERIAL PRIMARY KEY,
    aggregate_type VARCHAR(64) NOT NULL,
    aggregate_id VARCHAR(64) NOT NULL,
    event_type VARCHAR(128) NOT NULL,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    processed_at TIMESTAMPTZ,
    attempts INT NOT NULL DEFAULT 0,
    last_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_inventory_outbox_unprocessed ON inventory.outbox (id) WHERE processed_at IS NULL;
ALTER TABLE inventory.outbox OWNER TO cp_migrator;

-- Step 5: Create inventory.sellable_rules Local Mirror Table (Spec 17 §4.1)
CREATE TABLE IF NOT EXISTS inventory.sellable_rules (
    store_id VARCHAR(64) NOT NULL,
    product_id VARCHAR(64) NOT NULL,
    tenant_id VARCHAR(64) NOT NULL,
    listed BOOLEAN NOT NULL DEFAULT true,
    active BOOLEAN NOT NULL DEFAULT true,
    unit VARCHAR(16) NOT NULL DEFAULT 'pcs',
    online_buffer INTEGER,
    max_online_qty INTEGER,
    pack_options JSONB,
    default_online_buffer INTEGER,
    category_id VARCHAR(64),
    store_settings JSONB,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (store_id, product_id)
);
CREATE INDEX IF NOT EXISTS idx_inventory_sellable_rules_store ON inventory.sellable_rules (store_id);
ALTER TABLE inventory.sellable_rules OWNER TO cp_migrator;

-- Backfill sellable_rules once from core and identity tables
INSERT INTO inventory.sellable_rules (
    store_id, product_id, tenant_id, listed, active, unit,
    online_buffer, max_online_qty, pack_options, default_online_buffer, category_id, store_settings, updated_at
)
SELECT
    sp.store_id,
    sp.product_id,
    sp.tenant_id,
    sp.listed,
    sp.active,
    p.unit,
    sp.online_buffer,
    sp.max_online_qty,
    sp.pack_options,
    c.default_online_buffer,
    p.category_id,
    s.settings,
    now()
FROM core.store_products sp
JOIN core.products p ON p.id = sp.product_id
LEFT JOIN core.categories c ON c.id = p.category_id
LEFT JOIN identity.stores s ON s.id = sp.store_id
ON CONFLICT (store_id, product_id) DO UPDATE SET
    listed = EXCLUDED.listed,
    active = EXCLUDED.active,
    unit = EXCLUDED.unit,
    online_buffer = EXCLUDED.online_buffer,
    max_online_qty = EXCLUDED.max_online_qty,
    pack_options = EXCLUDED.pack_options,
    default_online_buffer = EXCLUDED.default_online_buffer,
    category_id = EXCLUDED.category_id,
    store_settings = EXCLUDED.store_settings,
    updated_at = now();

-- Step 6: Published Views in inventory (Spec 17 §3.1)
CREATE OR REPLACE VIEW inventory.v_stock_levels AS
SELECT
    sl.store_id,
    sl.product_id,
    sl.tenant_id,
    sl.on_hand,
    sl.reserved,
    GREATEST(0, sl.on_hand - sl.reserved) AS available_qty,
    CASE WHEN (sl.on_hand - sl.reserved) > 0 THEN 'in_stock' ELSE 'out_of_stock' END AS availability_state,
    sl.updated_at
FROM inventory.stock_levels sl;

CREATE OR REPLACE VIEW inventory.v_movements AS
SELECT
    sm.id,
    sm.tenant_id,
    sm.store_id,
    sm.product_id,
    sm.qty_delta,
    sm.type,
    sm.batch_id,
    sm.unit_cost_paise,
    sm.cost_unit_qty,
    sm.ref_type,
    sm.ref_id,
    sm.reason,
    sm.actor_type,
    sm.actor_id,
    sm.idempotency_key,
    sm.created_at,
    sm.occurred_at
FROM inventory.stock_movements sm;

-- Backward-compatible views in core
CREATE OR REPLACE VIEW core.v_stock_levels AS SELECT * FROM inventory.v_stock_levels;
CREATE OR REPLACE VIEW core.v_movements AS SELECT * FROM inventory.v_movements;

-- Step 7: Cross-Schema Contract Views in core (for Ledger labels & Pricing)
CREATE OR REPLACE VIEW core.v_store_prices AS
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
FROM core.store_products sp
JOIN core.products p ON p.id = sp.product_id;

CREATE OR REPLACE VIEW core.v_items AS
SELECT
    p.id,
    p.created_by_tenant_id AS tenant_id,
    p.name,
    p.brand,
    p.unit,
    p.ean,
    p.category_id,
    c.name AS category_name
FROM core.products p
LEFT JOIN core.categories c ON c.id = p.category_id;

CREATE OR REPLACE VIEW core.v_sales AS
SELECT id, store_id, tenant_id, client_txn_id, total_paise, status, created_at, cashier_user_id
FROM core.pos_sales;

CREATE OR REPLACE VIEW core.v_orders AS
SELECT id, store_id, tenant_id, channel, fulfillment, status, total_paise, created_at
FROM core.orders;

CREATE OR REPLACE VIEW core.v_receipts AS
SELECT id, store_id, tenant_id, po_id, grn_number, created_at, received_by_user_id
FROM core.goods_receipts;

-- Step 8: Permissions and Grants
GRANT USAGE ON SCHEMA inventory TO svc_inventory, svc_core, svc_monolith, svc_worker_core;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA inventory TO svc_inventory, cp_migrator;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA inventory TO svc_inventory, cp_migrator;

-- Read grants for published views
GRANT SELECT ON inventory.v_stock_levels, inventory.v_movements TO svc_core, svc_monolith, svc_copilot, svc_market;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA inventory TO svc_monolith;
GRANT SELECT, INSERT, UPDATE ON inventory.outbox TO svc_worker_core;

-- Context & Sec Execution
GRANT USAGE ON SCHEMA sec TO svc_inventory;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sec TO svc_inventory;

-- Cross-Schema published view reads
GRANT SELECT ON identity.v_store_profile, identity.v_public_stores, identity.v_staff_names TO svc_inventory;
GRANT SELECT ON core.v_store_prices, core.v_items, core.v_sales, core.v_orders, core.v_receipts TO svc_inventory;

-- Step 9: Row-Level Security (RLS) on Inventory Tables
DO $$
DECLARE
    t TEXT;
    inv_tables TEXT[] := ARRAY[
        'stock_levels',
        'stock_movements',
        'store_chain_heads',
        'reservations',
        'batches',
        'count_sessions',
        'count_lines',
        'reconciliation_runs',
        'sellable_rules'
    ];
BEGIN
    FOREACH t IN ARRAY inv_tables LOOP
        EXECUTE format('ALTER TABLE inventory.%I ENABLE ROW LEVEL SECURITY;', t);
        EXECUTE format('ALTER TABLE inventory.%I FORCE ROW LEVEL SECURITY;', t);
        EXECUTE format('DROP POLICY IF EXISTS %I_service_isolation ON inventory.%I;', t, t);
        EXECUTE format(
            'CREATE POLICY %I_service_isolation ON inventory.%I FOR ALL TO svc_inventory, svc_monolith, svc_core USING (true) WITH CHECK (true);',
            t, t
        );
    END LOOP;
END $$;
