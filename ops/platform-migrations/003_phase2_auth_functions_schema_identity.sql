-- Migration: 003_phase2_auth_functions_schema_identity.sql
-- Dry run / Rollback note: Idempotent CREATE OR REPLACE FUNCTION declarations.
-- Updates auth schema security definer functions to reference identity.* tables following Phase 2 schema separation.

CREATE SCHEMA IF NOT EXISTS auth AUTHORIZATION cp_migrator;

CREATE OR REPLACE FUNCTION auth.find_staff_by_email(p_email TEXT)
RETURNS TABLE (
    id TEXT,
    email TEXT,
    phone TEXT,
    password_hash TEXT,
    name TEXT,
    is_platform_admin BOOLEAN,
    token_version INT,
    must_change_password BOOLEAN
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = identity, public, pg_temp
AS $$
    SELECT id, email, phone, password_hash, name,
           is_platform_admin,
           COALESCE(token_version, 0)::INT AS token_version,
           COALESCE(must_change_password, false)::BOOLEAN AS must_change_password
    FROM identity.users
    WHERE lower(email) = lower(p_email);
$$;

CREATE OR REPLACE FUNCTION auth.find_staff_by_id(p_user_id TEXT)
RETURNS TABLE (
    id TEXT,
    email TEXT,
    phone TEXT,
    name TEXT,
    is_platform_admin BOOLEAN,
    token_version INT,
    must_change_password BOOLEAN
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = identity, public, pg_temp
AS $$
    SELECT id, email, phone, name,
           is_platform_admin,
           COALESCE(token_version, 0)::INT AS token_version,
           COALESCE(must_change_password, false)::BOOLEAN AS must_change_password
    FROM identity.users
    WHERE id = p_user_id;
$$;

CREATE OR REPLACE FUNCTION auth.get_user_memberships(p_user_id TEXT)
RETURNS TABLE (
    tenant_id TEXT,
    store_id TEXT,
    role TEXT
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = identity, public, pg_temp
AS $$
    SELECT tenant_id, store_id, role
    FROM identity.memberships
    WHERE user_id = p_user_id;
$$;

CREATE OR REPLACE FUNCTION auth.create_tenant_with_owner(
    p_tenant_id TEXT,
    p_biz_name TEXT,
    p_legal_name TEXT,
    p_gstin TEXT,
    p_status TEXT,
    p_user_id TEXT,
    p_email TEXT,
    p_phone TEXT,
    p_pw_hash TEXT,
    p_user_name TEXT,
    p_membership_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = identity, public, pg_temp
AS $$
DECLARE
    t_row RECORD;
    u_row RECORD;
BEGIN
    IF EXISTS (SELECT 1 FROM identity.users WHERE lower(email) = lower(p_email)) THEN
        RAISE EXCEPTION 'An account with this email already exists';
    END IF;

    INSERT INTO identity.tenants (id, name, legal_name, gstin, status)
    VALUES (p_tenant_id, p_biz_name, p_legal_name, p_gstin, p_status)
    RETURNING id, name, legal_name, status, created_at INTO t_row;

    INSERT INTO identity.users (id, email, phone, password_hash, name, is_platform_admin)
    VALUES (p_user_id, lower(p_email), p_phone, p_pw_hash, p_user_name, false)
    RETURNING id, email, phone, name, is_platform_admin, created_at INTO u_row;

    INSERT INTO identity.memberships (id, user_id, tenant_id, store_id, role)
    VALUES (p_membership_id, p_user_id, p_tenant_id, NULL, 'owner');

    RETURN jsonb_build_object(
        'tenant', to_jsonb(t_row),
        'user', to_jsonb(u_row)
    );
END;
$$;

CREATE OR REPLACE FUNCTION auth.request_otp(p_phone TEXT, p_code_hash TEXT, p_expires_at TIMESTAMPTZ)
RETURNS BOOLEAN
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = identity, public, pg_temp
AS $$
DECLARE
    c INT;
BEGIN
    SELECT count(*) INTO c
    FROM identity.otp_codes
    WHERE phone = p_phone AND created_at > (now() - INTERVAL '1 hour');

    IF c >= 5 THEN
        RETURN false;
    END IF;

    INSERT INTO identity.otp_codes (phone, code_hash, expires_at, attempts)
    VALUES (p_phone, p_code_hash, p_expires_at, 0);

    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION auth.verify_otp(
    p_phone TEXT,
    p_code TEXT,
    p_dev_mode BOOLEAN,
    p_cust_id TEXT
)
RETURNS TABLE (
    id TEXT,
    phone TEXT,
    name TEXT,
    email TEXT,
    default_address JSONB
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = identity, public, pg_temp
AS $$
DECLARE
    is_valid BOOLEAN := false;
    otp_row RECORD;
    sub_hash TEXT;
BEGIN
    IF p_dev_mode AND p_code = '123456' THEN
        is_valid := true;
    ELSE
        SELECT phone, code_hash, expires_at, attempts, created_at
        INTO otp_row
        FROM identity.otp_codes
        WHERE phone = p_phone AND expires_at > now()
        ORDER BY created_at DESC
        LIMIT 1
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'OTP_NOT_FOUND';
        END IF;

        IF otp_row.attempts >= 5 THEN
            RAISE EXCEPTION 'MAX_ATTEMPTS_EXCEEDED';
        END IF;

        sub_hash := encode(digest(p_code, 'sha256'), 'hex');
        IF sub_hash = otp_row.code_hash THEN
            is_valid := true;
        ELSE
            UPDATE identity.otp_codes
            SET attempts = attempts + 1
            WHERE phone = p_phone AND created_at = otp_row.created_at;
        END IF;
    END IF;

    IF NOT is_valid THEN
        RAISE EXCEPTION 'INVALID_OTP';
    END IF;

    INSERT INTO identity.customers (id, phone)
    VALUES (p_cust_id, p_phone)
    ON CONFLICT (phone) DO UPDATE SET updated_at = now();

    RETURN QUERY
    SELECT c.id, c.phone, c.name, c.email, c.default_address
    FROM identity.customers c
    WHERE c.phone = p_phone;
END;
$$;

GRANT USAGE ON SCHEMA auth TO svc_identity, svc_monolith, cartpilot_app, cp_customer, cp_system;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO svc_identity, svc_monolith, cartpilot_app, cp_customer, cp_system;
