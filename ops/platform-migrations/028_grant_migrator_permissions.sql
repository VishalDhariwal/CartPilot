-- =============================================================================
-- Migration: ops/platform-migrations/028_grant_migrator_permissions.sql
-- Description:
--   Grants USAGE, CREATE, and ALL PRIVILEGES to cp_migrator across catalog,
--   procurement, orders, and pos schemas so that platform and service migrations
--   can execute DDL cleanly without altering previous immutable migration files.
-- Idempotent: Yes
-- =============================================================================

DO $$
BEGIN
    -- 1. Catalog schema
    IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'catalog') THEN
        GRANT USAGE, CREATE ON SCHEMA catalog TO cp_migrator;
        GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA catalog TO cp_migrator;
        GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA catalog TO cp_migrator;
        ALTER DEFAULT PRIVILEGES IN SCHEMA catalog GRANT ALL ON TABLES TO cp_migrator;
        ALTER DEFAULT PRIVILEGES IN SCHEMA catalog GRANT ALL ON SEQUENCES TO cp_migrator;
    END IF;

    -- 2. Procurement schema
    IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'procurement') THEN
        GRANT USAGE, CREATE ON SCHEMA procurement TO cp_migrator;
        GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA procurement TO cp_migrator;
        GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA procurement TO cp_migrator;
        ALTER DEFAULT PRIVILEGES IN SCHEMA procurement GRANT ALL ON TABLES TO cp_migrator;
        ALTER DEFAULT PRIVILEGES IN SCHEMA procurement GRANT ALL ON SEQUENCES TO cp_migrator;
    END IF;

    -- 3. Orders schema
    IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'orders') THEN
        GRANT USAGE, CREATE ON SCHEMA orders TO cp_migrator;
        GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA orders TO cp_migrator;
        GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA orders TO cp_migrator;
        ALTER DEFAULT PRIVILEGES IN SCHEMA orders GRANT ALL ON TABLES TO cp_migrator;
        ALTER DEFAULT PRIVILEGES IN SCHEMA orders GRANT ALL ON SEQUENCES TO cp_migrator;
    END IF;

    -- 4. POS schema
    IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'pos') THEN
        GRANT USAGE, CREATE ON SCHEMA pos TO cp_migrator;
        GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA pos TO cp_migrator;
        GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA pos TO cp_migrator;
        ALTER DEFAULT PRIVILEGES IN SCHEMA pos GRANT ALL ON TABLES TO cp_migrator;
        ALTER DEFAULT PRIVILEGES IN SCHEMA pos GRANT ALL ON SEQUENCES TO cp_migrator;
    END IF;
END;
$$;
