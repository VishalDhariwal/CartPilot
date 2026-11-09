-- Migration 015: Tenant Isolation Hardening (Part A)
--
-- Closes G1-G8:
-- 1. Creates database roles: cp_migrator, cartpilot_app, cp_customer, cp_public, cp_system.
-- 2. Creates schema 'sec' with context_keys and admin_audit.
-- 3. Implements tamper-proof signed context: sec.ctx_tenant(), sec.ctx_store(), sec.ctx_user(),
--    sec.ctx_role(), sec.ctx_customer().
-- 4. Scopes child tables with store_id: pos_sale_items, order_items, order_events, po_items,
--    grn_items, count_lines, import_rows.
-- 5. Adds composite unique keys and composite foreign keys to stop cross-tenant references.
-- 6. Adds sec.enforce_tenant() trigger enforcing tenant matching, defaults, and immutability.
-- 7. Updates all RLS policies to use (SELECT sec.ctx_*()), completely removing app.bypass_rls.
-- 8. Moves legacy demo tables into 'legacy' schema and revokes access from app roles.
-- 9. Creates 'public_api' schema with public listings, stores, and categories views.
-- 10. Creates 'auth' schema with security definer lookup functions.
-- 11. Adds db_cluster and isolation_tier columns to tenants for silo routing.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Ensure Roles Exist
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'cp_migrator') THEN
        CREATE ROLE cp_migrator WITH LOGIN NOSUPERUSER NOBYPASSRLS;
    END IF;
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'cartpilot_app') THEN
        CREATE ROLE cartpilot_app WITH LOGIN NOSUPERUSER NOBYPASSRLS;
    END IF;
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'cp_customer') THEN
        CREATE ROLE cp_customer WITH LOGIN NOSUPERUSER NOBYPASSRLS;
    END IF;
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'cp_public') THEN
        CREATE ROLE cp_public WITH LOGIN NOSUPERUSER NOBYPASSRLS;
    END IF;
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'cp_system') THEN
        CREATE ROLE cp_system WITH LOGIN NOSUPERUSER NOBYPASSRLS;
    END IF;
END
$$;

-- Ensure pgcrypto extension is installed
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Schema 'sec': Context Keys, Admin Audit, and Signed Context Functions
-- ─────────────────────────────────────────────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS sec AUTHORIZATION cp_migrator;

CREATE TABLE IF NOT EXISTS sec.context_keys (
    version INT PRIMARY KEY,
    key BYTEA NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    retired_at TIMESTAMPTZ NULL
);

-- Table sec.context_keys is readable ONLY by cp_migrator. App roles must NEVER read it.
REVOKE ALL ON sec.context_keys FROM PUBLIC, cartpilot_app, cp_customer, cp_public, cp_system;

CREATE TABLE IF NOT EXISTS sec.admin_audit (
    id BIGSERIAL PRIMARY KEY,
    actor_id TEXT NOT NULL,
    action TEXT NOT NULL,
    tenant_id TEXT NULL,
    reason TEXT NULL,
    details JSONB NULL,
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ended_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Parser and signature verification function
CREATE OR REPLACE FUNCTION sec._parse_ctx() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = sec, public, pg_temp
AS $$
DECLARE
    raw text;
    v_pos int;
    sig_pos int;
    payload text;
    provided_sig text;
    ver_str text;
    ver int;
    secret bytea;
    calc_sig text;
    pairs text[];
    pair text;
    kv text[];
    res jsonb := '{}'::jsonb;
    exp_val bigint;
    now_epoch bigint;
BEGIN
    raw := current_setting('app.ctx', true);
    IF raw IS NULL OR raw = '' THEN
        RETURN NULL;
    END IF;

    sig_pos := strpos(raw, '|sig=');
    IF sig_pos <= 0 THEN
        RETURN NULL;
    END IF;

    payload := substr(raw, 1, sig_pos - 1);
    provided_sig := substr(raw, sig_pos + 5);

    v_pos := strpos(payload, '|');
    IF v_pos <= 0 THEN
        RETURN NULL;
    END IF;

    ver_str := substr(payload, 1, v_pos - 1);
    IF NOT (ver_str ~ '^v[0-9]+$') THEN
        RETURN NULL;
    END IF;
    ver := substr(ver_str, 2)::int;

    SELECT key INTO secret
    FROM sec.context_keys
    WHERE version = ver AND (retired_at IS NULL OR retired_at > clock_timestamp());

    IF secret IS NULL THEN
        RETURN NULL;
    END IF;

    calc_sig := encode(public.hmac(payload::bytea, secret, 'sha256'), 'hex');
    IF calc_sig IS DISTINCT FROM lower(provided_sig) THEN
        RETURN NULL;
    END IF;

    pairs := string_to_array(substr(payload, v_pos + 1), '|');
    FOREACH pair IN ARRAY pairs LOOP
        kv := string_to_array(pair, '=');
        IF array_length(kv, 1) = 2 THEN
            res := jsonb_set(res, ARRAY[kv[1]], to_jsonb(kv[2]));
        END IF;
    END LOOP;

    -- Verify exp
    IF NOT (res ? 'exp') THEN
        RETURN NULL;
    END IF;

    exp_val := (res->>'exp')::bigint;
    now_epoch := extract(epoch from clock_timestamp())::bigint;
    IF exp_val <= now_epoch THEN
        RETURN NULL;
    END IF;

    RETURN res;
EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
END;
$$;

-- Field extraction functions: Fail-closed (return NULL on any failure)
CREATE OR REPLACE FUNCTION sec.ctx_tenant() RETURNS text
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
    val := c->>'tenant';
    IF val IS NULL OR val = '' OR val = '-' THEN
        RETURN NULL;
    END IF;
    RETURN val;
END;
$$;

CREATE OR REPLACE FUNCTION sec.ctx_store() RETURNS text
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
    val := c->>'store';
    IF val IS NULL OR val = '' OR val = '-' THEN
        RETURN NULL;
    END IF;
    RETURN val;
END;
$$;

CREATE OR REPLACE FUNCTION sec.ctx_user() RETURNS text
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
    val := c->>'user';
    IF val IS NULL OR val = '' OR val = '-' THEN
        RETURN NULL;
    END IF;
    RETURN val;
END;
$$;

CREATE OR REPLACE FUNCTION sec.ctx_role() RETURNS text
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
    val := c->>'role';
    IF val IS NULL OR val = '' OR val = '-' THEN
        RETURN NULL;
    END IF;
    RETURN val;
END;
$$;

CREATE OR REPLACE FUNCTION sec.ctx_customer() RETURNS text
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
    val := c->>'cust';
    IF val IS NULL OR val = '' OR val = '-' THEN
        RETURN NULL;
    END IF;
    RETURN val;
END;
$$;

-- Permissions on sec schema
GRANT USAGE ON SCHEMA sec TO cartpilot_app, cp_customer, cp_public, cp_system;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sec TO cartpilot_app, cp_customer, cp_public, cp_system;
GRANT INSERT, SELECT, UPDATE ON sec.admin_audit TO cartpilot_app, cp_system;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA sec TO cartpilot_app, cp_system;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Scope Child Tables with store_id (G4)
-- ─────────────────────────────────────────────────────────────────────────────
-- Downtime-safe: Add nullable -> backfill from parent -> set NOT NULL -> add index

-- pos_sale_items
ALTER TABLE pos_sale_items ADD COLUMN IF NOT EXISTS store_id TEXT;
UPDATE pos_sale_items c
SET store_id = p.store_id
FROM pos_sales p
WHERE c.pos_sale_id = p.id AND c.store_id IS NULL;
ALTER TABLE pos_sale_items ALTER COLUMN store_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pos_sale_items_store_id ON pos_sale_items (store_id);

-- order_items
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS store_id TEXT;
UPDATE order_items c
SET store_id = p.store_id
FROM orders p
WHERE c.order_id = p.id AND c.store_id IS NULL;
ALTER TABLE order_items ALTER COLUMN store_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_order_items_store_id ON order_items (store_id);

-- order_events
ALTER TABLE order_events ADD COLUMN IF NOT EXISTS store_id TEXT;
UPDATE order_events c
SET store_id = p.store_id
FROM orders p
WHERE c.order_id = p.id AND c.store_id IS NULL;
ALTER TABLE order_events ALTER COLUMN store_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_order_events_store_id ON order_events (store_id);

-- po_items
ALTER TABLE po_items ADD COLUMN IF NOT EXISTS store_id TEXT;
UPDATE po_items c
SET store_id = p.store_id
FROM purchase_orders p
WHERE c.po_id = p.id AND c.store_id IS NULL;
ALTER TABLE po_items ALTER COLUMN store_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_po_items_store_id ON po_items (store_id);

-- grn_items
ALTER TABLE grn_items ADD COLUMN IF NOT EXISTS store_id TEXT;
UPDATE grn_items c
SET store_id = p.store_id
FROM goods_receipts p
WHERE c.grn_id = p.id AND c.store_id IS NULL;
ALTER TABLE grn_items ALTER COLUMN store_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_grn_items_store_id ON grn_items (store_id);

-- count_lines
ALTER TABLE count_lines ADD COLUMN IF NOT EXISTS store_id TEXT;
UPDATE count_lines c
SET store_id = p.store_id
FROM count_sessions p
WHERE c.session_id = p.id AND c.store_id IS NULL;
ALTER TABLE count_lines ALTER COLUMN store_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_count_lines_store_id ON count_lines (store_id);

-- import_rows
ALTER TABLE import_rows ADD COLUMN IF NOT EXISTS store_id TEXT;
UPDATE import_rows c
SET store_id = p.store_id
FROM import_jobs p
WHERE c.job_id = p.id AND c.store_id IS NULL;
ALTER TABLE import_rows ALTER COLUMN store_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_import_rows_store_id ON import_rows (store_id);

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Composite Unique Constraints and Foreign Keys (G5)
-- ─────────────────────────────────────────────────────────────────────────────
-- Parents get UNIQUE (tenant_id, id)
ALTER TABLE stores DROP CONSTRAINT IF EXISTS stores_tenant_id_id_key;
ALTER TABLE stores ADD CONSTRAINT stores_tenant_id_id_key UNIQUE (tenant_id, id);

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_tenant_id_id_key;
ALTER TABLE orders ADD CONSTRAINT orders_tenant_id_id_key UNIQUE (tenant_id, id);

ALTER TABLE pos_sales DROP CONSTRAINT IF EXISTS pos_sales_tenant_id_id_key;
ALTER TABLE pos_sales ADD CONSTRAINT pos_sales_tenant_id_id_key UNIQUE (tenant_id, id);

ALTER TABLE pos_returns DROP CONSTRAINT IF EXISTS pos_returns_tenant_id_id_key;
ALTER TABLE pos_returns ADD CONSTRAINT pos_returns_tenant_id_id_key UNIQUE (tenant_id, id);

ALTER TABLE purchase_orders DROP CONSTRAINT IF EXISTS purchase_orders_tenant_id_id_key;
ALTER TABLE purchase_orders ADD CONSTRAINT purchase_orders_tenant_id_id_key UNIQUE (tenant_id, id);

ALTER TABLE goods_receipts DROP CONSTRAINT IF EXISTS goods_receipts_tenant_id_id_key;
ALTER TABLE goods_receipts ADD CONSTRAINT goods_receipts_tenant_id_id_key UNIQUE (tenant_id, id);

ALTER TABLE count_sessions DROP CONSTRAINT IF EXISTS count_sessions_tenant_id_id_key;
ALTER TABLE count_sessions ADD CONSTRAINT count_sessions_tenant_id_id_key UNIQUE (tenant_id, id);

ALTER TABLE suppliers DROP CONSTRAINT IF EXISTS suppliers_tenant_id_id_key;
ALTER TABLE suppliers ADD CONSTRAINT suppliers_tenant_id_id_key UNIQUE (tenant_id, id);

ALTER TABLE store_products DROP CONSTRAINT IF EXISTS store_products_tenant_id_store_id_product_id_key;
ALTER TABLE store_products ADD CONSTRAINT store_products_tenant_id_store_id_product_id_key UNIQUE (tenant_id, store_id, product_id);

ALTER TABLE import_jobs DROP CONSTRAINT IF EXISTS import_jobs_tenant_id_id_key;
ALTER TABLE import_jobs ADD CONSTRAINT import_jobs_tenant_id_id_key UNIQUE (tenant_id, id);

-- Composite FKs: child rows cannot cross tenants or stores
ALTER TABLE pos_sale_items DROP CONSTRAINT IF EXISTS fk_pos_sale_items_pos_sale;
ALTER TABLE pos_sale_items ADD CONSTRAINT fk_pos_sale_items_pos_sale
    FOREIGN KEY (tenant_id, pos_sale_id) REFERENCES pos_sales (tenant_id, id) ON DELETE CASCADE;

ALTER TABLE pos_sale_items DROP CONSTRAINT IF EXISTS fk_pos_sale_items_store;
ALTER TABLE pos_sale_items ADD CONSTRAINT fk_pos_sale_items_store
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id);

ALTER TABLE order_items DROP CONSTRAINT IF EXISTS fk_order_items_order;
ALTER TABLE order_items ADD CONSTRAINT fk_order_items_order
    FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id) ON DELETE CASCADE;

ALTER TABLE order_items DROP CONSTRAINT IF EXISTS fk_order_items_store;
ALTER TABLE order_items ADD CONSTRAINT fk_order_items_store
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id);

ALTER TABLE order_events DROP CONSTRAINT IF EXISTS fk_order_events_order;
ALTER TABLE order_events ADD CONSTRAINT fk_order_events_order
    FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id) ON DELETE CASCADE;

ALTER TABLE po_items DROP CONSTRAINT IF EXISTS fk_po_items_po;
ALTER TABLE po_items ADD CONSTRAINT fk_po_items_po
    FOREIGN KEY (tenant_id, po_id) REFERENCES purchase_orders (tenant_id, id) ON DELETE CASCADE;

ALTER TABLE po_items DROP CONSTRAINT IF EXISTS fk_po_items_store;
ALTER TABLE po_items ADD CONSTRAINT fk_po_items_store
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id);

ALTER TABLE grn_items DROP CONSTRAINT IF EXISTS fk_grn_items_grn;
ALTER TABLE grn_items ADD CONSTRAINT fk_grn_items_grn
    FOREIGN KEY (tenant_id, grn_id) REFERENCES goods_receipts (tenant_id, id) ON DELETE CASCADE;

ALTER TABLE grn_items DROP CONSTRAINT IF EXISTS fk_grn_items_store;
ALTER TABLE grn_items ADD CONSTRAINT fk_grn_items_store
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id);

ALTER TABLE count_lines DROP CONSTRAINT IF EXISTS fk_count_lines_session;
ALTER TABLE count_lines ADD CONSTRAINT fk_count_lines_session
    FOREIGN KEY (tenant_id, session_id) REFERENCES count_sessions (tenant_id, id) ON DELETE CASCADE;

ALTER TABLE count_lines DROP CONSTRAINT IF EXISTS fk_count_lines_store;
ALTER TABLE count_lines ADD CONSTRAINT fk_count_lines_store
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id);

ALTER TABLE import_rows DROP CONSTRAINT IF EXISTS fk_import_rows_job;
ALTER TABLE import_rows ADD CONSTRAINT fk_import_rows_job
    FOREIGN KEY (tenant_id, job_id) REFERENCES import_jobs (tenant_id, id) ON DELETE CASCADE;

ALTER TABLE import_rows DROP CONSTRAINT IF EXISTS fk_import_rows_store;
ALTER TABLE import_rows ADD CONSTRAINT fk_import_rows_store
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id);

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Immutability & Tenant Enforcement Trigger (A6 item 4)
-- ─────────────────────────────────────────────────────────────────────────────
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
    -- Skipped for system workers, migrations, and superusers
    IF cur_role IN ('cp_system', 'cp_migrator') OR session_user IN ('cp_system', 'cp_migrator') THEN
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

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Move Legacy Demo Tables to Schema 'legacy' (G6)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS legacy AUTHORIZATION cp_migrator;

DO $$
DECLARE
    tbl text;
    legacy_tables text[] := ARRAY[
        'audit_log', 'basket_pairs', 'cart_mandates', 'cart_recovery_offers',
        'catalog', 'category_compatibility', 'chat_sessions', 'festival_calendar',
        'growth_actions', 'growth_outcomes', 'historical_orders', 'intent_mandates',
        'payment_mandates', 'policy_config', 'promotion_experiments', 'refunds',
        'upsell_events'
    ];
BEGIN
    FOREACH tbl IN ARRAY legacy_tables LOOP
        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = tbl) THEN
            EXECUTE format('ALTER TABLE public.%I SET SCHEMA legacy;', tbl);
        END IF;
    END LOOP;
END
$$;

REVOKE ALL ON SCHEMA legacy FROM PUBLIC, cartpilot_app, cp_customer, cp_public;
REVOKE ALL ON ALL TABLES IN SCHEMA legacy FROM PUBLIC, cartpilot_app, cp_customer, cp_public;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7. Platform Schema 'public_api' for Marketplace and Public Models
-- ─────────────────────────────────────────────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS public_api AUTHORIZATION cp_migrator;

CREATE OR REPLACE VIEW public_api.listings AS
SELECT
    store_id,
    product_id,
    store_slug,
    store_name,
    store_lat,
    store_lng,
    store_status,
    product_name,
    brand,
    category_id,
    category_name,
    image_url,
    price_paise,
    mrp_paise,
    unit,
    price_unit_qty,
    pack_options,
    availability,
    visible,
    search_tsv,
    updated_at
FROM public.listing_search
WHERE visible = true AND store_status = 'active';

CREATE OR REPLACE VIEW public_api.stores AS
SELECT
    id,
    slug,
    name,
    phone,
    address_line,
    city,
    state,
    pincode,
    lat,
    lng,
    timezone,
    opening_hours,
    fulfillment_modes,
    delivery_radius_km,
    delivery_fee_paise,
    min_order_paise,
    status,
    rating_avg,
    rating_count
FROM public.stores
WHERE status = 'active';

CREATE OR REPLACE VIEW public_api.categories AS
SELECT
    id,
    name,
    parent_id,
    restricted,
    created_at
FROM public.categories;

CREATE OR REPLACE VIEW public_api.listing_search AS
SELECT * FROM public_api.listings;

CREATE OR REPLACE VIEW public_api.products AS
SELECT
    id,
    ean,
    name,
    brand,
    category_id,
    unit,
    pack_size,
    images,
    description,
    status,
    created_at,
    updated_at
FROM public.products;

CREATE OR REPLACE VIEW public_api.order_ratings AS
SELECT
    order_id,
    store_id,
    customer_id,
    stars,
    tags,
    comment,
    store_reply,
    store_replied_at,
    hidden,
    created_at
FROM public.order_ratings
WHERE hidden = false;

GRANT USAGE ON SCHEMA public_api TO cp_public, cp_customer, cartpilot_app;
GRANT SELECT ON ALL TABLES IN SCHEMA public_api TO cp_public, cp_customer, cartpilot_app;

ALTER ROLE cp_public SET search_path = public_api;

REVOKE ALL ON SCHEMA public FROM cp_public;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM cp_public;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM cp_public;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM cp_public;

-- ─────────────────────────────────────────────────────────────────────────────
-- 8. Platform Schema 'auth' for Security Definer Lookups
-- ─────────────────────────────────────────────────────────────────────────────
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
SET search_path = public, pg_temp
AS $$
    SELECT id, email, phone, password_hash, name,
           is_platform_admin,
           COALESCE(token_version, 0)::INT AS token_version,
           COALESCE(must_change_password, false)::BOOLEAN AS must_change_password
    FROM public.users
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
SET search_path = public, pg_temp
AS $$
    SELECT id, email, phone, name,
           is_platform_admin,
           COALESCE(token_version, 0)::INT AS token_version,
           COALESCE(must_change_password, false)::BOOLEAN AS must_change_password
    FROM public.users
    WHERE id = p_user_id;
$$;

CREATE OR REPLACE FUNCTION auth.get_user_memberships(p_user_id TEXT)
RETURNS TABLE (
    tenant_id TEXT,
    store_id TEXT,
    role TEXT
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT tenant_id, store_id, role
    FROM public.memberships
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
SET search_path = public, pg_temp
AS $$
DECLARE
    t_row RECORD;
    u_row RECORD;
BEGIN
    IF EXISTS (SELECT 1 FROM public.users WHERE lower(email) = lower(p_email)) THEN
        RAISE EXCEPTION 'An account with this email already exists';
    END IF;

    INSERT INTO public.tenants (id, name, legal_name, gstin, status)
    VALUES (p_tenant_id, p_biz_name, p_legal_name, p_gstin, p_status)
    RETURNING id, name, legal_name, status, created_at INTO t_row;

    INSERT INTO public.users (id, email, phone, password_hash, name, is_platform_admin)
    VALUES (p_user_id, lower(p_email), p_phone, p_pw_hash, p_user_name, false)
    RETURNING id, email, phone, name, is_platform_admin, created_at INTO u_row;

    INSERT INTO public.memberships (id, user_id, tenant_id, store_id, role)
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
SET search_path = public, pg_temp
AS $$
DECLARE
    c INT;
BEGIN
    SELECT count(*) INTO c
    FROM public.otp_codes
    WHERE phone = p_phone AND created_at > (now() - INTERVAL '1 hour');

    IF c >= 5 THEN
        RETURN false;
    END IF;

    INSERT INTO public.otp_codes (phone, code_hash, expires_at, attempts)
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
SET search_path = public, pg_temp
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
        FROM public.otp_codes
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
            UPDATE public.otp_codes
            SET attempts = attempts + 1
            WHERE phone = p_phone AND created_at = otp_row.created_at;
        END IF;
    END IF;

    IF NOT is_valid THEN
        RAISE EXCEPTION 'INVALID_OTP';
    END IF;

    INSERT INTO public.customers (id, phone)
    VALUES (p_cust_id, p_phone)
    ON CONFLICT (phone) DO UPDATE SET updated_at = now();

    RETURN QUERY
    SELECT c.id, c.phone, c.name, c.email, c.default_address
    FROM public.customers c
    WHERE c.phone = p_phone;
END;
$$;

GRANT USAGE ON SCHEMA auth TO cartpilot_app, cp_customer, cp_system;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO cartpilot_app, cp_customer, cp_system;

-- ─────────────────────────────────────────────────────────────────────────────
-- 9. Update Tenants Table for Cluster Routing (A8)
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS db_cluster TEXT NOT NULL DEFAULT 'main';
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS isolation_tier TEXT NOT NULL DEFAULT 'pooled';
ALTER TABLE tenants DROP CONSTRAINT IF EXISTS tenants_isolation_tier_check;
ALTER TABLE tenants ADD CONSTRAINT tenants_isolation_tier_check CHECK (isolation_tier IN ('pooled', 'silo'));

-- ─────────────────────────────────────────────────────────────────────────────
-- 10. Re-build RLS Policies (Removing app.bypass_rls Permanently)
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
    r RECORD;
    pol RECORD;
    has_store BOOLEAN;
    app_expr TEXT;
BEGIN
    -- Loop through all tables in public with a tenant_id column
    FOR r IN
        SELECT c.relname AS tbl,
               EXISTS (
                   SELECT 1 FROM information_schema.columns col
                   WHERE col.table_schema = 'public' AND col.table_name = c.relname AND col.column_name = 'store_id'
               ) AS has_store
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind = 'r'
          AND EXISTS (
              SELECT 1 FROM information_schema.columns col
              WHERE col.table_schema = 'public' AND col.table_name = c.relname AND col.column_name = 'tenant_id'
          )
    LOOP
        -- Drop all existing policies on this table
        FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = r.tbl LOOP
            EXECUTE format('DROP POLICY %I ON public.%I;', pol.policyname, r.tbl);
        END LOOP;

        -- Attach enforce_tenant trigger
        EXECUTE format('DROP TRIGGER IF EXISTS trg_enforce_tenant_%I ON public.%I;', r.tbl, r.tbl);
        IF r.has_store THEN
            EXECUTE format('CREATE TRIGGER trg_enforce_tenant_%I BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION sec.enforce_tenant(''has_store'');', r.tbl, r.tbl);
        ELSE
            EXECUTE format('CREATE TRIGGER trg_enforce_tenant_%I BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION sec.enforce_tenant(''tenant_only'');', r.tbl, r.tbl);
        END IF;

        -- Build policy expression for cartpilot_app
        IF r.tbl = 'stores' THEN
            app_expr := 'tenant_id = (SELECT sec.ctx_tenant()) AND ((SELECT sec.ctx_store()) IS NULL OR id = (SELECT sec.ctx_store()))';
        ELSIF r.tbl = 'memberships' THEN
            app_expr := 'tenant_id = (SELECT sec.ctx_tenant()) AND ((SELECT sec.ctx_store()) IS NULL OR store_id IS NULL OR store_id = (SELECT sec.ctx_store()))';
        ELSIF r.has_store THEN
            app_expr := 'tenant_id = (SELECT sec.ctx_tenant()) AND ((SELECT sec.ctx_store()) IS NULL OR store_id IS NULL OR store_id = (SELECT sec.ctx_store()))';
        ELSE
            app_expr := 'tenant_id = (SELECT sec.ctx_tenant())';
        END IF;

        -- Create role-specific policy for cartpilot_app
        EXECUTE format(
            'CREATE POLICY %I ON public.%I FOR ALL TO cartpilot_app USING (%s) WITH CHECK (%s);',
            r.tbl || '_app_isolation', r.tbl, app_expr, app_expr
        );

        -- Create role-specific policy for cp_system (unrestricted worker/system transactions)
        EXECUTE format(
            'CREATE POLICY %I ON public.%I FOR ALL TO cp_system USING (true) WITH CHECK (true);',
            r.tbl || '_system_isolation', r.tbl
        );

        -- Force RLS even for table owners
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', r.tbl);
        EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', r.tbl);
    END LOOP;
END
$$;

-- Table 'tenants' policy (tenant_id is the primary key 'id')
DROP POLICY IF EXISTS tenants_isolation ON public.tenants;
DROP POLICY IF EXISTS tenants_tenant_isolation ON public.tenants;
DROP POLICY IF EXISTS tenants_app_isolation ON public.tenants;
DROP POLICY IF EXISTS tenants_system_isolation ON public.tenants;

CREATE POLICY tenants_app_isolation ON public.tenants
FOR ALL TO cartpilot_app
USING (id = (SELECT sec.ctx_tenant()))
WITH CHECK (id = (SELECT sec.ctx_tenant()));

CREATE POLICY tenants_system_isolation ON public.tenants
FOR ALL TO cp_system
USING (true)
WITH CHECK (true);

ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants FORCE ROW LEVEL SECURITY;

-- ─────────────────────────────────────────────────────────────────────────────
-- 11. Platform Tables RLS (users, customers, customer_addresses, otp_codes)
-- ─────────────────────────────────────────────────────────────────────────────
-- users table
DROP POLICY IF EXISTS users_isolation ON public.users;
DROP POLICY IF EXISTS users_app_isolation ON public.users;
DROP POLICY IF EXISTS users_system_isolation ON public.users;

CREATE POLICY users_app_isolation ON public.users
FOR ALL TO cartpilot_app
USING (
    id = (SELECT sec.ctx_user())
    OR EXISTS (
        SELECT 1 FROM public.memberships m
        WHERE m.user_id = users.id
          AND m.tenant_id = (SELECT sec.ctx_tenant())
          AND ((SELECT sec.ctx_store()) IS NULL OR m.store_id IS NULL OR m.store_id = (SELECT sec.ctx_store()))
    )
)
WITH CHECK (
    id = (SELECT sec.ctx_user())
);

CREATE POLICY users_system_isolation ON public.users
FOR ALL TO cp_system
USING (true)
WITH CHECK (true);

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users FORCE ROW LEVEL SECURITY;

-- customers table
DROP POLICY IF EXISTS customers_customer_isolation ON public.customers;
DROP POLICY IF EXISTS customers_app_isolation ON public.customers;
DROP POLICY IF EXISTS customers_system_isolation ON public.customers;

CREATE POLICY customers_customer_isolation ON public.customers
FOR ALL TO cp_customer
USING (id = (SELECT sec.ctx_customer()))
WITH CHECK (id = (SELECT sec.ctx_customer()));

CREATE POLICY customers_app_isolation ON public.customers
FOR SELECT TO cartpilot_app
USING (
    EXISTS (
        SELECT 1 FROM public.orders o
        WHERE o.customer_id = customers.id
          AND o.tenant_id = (SELECT sec.ctx_tenant())
          AND ((SELECT sec.ctx_store()) IS NULL OR o.store_id = (SELECT sec.ctx_store()))
    )
);

CREATE POLICY customers_system_isolation ON public.customers
FOR ALL TO cp_system
USING (true)
WITH CHECK (true);

ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers FORCE ROW LEVEL SECURITY;

-- customer_addresses table
DROP POLICY IF EXISTS customer_addresses_isolation ON public.customer_addresses;
DROP POLICY IF EXISTS customer_addresses_customer_isolation ON public.customer_addresses;
DROP POLICY IF EXISTS customer_addresses_system_isolation ON public.customer_addresses;

CREATE POLICY customer_addresses_customer_isolation ON public.customer_addresses
FOR ALL TO cp_customer
USING (customer_id = (SELECT sec.ctx_customer()))
WITH CHECK (customer_id = (SELECT sec.ctx_customer()));

CREATE POLICY customer_addresses_system_isolation ON public.customer_addresses
FOR ALL TO cp_system
USING (true)
WITH CHECK (true);

ALTER TABLE public.customer_addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_addresses FORCE ROW LEVEL SECURITY;

-- otp_codes table
DROP POLICY IF EXISTS otp_codes_system_isolation ON public.otp_codes;

CREATE POLICY otp_codes_system_isolation ON public.otp_codes
FOR ALL TO cp_system
USING (true)
WITH CHECK (true);

ALTER TABLE public.otp_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.otp_codes FORCE ROW LEVEL SECURITY;

-- Orders policies for cp_customer
DROP POLICY IF EXISTS orders_customer_isolation ON public.orders;
CREATE POLICY orders_customer_isolation ON public.orders
FOR ALL TO cp_customer
USING (customer_id = (SELECT sec.ctx_customer()))
WITH CHECK (customer_id = (SELECT sec.ctx_customer()));

DROP POLICY IF EXISTS order_items_customer_isolation ON public.order_items;
CREATE POLICY order_items_customer_isolation ON public.order_items
FOR ALL TO cp_customer
USING (
    EXISTS (
        SELECT 1 FROM public.orders o
        WHERE o.id = order_items.order_id
          AND o.customer_id = (SELECT sec.ctx_customer())
    )
);

DROP POLICY IF EXISTS order_events_customer_isolation ON public.order_events;
CREATE POLICY order_events_customer_isolation ON public.order_events
FOR SELECT TO cp_customer
USING (
    EXISTS (
        SELECT 1 FROM public.orders o
        WHERE o.id = order_events.order_id
          AND o.customer_id = (SELECT sec.ctx_customer())
    )
);

-- ─────────────────────────────────────────────────────────────────────────────
-- 12. Permissions Grant to Database Roles
-- ─────────────────────────────────────────────────────────────────────────────
GRANT USAGE ON SCHEMA public TO cartpilot_app, cp_customer, cp_system;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO cartpilot_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO cp_system;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO cartpilot_app, cp_system;

-- Immutable tables: cartpilot_app cannot update or delete history
REVOKE UPDATE, DELETE, TRUNCATE ON public.stock_movements FROM cartpilot_app;
REVOKE UPDATE, DELETE, TRUNCATE ON public.order_events FROM cartpilot_app;

-- cp_customer table grants
GRANT SELECT, INSERT, UPDATE ON public.customers TO cp_customer;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.customer_addresses TO cp_customer;
GRANT SELECT, INSERT, UPDATE ON public.orders TO cp_customer;
GRANT SELECT, INSERT, UPDATE ON public.order_items TO cp_customer;
GRANT SELECT ON public.order_events TO cp_customer;
GRANT SELECT ON public.stores TO cp_customer;
GRANT SELECT ON public.products TO cp_customer;
GRANT SELECT ON public.categories TO cp_customer;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO cp_customer;

-- Table ownership to cp_migrator
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN SELECT schemaname, tablename FROM pg_tables WHERE schemaname IN ('public', 'sec', 'legacy') LOOP
        EXECUTE format('ALTER TABLE %I.%I OWNER TO cp_migrator;', r.schemaname, r.tablename);
    END LOOP;
END
$$;
