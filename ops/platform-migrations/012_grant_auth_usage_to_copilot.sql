-- =============================================================================
-- Migration: ops/platform-migrations/012_grant_auth_usage_to_copilot.sql
-- Description:
--   Grant USAGE ON SCHEMA auth TO svc_copilot so it can call
--   auth.set_store_ai_consent(TEXT, BOOLEAN).
-- =============================================================================

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'svc_copilot') THEN
        GRANT USAGE ON SCHEMA auth TO svc_copilot;
    END IF;
END;
$$;
