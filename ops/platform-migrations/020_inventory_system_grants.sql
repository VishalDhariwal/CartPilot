-- =============================================================================
-- Migration: 020_inventory_system_grants.sql
-- Grant USAGE, DDL/DML, and RLS policies on inventory schema to cp_system & cartpilot_app
-- =============================================================================

ALTER ROLE cartpilot_app SET search_path = inventory, core, identity, market, copilot, platform, sec, public;
ALTER ROLE cp_system SET search_path = inventory, core, identity, market, copilot, platform, sec, public;

GRANT USAGE ON SCHEMA inventory TO cartpilot_app, cp_system;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA inventory TO cartpilot_app, cp_system;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA inventory TO cartpilot_app, cp_system;

GRANT SELECT ON inventory.v_stock_levels, inventory.v_movements TO cartpilot_app, cp_system, svc_core, svc_monolith, svc_inventory;
GRANT SELECT ON core.v_stock_levels, core.v_movements TO cartpilot_app, cp_system, svc_core, svc_monolith, svc_inventory;

ALTER TABLE inventory.reservations ALTER COLUMN expires_at DROP NOT NULL;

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
        'sellable_rules',
        'outbox'
    ];
BEGIN
    FOREACH t IN ARRAY inv_tables LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I_service_isolation ON inventory.%I;', t, t);
        EXECUTE format(
            'CREATE POLICY %I_service_isolation ON inventory.%I FOR ALL TO svc_inventory, svc_monolith, svc_core, cartpilot_app, cp_system USING (true) WITH CHECK (true);',
            t, t
        );
    END LOOP;
END $$;
