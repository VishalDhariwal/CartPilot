-- =============================================================================
-- Migration: ops/platform-migrations/013_fix_svc_copilot_read_write.sql
-- Description:
--   Set default_transaction_read_only = off for svc_copilot.
--   The microservice role needs to write to copilot_conversations, copilot_messages,
--   and invoke auth.set_store_ai_consent. The read-only text-to-SQL executor
--   uses the separate cartpilot_copilot role (Spec 14 & Spec 16 §3.3).
-- =============================================================================

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'svc_copilot') THEN
        ALTER ROLE svc_copilot SET default_transaction_read_only = off;
    END IF;
END;
$$;
