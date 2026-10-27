-- =============================================================================
-- Migration: 022_procurement_schema_and_roles.sql
-- Description: Track C3 - Create procurement schema, svc_procurement role,
--              move 8 procurement tables to schema procurement, create procurement.outbox,
--              publish procurement contract views and backward-compatible views in core.
-- =============================================================================

-- Step 1: Create Schema
CREATE SCHEMA IF NOT EXISTS procurement;

-- Step 2: Create Role svc_procurement
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'svc_procurement') THEN
        CREATE ROLE svc_procurement WITH LOGIN PASSWORD 'svc_procurement_secret_pass' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
    ELSE
        ALTER ROLE svc_procurement WITH LOGIN PASSWORD 'svc_procurement_secret_pass';
    END IF;
END $$;

-- Step 3: Configure Search Paths
ALTER ROLE svc_procurement SET search_path = procurement, sec, public;
ALTER ROLE cartpilot_app SET search_path = procurement, catalog, inventory, core, identity, market, copilot, platform, sec, public;
ALTER ROLE cp_system SET search_path = procurement, catalog, inventory, core, identity, market, copilot, platform, sec, public;
ALTER ROLE cp_migrator SET search_path = procurement, catalog, inventory, core, identity, market, copilot, platform, sec, public;

-- Step 4: Move Procurement Tables from core to procurement
DO $$
DECLARE
    t TEXT;
    procurement_tables TEXT[] := ARRAY[
        'suppliers',
        'supplier_products',
        'purchase_orders',
        'po_items',
        'goods_receipts',
        'grn_items',
        'supplier_payments',
        'supplier_returns'
    ];
BEGIN
    FOREACH t IN ARRAY procurement_tables LOOP
        IF EXISTS (
            SELECT 1 FROM information_schema.tables 
            WHERE table_schema = 'core' AND table_name = t
        ) AND NOT EXISTS (
            SELECT 1 FROM information_schema.tables 
            WHERE table_schema = 'procurement' AND table_name = t
        ) THEN
            EXECUTE format('ALTER TABLE core.%I SET SCHEMA procurement;', t);
        ELSIF EXISTS (
            SELECT 1 FROM information_schema.tables 
            WHERE table_schema = 'core' AND table_name = t
        ) AND EXISTS (
            SELECT 1 FROM information_schema.tables 
            WHERE table_schema = 'procurement' AND table_name = t
        ) THEN
            EXECUTE format('DROP TABLE core.%I CASCADE;', t);
        END IF;
    END LOOP;
END $$;

-- Step 5: Create procurement.outbox table
CREATE TABLE IF NOT EXISTS procurement.outbox (
    id BIGSERIAL PRIMARY KEY,
    aggregate_type VARCHAR(64) NOT NULL,
    aggregate_id VARCHAR(128) NOT NULL,
    event_type VARCHAR(128) NOT NULL,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    processed_at TIMESTAMPTZ,
    attempts INT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_procurement_outbox_unprocessed 
    ON procurement.outbox (id) 
    WHERE processed_at IS NULL;

-- Step 6: Create Published Contract Views in procurement
DROP VIEW IF EXISTS core.v_receipts CASCADE;
DROP VIEW IF EXISTS core.v_supplier_dues CASCADE;
DROP VIEW IF EXISTS procurement.v_receipts CASCADE;
DROP VIEW IF EXISTS procurement.v_supplier_dues CASCADE;

CREATE OR REPLACE VIEW procurement.v_receipts AS
SELECT
    gr.id,
    gr.store_id,
    gr.tenant_id,
    gr.po_id,
    gr.grn_number,
    gr.supplier_invoice_no,
    gr.received_at,
    gr.received_by_user_id,
    gr.created_at,
    s.id AS supplier_id,
    s.name AS supplier_name
FROM procurement.goods_receipts gr
LEFT JOIN procurement.purchase_orders po ON po.id = gr.po_id
LEFT JOIN procurement.suppliers s ON s.id = po.supplier_id;

CREATE OR REPLACE VIEW procurement.v_supplier_dues AS
SELECT
    s.id AS supplier_id,
    s.tenant_id,
    po.store_id,
    s.name AS supplier_name,
    s.phone,
    s.payment_terms_days,
    COALESCE(
        SUM(ROUND((gi.received_qty::numeric * gi.unit_cost_paise::numeric) / COALESCE(NULLIF(gi.cost_unit_qty, 0), 1))),
        0
    )::bigint AS total_received_paise,
    COALESCE(
        (SELECT SUM(sp.amount_paise) FROM procurement.supplier_payments sp WHERE sp.store_id = po.store_id AND sp.supplier_id = s.id AND sp.deleted_at IS NULL),
        0
    )::bigint AS total_paid_paise,
    COALESCE(
        (SELECT SUM(sr.value_paise) FROM procurement.supplier_returns sr WHERE sr.store_id = po.store_id AND sr.supplier_id = s.id),
        0
    )::bigint AS total_returned_paise,
    (
        COALESCE(
            SUM(ROUND((gi.received_qty::numeric * gi.unit_cost_paise::numeric) / COALESCE(NULLIF(gi.cost_unit_qty, 0), 1))),
            0
        )::bigint
        - COALESCE(
            (SELECT SUM(sp.amount_paise) FROM procurement.supplier_payments sp WHERE sp.store_id = po.store_id AND sp.supplier_id = s.id AND sp.deleted_at IS NULL),
            0
        )::bigint
        - COALESCE(
            (SELECT SUM(sr.value_paise) FROM procurement.supplier_returns sr WHERE sr.store_id = po.store_id AND sr.supplier_id = s.id),
            0
        )::bigint
    ) AS due_paise,
    MIN(gr.received_at) FILTER (WHERE gi.id IS NOT NULL) AS oldest_grn_date
FROM procurement.suppliers s
LEFT JOIN procurement.purchase_orders po ON po.supplier_id = s.id
LEFT JOIN procurement.goods_receipts gr ON gr.po_id = po.id AND gr.store_id = po.store_id
LEFT JOIN procurement.grn_items gi ON gi.grn_id = gr.id
WHERE s.active = true
GROUP BY s.id, s.tenant_id, po.store_id, s.name, s.phone, s.payment_terms_days;

-- Backward-compatible views in core
CREATE OR REPLACE VIEW core.v_receipts AS SELECT * FROM procurement.v_receipts;
CREATE OR REPLACE VIEW core.v_supplier_dues AS SELECT * FROM procurement.v_supplier_dues;

-- Step 7: Permissions & Grants
GRANT USAGE, CREATE ON SCHEMA procurement TO svc_procurement, svc_core, svc_inventory, svc_catalog, svc_monolith, svc_worker_core, cartpilot_app, cp_system, cp_migrator;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA procurement TO svc_procurement, cartpilot_app, cp_system, cp_migrator, svc_worker_core;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA procurement TO svc_procurement, cartpilot_app, cp_system, cp_migrator, svc_worker_core;

-- Read grants for published contract views
GRANT SELECT ON procurement.v_receipts, procurement.v_supplier_dues 
    TO svc_procurement, svc_core, svc_inventory, svc_catalog, svc_monolith, svc_market, svc_copilot, cartpilot_app, cp_system;
GRANT SELECT ON core.v_receipts, core.v_supplier_dues 
    TO svc_procurement, svc_core, svc_inventory, svc_catalog, svc_monolith, svc_market, svc_copilot, cartpilot_app, cp_system;

-- sec functions
GRANT USAGE ON SCHEMA sec TO svc_procurement;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sec TO svc_procurement;

-- Cross-schema view reads for procurement service
GRANT USAGE ON SCHEMA core, identity, catalog, inventory TO svc_procurement;
GRANT SELECT ON identity.v_store_profile, identity.v_public_stores TO svc_procurement;
GRANT SELECT ON catalog.v_items, catalog.v_store_prices TO svc_procurement;
GRANT SELECT ON inventory.v_stock_levels, inventory.v_movements, inventory.batches TO svc_procurement;
GRANT SELECT ON core.ops_actions TO svc_procurement;

-- Step 8: Configure RLS on Procurement Tables
DO $$
DECLARE
    t TEXT;
    proc_tables TEXT[] := ARRAY[
        'suppliers',
        'supplier_products',
        'purchase_orders',
        'po_items',
        'goods_receipts',
        'grn_items',
        'supplier_payments',
        'supplier_returns',
        'outbox'
    ];
BEGIN
    FOREACH t IN ARRAY proc_tables LOOP
        EXECUTE format('ALTER TABLE procurement.%I ENABLE ROW LEVEL SECURITY;', t);
        EXECUTE format('ALTER TABLE procurement.%I FORCE ROW LEVEL SECURITY;', t);
        EXECUTE format('DROP POLICY IF EXISTS %I_service_isolation ON procurement.%I;', t, t);
        EXECUTE format(
            'CREATE POLICY %I_service_isolation ON procurement.%I FOR ALL TO svc_procurement, svc_monolith, svc_core, cartpilot_app, cp_system USING (true) WITH CHECK (true);',
            t, t
        );
    END LOOP;
END $$;
