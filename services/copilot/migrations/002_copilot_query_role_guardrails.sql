-- Ask CartPilot: lock the query role (cartpilot_copilot) down to "read the copilot views, nothing else".
--
-- Model-written SQL runs as cartpilot_copilot. The views themselves run as cartpilot_copilot_owner, so the
-- query role needs no access to any real table. Before this migration it also had:
--   * USAGE on schemas orders, pos, storeops and SELECT on their raw tables (granted in platform
--     migrations 023-025, which look like they meant the view owner),
--   * SELECT on the chat log tables copilot.copilot_conversations / copilot_messages,
--   * a default privilege that hands it SELECT on every future table created in schema copilot.
-- Row-level security happened to return zero rows for it, but a single missing policy would have
-- exposed another shop's data. This makes the role safe on its own, without relying on the validator.

DO $$
DECLARE
    r record;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cartpilot_copilot') THEN
        RAISE NOTICE 'cartpilot_copilot does not exist yet, skipping (run ops/scripts/create_copilot_role.py)';
        RETURN;
    END IF;

    -- 1. Role attributes: no special powers, few connections.
    ALTER ROLE cartpilot_copilot WITH NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 10;

    -- 2. Never a member of another role (that would inherit its rights).
    FOR r IN
        SELECT g.rolname FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid
        WHERE m.member = 'cartpilot_copilot'::regrole
    LOOP
        EXECUTE format('REVOKE %I FROM cartpilot_copilot', r.rolname);
    END LOOP;

    -- 3. Take away everything in every schema except copilot.
    FOR r IN
        SELECT nspname FROM pg_namespace
        WHERE nspname NOT IN ('copilot', 'pg_catalog', 'information_schema')
          AND nspname NOT LIKE 'pg\_toast%' AND nspname NOT LIKE 'pg\_temp%'
    LOOP
        EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM cartpilot_copilot', r.nspname);
        EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA %I FROM cartpilot_copilot', r.nspname);
        EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA %I FROM cartpilot_copilot', r.nspname);
        EXECUTE format('REVOKE ALL ON SCHEMA %I FROM cartpilot_copilot', r.nspname);
    END LOOP;

    -- 4. In schema copilot: SELECT on the views only. No tables (chat logs), no sequences, no functions.
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA copilot FROM cartpilot_copilot';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA copilot FROM cartpilot_copilot';
    EXECUTE 'REVOKE ALL ON ALL FUNCTIONS IN SCHEMA copilot FROM cartpilot_copilot';
    EXECUTE 'REVOKE CREATE ON SCHEMA copilot FROM cartpilot_copilot';
    EXECUTE 'GRANT USAGE ON SCHEMA copilot TO cartpilot_copilot';
    FOR r IN SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'copilot'::regnamespace AND c.relkind = 'v' LOOP
        EXECUTE format('GRANT SELECT ON copilot.%I TO cartpilot_copilot', r.relname);
    END LOOP;

    -- 5. Remove "future tables in copilot are readable" default grants, whoever created them.
    FOR r IN
        SELECT DISTINCT pg_get_userbyid(d.defaclrole) AS owner
        FROM pg_default_acl d
        WHERE d.defaclnamespace = 'copilot'::regnamespace
    LOOP
        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA copilot REVOKE ALL ON TABLES FROM cartpilot_copilot', r.owner);
    END LOOP;

    -- 6. No CREATE / CONNECT surprises at database level beyond logging in.
    EXECUTE format('REVOKE CREATE ON DATABASE %I FROM cartpilot_copilot', current_database());

    -- 7. Session limits that apply even if the app forgets to set them.
    ALTER ROLE cartpilot_copilot SET default_transaction_read_only = on;
    ALTER ROLE cartpilot_copilot SET statement_timeout = '4s';
    ALTER ROLE cartpilot_copilot SET lock_timeout = '1s';
    ALTER ROLE cartpilot_copilot SET idle_in_transaction_session_timeout = '10s';
    BEGIN
        ALTER ROLE cartpilot_copilot SET temp_file_limit = '256MB';  -- needs a superuser to run the migration
    EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'temp_file_limit not set for cartpilot_copilot (migration not run as superuser)';
    END;
    ALTER ROLE cartpilot_copilot SET work_mem = '16MB';
    ALTER ROLE cartpilot_copilot SET search_path = 'copilot';
END $$;
