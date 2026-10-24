-- Migration 018: Add RLS policies for cartpilot_copilot_owner
--
-- Migration 015 replaced all public table RLS policies with policies targeted
-- specifically TO cartpilot_app and TO cp_system.
-- Because cartpilot_copilot_owner (which owns all copilot.* views) was not granted
-- SELECT policies on tenant-isolated tables, all copilot views returned 0 rows.
--
-- This migration grants SELECT policies to cartpilot_copilot_owner on all
-- tenant-isolated public tables using app.tenant_id and app.store_id.

DO $$
DECLARE
    r record;
    copilot_expr text;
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
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', r.tbl || '_copilot_isolation', r.tbl);

        IF r.tbl = 'stores' THEN
            copilot_expr := $expr$tenant_id = current_setting('app.tenant_id', true) AND (NULLIF(current_setting('app.store_id', true), '') IS NULL OR id = current_setting('app.store_id', true))$expr$;
        ELSIF r.has_store THEN
            copilot_expr := $expr$tenant_id = current_setting('app.tenant_id', true) AND (NULLIF(current_setting('app.store_id', true), '') IS NULL OR store_id IS NULL OR store_id = current_setting('app.store_id', true))$expr$;
        ELSE
            copilot_expr := $expr$tenant_id = current_setting('app.tenant_id', true)$expr$;
        END IF;

        EXECUTE format(
            'CREATE POLICY %I ON public.%I FOR SELECT TO cartpilot_copilot_owner USING (%s);',
            r.tbl || '_copilot_isolation', r.tbl, copilot_expr
        );
    END LOOP;
END
$$;
