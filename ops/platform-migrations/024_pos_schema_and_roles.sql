-- 024_pos_schema_and_roles.sql
-- Spec 17 Track C5: POS Microservice Database Relocation & Role Isolation
-- Relocates 5 POS tables from core to pos schema under dedicated role svc_pos.

-- Step 1: Create Schema pos
CREATE SCHEMA IF NOT EXISTS pos;

-- Step 2: Create Dedicated Role svc_pos
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'svc_pos') THEN
        CREATE ROLE svc_pos WITH 
            LOGIN 
            PASSWORD 'svc_pos_secret_pass'
            NOSUPERUSER 
            NOBYPASSRLS 
            NOCREATEDB 
            NOCREATEROLE;
    END IF;
END $$;

ALTER ROLE svc_pos SET search_path = pos, catalog, inventory, core, identity, platform, sec, public;

-- Step 3: Relocate 5 POS Tables from core to pos
DO $$
DECLARE
    tbl TEXT;
    pos_tables TEXT[] := ARRAY[
        'pos_sales',
        'pos_sale_items',
        'pos_returns',
        'pos_return_items',
        'approval_requests'
    ];
BEGIN
    FOREACH tbl IN ARRAY pos_tables LOOP
        IF EXISTS (
            SELECT 1 FROM information_schema.tables 
            WHERE table_schema = 'core' AND table_name = tbl
        ) THEN
            EXECUTE format('ALTER TABLE core.%I SET SCHEMA pos;', tbl);
        END IF;
    END LOOP;
END $$;

-- Step 4: Create Dedicated Outbox in pos schema
CREATE TABLE IF NOT EXISTS pos.outbox (
    id BIGSERIAL PRIMARY KEY,
    aggregate_type VARCHAR(64) NOT NULL,
    aggregate_id VARCHAR(128) NOT NULL,
    event_type VARCHAR(128) NOT NULL,
    payload JSONB NOT NULL,
    tenant_id VARCHAR(64),
    store_id VARCHAR(64),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    processed_at TIMESTAMPTZ,
    attempts INT NOT NULL DEFAULT 0,
    last_error TEXT
);

CREATE INDEX IF NOT EXISTS idx_pos_outbox_unprocessed 
    ON pos.outbox (id) 
    WHERE processed_at IS NULL;

-- Step 5: Published Contract Views
CREATE OR REPLACE VIEW pos.v_sales AS
SELECT
    id,
    store_id,
    tenant_id,
    client_txn_id,
    total_paise,
    items_total_paise,
    discount_paise,
    round_off_paise,
    payment_mode,
    payment_ref,
    upi_confirmed,
    price_source,
    status,
    needs_review,
    review_reason,
    cashier_user_id,
    order_id,
    sold_at,
    created_at
FROM pos.pos_sales;

CREATE OR REPLACE VIEW pos.v_sale_lines AS
SELECT
    id,
    pos_sale_id,
    store_id,
    tenant_id,
    product_id,
    line_no,
    qty,
    unit_price_paise,
    line_total_paise,
    discount_paise,
    tax_paise,
    cost_paise,
    cost_unit_qty,
    price_unit_qty,
    entered_as,
    requested_amount_paise,
    returned_qty,
    created_at
FROM pos.pos_sale_items;

CREATE OR REPLACE VIEW pos.v_returns AS
SELECT
    id,
    store_id,
    tenant_id,
    pos_sale_id,
    kind,
    reason,
    refund_paise,
    refund_mode,
    restock,
    client_txn_id,
    created_by,
    created_at
FROM pos.pos_returns;

-- Step 6: Backward-Compatible Contract Views in core
CREATE OR REPLACE VIEW core.v_sales AS
SELECT
    id,
    store_id,
    tenant_id,
    client_txn_id,
    total_paise,
    status,
    created_at,
    cashier_user_id
FROM pos.v_sales;

CREATE OR REPLACE VIEW core.v_sale_lines AS
SELECT * FROM pos.v_sale_lines;

CREATE OR REPLACE VIEW core.v_returns AS
SELECT * FROM pos.v_returns;

-- Step 7: Grants & Permissions
GRANT USAGE, CREATE ON SCHEMA pos TO 
    cp_migrator,
    svc_pos, 
    svc_monolith, 
    svc_core, 
    cartpilot_app, 
    cp_system,
    cartpilot_copilot,
    cartpilot_copilot_owner;

GRANT ALL ON ALL TABLES IN SCHEMA pos TO svc_pos, cp_system, svc_monolith, cartpilot_app, cp_migrator;
GRANT ALL ON ALL SEQUENCES IN SCHEMA pos TO svc_pos, cp_system, svc_monolith, cartpilot_app, cp_migrator;
ALTER DEFAULT PRIVILEGES IN SCHEMA pos GRANT ALL TABLES TO svc_pos, cp_system, cp_migrator;
ALTER DEFAULT PRIVILEGES IN SCHEMA pos GRANT ALL SEQUENCES TO svc_pos, cp_system, cp_migrator;

GRANT SELECT ON pos.v_sales, pos.v_sale_lines, pos.v_returns TO 
    svc_core, 
    svc_monolith, 
    cartpilot_app,
    cartpilot_copilot,
    cartpilot_copilot_owner;

GRANT SELECT ON ALL TABLES IN SCHEMA pos TO 
    cartpilot_copilot, 
    cartpilot_copilot_owner;

-- sec functions
GRANT USAGE ON SCHEMA sec TO svc_pos;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sec TO svc_pos;

-- Cross-schema view reads for pos service
GRANT USAGE ON SCHEMA core, identity, catalog, inventory TO svc_pos;
GRANT SELECT ON identity.v_store_profile, identity.v_public_stores, identity.v_staff_names TO svc_pos;
GRANT SELECT ON catalog.v_items, catalog.v_store_prices, catalog.v_price_history TO svc_pos;
GRANT SELECT ON inventory.v_stock_levels, inventory.v_movements TO svc_pos;

-- Step 8: Configure RLS on POS Tables
DO $$
DECLARE
    t TEXT;
    pos_tbls TEXT[] := ARRAY[
        'pos_sales',
        'pos_sale_items',
        'pos_returns',
        'pos_return_items',
        'approval_requests',
        'outbox'
    ];
BEGIN
    FOREACH t IN ARRAY pos_tbls LOOP
        EXECUTE format('ALTER TABLE pos.%I ENABLE ROW LEVEL SECURITY;', t);
        EXECUTE format('ALTER TABLE pos.%I FORCE ROW LEVEL SECURITY;', t);
        EXECUTE format('DROP POLICY IF EXISTS %I_service_isolation ON pos.%I;', t, t);
        EXECUTE format(
            'CREATE POLICY %I_service_isolation ON pos.%I FOR ALL TO svc_pos, svc_monolith, svc_core, cartpilot_app, cp_system USING (true) WITH CHECK (true);',
            t, t
        );
    END LOOP;
END $$;
