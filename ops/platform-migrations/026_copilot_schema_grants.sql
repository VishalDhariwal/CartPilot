-- =============================================================================
-- Migration: ops/platform-migrations/026_copilot_schema_grants.sql
-- Description:
--   Grant USAGE ON SCHEMA copilot TO cp_migrator so that foreign key verification
--   triggers on copilot.copilot_messages (referencing copilot.copilot_conversations)
--   succeed when executed under the table owner's privileges.
-- Idempotent: Yes
-- =============================================================================

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'cp_migrator') THEN
        GRANT USAGE ON SCHEMA copilot TO cp_migrator;
    END IF;
END;
$$;
