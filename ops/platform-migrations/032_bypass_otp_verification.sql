-- Platform Migration 032: Allow bypass of OTP verification when dev/bypass mode is active
-- In dev or bypass mode, auth.verify_otp accepts any code or immediately verifies buyer login

CREATE OR REPLACE FUNCTION auth.verify_otp(
    p_phone TEXT,
    p_code TEXT,
    p_dev_mode BOOLEAN DEFAULT false,
    p_cust_id TEXT DEFAULT NULL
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
#variable_conflict use_column
DECLARE
    is_valid BOOLEAN := false;
    otp_row RECORD;
    sub_hash TEXT;
BEGIN
    IF p_dev_mode THEN
        is_valid := true;
    ELSE
        SELECT otp_codes.phone, code_hash, expires_at, attempts, created_at
        INTO otp_row
        FROM identity.otp_codes
        WHERE otp_codes.phone = p_phone AND expires_at > now()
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
            WHERE otp_codes.phone = p_phone AND created_at = otp_row.created_at;
        END IF;
    END IF;

    IF NOT is_valid THEN
        RAISE EXCEPTION 'INVALID_OTP';
    END IF;

    INSERT INTO identity.customers (id, phone)
    VALUES (COALESCE(p_cust_id, 'cst_' || substr(md5(random()::text), 1, 16)), p_phone)
    ON CONFLICT (phone) DO UPDATE SET updated_at = now();

    RETURN QUERY
    SELECT c.id, c.phone, c.name, c.email, c.default_address
    FROM identity.customers c
    WHERE c.phone = p_phone;
END;
$$;

ALTER FUNCTION auth.verify_otp(TEXT, TEXT, BOOLEAN, TEXT) OWNER TO cp_migrator;
GRANT EXECUTE ON FUNCTION auth.verify_otp(TEXT, TEXT, BOOLEAN, TEXT) TO svc_identity, svc_monolith, cartpilot_app, cp_customer, cp_system;

