-- Migration 007: per-store row isolation + forced RLS
--
-- Before: RLS isolated tenants (businesses) only. A staff member scoped to one store could, at the
-- database level, read every other store of the same business.
-- After:  every tenant table that has a store_id column is also filtered by app.store_id, which the
-- API sets for every /api/stores/{store_id}/... request (core/db.py transaction(store_id=...)).
--
-- Rules (same expression for USING and WITH CHECK, so rows can't be written into another store):
--   app.bypass_rls = 'on'                        -> system jobs / public read models only
--   tenant_id = app.tenant_id                    -> required otherwise
--   AND ( app.store_id not set                   -> tenant-level requests (owner listing stores, signup)
--         OR store_id IS NULL                    -> tenant-wide rows (e.g. owner memberships)
--         OR store_id = app.store_id )           -> the one store this request is about
--
-- Customer accounts (customers, otp_codes) stay platform-wide on purpose: one shopper account works
-- across all stores. Shoppers never get a tenant/store scope; their endpoints filter by customer_id.

DO $$
DECLARE
    r record;
    pol record;
    tenant_expr text := 'current_setting(''app.bypass_rls'', true) = ''on'' OR tenant_id = current_setting(''app.tenant_id'', true)';
    store_expr  text := 'current_setting(''app.bypass_rls'', true) = ''on'' OR (tenant_id = current_setting(''app.tenant_id'', true) AND (COALESCE(current_setting(''app.store_id'', true), '''') = '''' OR store_id IS NULL OR store_id = current_setting(''app.store_id'', true)))';
    stores_expr text := 'current_setting(''app.bypass_rls'', true) = ''on'' OR (tenant_id = current_setting(''app.tenant_id'', true) AND (COALESCE(current_setting(''app.store_id'', true), '''') = '''' OR id = current_setting(''app.store_id'', true)))';
    expr text;
BEGIN
    FOR r IN
        SELECT c.relname AS tbl,
               EXISTS (
                   SELECT 1 FROM information_schema.columns col
                   WHERE col.table_schema = 'public' AND col.table_name = c.relname AND col.column_name = 'store_id'
               ) AS has_store
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind = 'r'
          AND c.relrowsecurity = true
          AND EXISTS (
              SELECT 1 FROM information_schema.columns col
              WHERE col.table_schema = 'public' AND col.table_name = c.relname AND col.column_name = 'tenant_id'
          )
    LOOP
        FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = r.tbl LOOP
            EXECUTE format('DROP POLICY %I ON %I;', pol.policyname, r.tbl);
        END LOOP;

        IF r.tbl = 'stores' THEN
            expr := stores_expr;
        ELSIF r.has_store THEN
            expr := store_expr;
        ELSE
            expr := tenant_expr;
        END IF;

        EXECUTE format(
            'CREATE POLICY %I ON %I AS PERMISSIVE FOR ALL USING (%s) WITH CHECK (%s);',
            r.tbl || '_isolation', r.tbl, expr, expr
        );
        -- Apply RLS even when the app connects as the table owner (superusers still bypass;
        -- the API warns at startup if it is connected as one).
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', r.tbl);
    END LOOP;
END
$$;

ALTER TABLE tenants FORCE ROW LEVEL SECURITY;

-- The stock ledger is append-only (invariant I8): the app role may insert and read, never rewrite history.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'cartpilot_app') THEN
        REVOKE UPDATE, DELETE, TRUNCATE ON stock_movements FROM cartpilot_app;
        REVOKE UPDATE, DELETE, TRUNCATE ON order_events FROM cartpilot_app;
    END IF;
END
$$;
