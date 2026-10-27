-- =============================================================================
-- Migration: ops/platform-migrations/001_phase1_sec_and_roles.sql
-- Dry-run check: SELECT rolname FROM pg_roles WHERE rolname LIKE 'svc_%';
-- Description:
--   Phase 1 Foundation:
--   1. Adds sec.ctx_kind() and sec.ctx_aud() to the sec context schema.
--   2. Provisions per-service database roles (NOSUPERUSER, NOBYPASSRLS).
--   3. Sets up transitional permissions and execution grants.
-- Idempotent: Yes (IF NOT EXISTS / CREATE OR REPLACE used throughout).
-- =============================================================================

-- 1. Create sec.ctx_kind()
CREATE OR REPLACE FUNCTION sec.ctx_kind() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = sec, pg_temp
AS $$
DECLARE
    c jsonb;
    val text;
BEGIN
    c := sec._parse_ctx();
    IF c IS NULL THEN
        RETURN NULL;
    END IF;
    val := c->>'kind';
    IF val IS NULL OR val = '' OR val = '-' THEN
        RETURN NULL;
    END IF;
    RETURN val;
END;
$$;

-- 2. Create sec.ctx_aud()
CREATE OR REPLACE FUNCTION sec.ctx_aud() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = sec, pg_temp
AS $$
DECLARE
    c jsonb;
    val text;
BEGIN
    c := sec._parse_ctx();
    IF c IS NULL THEN
        RETURN NULL;
    END IF;
    val := c->>'aud';
    IF val IS NULL OR val = '' OR val = '-' THEN
        RETURN NULL;
    END IF;
    RETURN val;
END;
$$;

-- 3. Provision per-service database roles (Spec 16 §3.3)
DO $$
DECLARE
    r text;
    roles text[] := ARRAY[
        'svc_identity',
        'svc_core',
        'svc_market',
        'svc_copilot',
        'svc_worker_core',
        'svc_worker_market',
        'svc_monolith'
    ];
BEGIN
    FOREACH r IN ARRAY roles LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r) THEN
            EXECUTE format('CREATE ROLE %I WITH LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD %L;', r, r || '_secret_pass');
        END IF;
    END LOOP;
END
$$;

-- 4. Grant access on schema sec and context extraction functions
GRANT USAGE ON SCHEMA sec TO
    cartpilot_app,
    cp_customer,
    cp_public,
    cp_system,
    svc_identity,
    svc_core,
    svc_market,
    svc_copilot,
    svc_worker_core,
    svc_worker_market,
    svc_monolith;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sec TO
    cartpilot_app,
    cp_customer,
    cp_public,
    cp_system,
    svc_identity,
    svc_core,
    svc_market,
    svc_copilot,
    svc_worker_core,
    svc_worker_market,
    svc_monolith;

-- 5. Set transitional search paths and safety defaults
ALTER ROLE svc_identity SET search_path = sec, public;
ALTER ROLE svc_core SET search_path = sec, public;
ALTER ROLE svc_market SET search_path = sec, public;
ALTER ROLE svc_copilot SET search_path = copilot, sec, public;
ALTER ROLE svc_worker_core SET search_path = sec, public;
ALTER ROLE svc_worker_market SET search_path = sec, public;
ALTER ROLE svc_monolith SET search_path = sec, public;

ALTER ROLE svc_market SET default_transaction_read_only = off;
ALTER ROLE svc_copilot SET default_transaction_read_only = on;
