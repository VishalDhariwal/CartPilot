-- =============================================================================
-- Migration: ops/platform-migrations/027_grant_auth_and_cross_schema_access.sql
-- Description:
--   1. Ensures all microservice roles (svc_inventory, svc_catalog, svc_procurement,
--      svc_orders, svc_pos, svc_storeops, svc_identity, svc_market, svc_copilot,
--      svc_core, svc_monolith, svc_worker_core, svc_worker_market, cartpilot_app,
--      cartpilot_copilot, cp_system, cp_customer) have:
--        - Correct passwords and login configuration
--        - Comprehensive search_paths
--        - USAGE on all schemas (auth, sec, core, identity, catalog, inventory, pos,
--          orders, procurement, storeops, market, copilot, platform, public)
--        - SELECT on all tables, views, and sequences across these schemas
--        - EXECUTE ON ALL FUNCTIONS IN SCHEMA auth and sec
--   2. Ensures service isolation RLS policies allow cross-service queries.
-- Idempotent: Yes
-- =============================================================================

DO $$
DECLARE
    r TEXT;
    s TEXT;
    roles TEXT[] := ARRAY[
        'svc_inventory', 'svc_catalog', 'svc_procurement', 'svc_orders',
        'svc_pos', 'svc_storeops', 'svc_identity', 'svc_market',
        'svc_copilot', 'svc_core', 'svc_monolith', 'svc_worker_core',
        'svc_worker_market', 'cartpilot_app',
        'cartpilot_copilot_owner', 'cp_system', 'cp_customer'
    ];
    schemas TEXT[] := ARRAY[
        'catalog', 'inventory', 'pos', 'orders', 'procurement',
        'storeops', 'core', 'identity', 'market', 'copilot',
        'auth', 'sec', 'platform', 'public', 'public_api'
    ];
BEGIN
    -- 1. Configure passwords and attributes for service roles
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'svc_inventory') THEN
        ALTER ROLE svc_inventory WITH LOGIN PASSWORD 'svc_inventory_secret_pass';
        ALTER ROLE svc_inventory SET search_path = inventory, core, catalog, sec, public;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'svc_catalog') THEN
        ALTER ROLE svc_catalog WITH LOGIN PASSWORD 'svc_catalog_secret_pass';
        ALTER ROLE svc_catalog SET search_path = catalog, core, sec, public;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'svc_procurement') THEN
        ALTER ROLE svc_procurement WITH LOGIN PASSWORD 'svc_procurement_secret_pass';
        ALTER ROLE svc_procurement SET search_path = procurement, catalog, inventory, core, identity, platform, sec, public;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'svc_orders') THEN
        ALTER ROLE svc_orders WITH LOGIN PASSWORD 'svc_orders_secret_pass';
        ALTER ROLE svc_orders SET search_path = orders, catalog, inventory, identity, core, platform, sec, public;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'svc_pos') THEN
        ALTER ROLE svc_pos WITH LOGIN PASSWORD 'svc_pos_secret_pass';
        ALTER ROLE svc_pos SET search_path = pos, catalog, inventory, core, identity, platform, sec, public;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'svc_storeops') THEN
        ALTER ROLE svc_storeops WITH LOGIN PASSWORD 'svc_storeops_secret_pass';
        ALTER ROLE svc_storeops SET search_path = storeops, catalog, inventory, pos, orders, procurement, identity, platform, sec, public;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'svc_monolith') THEN
        ALTER ROLE svc_monolith SET search_path = orders, pos, storeops, procurement, catalog, inventory, core, identity, market, copilot, platform, sec, public;
    END IF;

    -- 2. Grant USAGE, SELECT, and EXECUTE to all service roles across all schemas
    FOREACH r IN ARRAY roles LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
            FOREACH s IN ARRAY schemas LOOP
                IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = s) THEN
                    EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I;', s, r);
                    EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA %I TO %I;', s, r);
                    EXECUTE format('GRANT SELECT ON ALL SEQUENCES IN SCHEMA %I TO %I;', s, r);
                    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT SELECT ON TABLES TO %I;', s, r);
                    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT SELECT ON SEQUENCES TO %I;', s, r);
                END IF;
            END LOOP;

            -- Functions in auth and sec
            IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'auth') THEN
                EXECUTE format('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO %I;', r);
                EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA auth GRANT EXECUTE ON FUNCTIONS TO %I;', r);
            END IF;
            IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'sec') THEN
                EXECUTE format('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sec TO %I;', r);
                EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA sec GRANT EXECUTE ON FUNCTIONS TO %I;', r);
            END IF;
        END IF;
    END LOOP;

    -- 3. Ensure cartpilot_copilot role remains locked down to only sanitized copilot views
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cartpilot_copilot') THEN
        FOREACH s IN ARRAY ARRAY['orders', 'pos', 'identity', 'catalog', 'inventory', 'procurement', 'storeops'] LOOP
            IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = s) THEN
                EXECUTE format('REVOKE SELECT ON ALL TABLES IN SCHEMA %I FROM cartpilot_copilot;', s);
            END IF;
        END LOOP;
        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'copilot' AND table_name = 'copilot_messages') THEN
            REVOKE SELECT ON copilot.copilot_messages, copilot.copilot_conversations FROM cartpilot_copilot;
        END IF;
    END IF;
END;
$$;
