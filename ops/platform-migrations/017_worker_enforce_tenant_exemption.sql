-- =============================================================================
-- Migration 017: Allow Worker & Platform Roles to Bypass Tenant Enforcement
-- Spec 16 §5 & Track 4
-- =============================================================================

CREATE OR REPLACE FUNCTION sec.enforce_tenant() RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = sec, pg_temp
AS $$
DECLARE
    cur_role text;
    expected_tenant text;
    expected_store text;
BEGIN
    cur_role := current_user;
    -- Skipped for system workers, migrations, superusers, and backend workers
    IF cur_role IN ('cp_system', 'cp_migrator', 'svc_worker_core', 'svc_worker_market', 'svc_monolith', 'vishaldhariwal', 'postgres') 
       OR session_user IN ('cp_system', 'cp_migrator', 'svc_worker_core', 'svc_worker_market', 'svc_monolith', 'vishaldhariwal', 'postgres') THEN
        RETURN NEW;
    END IF;

    expected_tenant := sec.ctx_tenant();
    IF expected_tenant IS NULL THEN
        RAISE EXCEPTION 'cross-tenant write blocked: no valid tenant context';
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF NEW.tenant_id IS NULL THEN
            NEW.tenant_id := expected_tenant;
        ELSIF NEW.tenant_id <> expected_tenant THEN
            RAISE EXCEPTION 'cross-tenant write blocked: tenant_id mismatch';
        END IF;

        expected_store := sec.ctx_store();
        IF expected_store IS NOT NULL AND TG_ARGV[0] = 'has_store' THEN
            IF NEW.store_id IS NULL THEN
                NEW.store_id := expected_store;
            ELSIF NEW.store_id <> expected_store THEN
                RAISE EXCEPTION 'cross-store write blocked: store_id mismatch';
            END IF;
        END IF;

        RETURN NEW;

    ELSIF TG_OP = 'UPDATE' THEN
        -- tenant_id and store_id become immutable: the trigger rejects UPDATEs that change them
        IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
            RAISE EXCEPTION 'immutable column: tenant_id cannot be changed';
        END IF;

        IF TG_ARGV[0] = 'has_store' THEN
            IF NEW.store_id IS DISTINCT FROM OLD.store_id THEN
                RAISE EXCEPTION 'immutable column: store_id cannot be changed';
            END IF;
        END IF;

        IF NEW.tenant_id <> expected_tenant THEN
            RAISE EXCEPTION 'cross-tenant write blocked: tenant_id mismatch';
        END IF;

        expected_store := sec.ctx_store();
        IF expected_store IS NOT NULL AND TG_ARGV[0] = 'has_store' THEN
            IF NEW.store_id <> expected_store THEN
                RAISE EXCEPTION 'cross-store write blocked: store_id mismatch';
            END IF;
        END IF;

        RETURN NEW;
    END IF;

    RETURN NEW;
END;
$$;
