-- Security definer function to allow store AI consent toggling from Copilot
-- Owned by cp_migrator, executed with security definer permissions on identity.stores

CREATE OR REPLACE FUNCTION auth.set_store_ai_consent(
    p_store_id TEXT,
    p_enabled BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = identity, public, pg_temp
AS $$
BEGIN
    UPDATE identity.stores
    SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{ask_ai_enabled}', to_jsonb(p_enabled), true),
        updated_at = now()
    WHERE id = p_store_id;

    RETURN FOUND;
END;
$$;

ALTER FUNCTION auth.set_store_ai_consent(TEXT, BOOLEAN) OWNER TO cp_migrator;
GRANT EXECUTE ON FUNCTION auth.set_store_ai_consent(TEXT, BOOLEAN) TO svc_copilot, svc_identity, svc_monolith, cartpilot_app;
