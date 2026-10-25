-- =============================================================================
-- Migration: ops/platform-migrations/011_copilot_service_rls_policies.sql
-- Description:
--   Attach RLS policies for svc_copilot and svc_monolith on copilot memory tables:
--   - copilot.copilot_conversations
--   - copilot.copilot_messages
-- Idempotent: Yes
-- =============================================================================

DO $$
BEGIN
    -- Ensure grants
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'svc_copilot') THEN
        GRANT USAGE ON SCHEMA copilot TO svc_copilot;
        GRANT ALL ON copilot.copilot_conversations, copilot.copilot_messages TO svc_copilot;
    END IF;

    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'svc_monolith') THEN
        GRANT USAGE ON SCHEMA copilot TO svc_monolith;
        GRANT ALL ON copilot.copilot_conversations, copilot.copilot_messages TO svc_monolith;
    END IF;

    -- copilot_conversations
    DROP POLICY IF EXISTS copilot_conversations_service_isolation ON copilot.copilot_conversations;
    CREATE POLICY copilot_conversations_service_isolation ON copilot.copilot_conversations
    FOR ALL TO svc_copilot, svc_monolith
    USING (
        (tenant_id = (SELECT sec.ctx_tenant())) AND
        (((SELECT sec.ctx_store()) IS NULL) OR (store_id IS NULL) OR (store_id = (SELECT sec.ctx_store())))
    )
    WITH CHECK (
        (tenant_id = (SELECT sec.ctx_tenant())) AND
        (((SELECT sec.ctx_store()) IS NULL) OR (store_id IS NULL) OR (store_id = (SELECT sec.ctx_store())))
    );

    -- copilot_messages
    DROP POLICY IF EXISTS copilot_messages_service_isolation ON copilot.copilot_messages;
    CREATE POLICY copilot_messages_service_isolation ON copilot.copilot_messages
    FOR ALL TO svc_copilot, svc_monolith
    USING (
        (tenant_id = (SELECT sec.ctx_tenant())) AND
        (((SELECT sec.ctx_store()) IS NULL) OR (store_id IS NULL) OR (store_id = (SELECT sec.ctx_store())))
    )
    WITH CHECK (
        (tenant_id = (SELECT sec.ctx_tenant())) AND
        (((SELECT sec.ctx_store()) IS NULL) OR (store_id IS NULL) OR (store_id = (SELECT sec.ctx_store())))
    );
END;
$$;
