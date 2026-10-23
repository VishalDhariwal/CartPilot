-- ============================================================================
-- CartPilot Store Platform Core Schema
-- Migration: 002_platform_core.sql
-- ============================================================================

-- Extensions
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- 5.1 Tenancy and Identity
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS tenants (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    legal_name TEXT NOT NULL,
    gstin TEXT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'suspended')) DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NULL,
    phone TEXT UNIQUE NULL,
    password_hash TEXT NULL,
    name TEXT NOT NULL,
    is_platform_admin BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS stores (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    slug TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    address_line TEXT NOT NULL,
    city TEXT NOT NULL,
    state TEXT NOT NULL,
    pincode TEXT NOT NULL,
    lat DOUBLE PRECISION NULL,
    lng DOUBLE PRECISION NULL,
    timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    opening_hours JSONB NOT NULL DEFAULT '{}'::jsonb,
    fulfillment_modes JSONB NOT NULL DEFAULT '["pickup"]'::jsonb,
    delivery_radius_km NUMERIC NULL,
    delivery_fee_paise BIGINT NOT NULL DEFAULT 0,
    min_order_paise BIGINT NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (status IN ('draft', 'live', 'paused', 'closed')) DEFAULT 'draft',
    settings JSONB NOT NULL DEFAULT '{"default_online_buffer": 1, "few_left_threshold": 5, "hide_out_of_stock_online": false, "auto_list_on_import": true, "payment_ttl_minutes": 15, "reserve_hold_minutes": 120, "allow_restricted_categories": false}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_stores_tenant ON stores(tenant_id);

CREATE TABLE IF NOT EXISTS memberships (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NULL REFERENCES stores(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'staff')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(user_id, tenant_id, store_id)
);
CREATE INDEX IF NOT EXISTS idx_memberships_user ON memberships(user_id);
CREATE INDEX IF NOT EXISTS idx_memberships_tenant ON memberships(tenant_id);
CREATE INDEX IF NOT EXISTS idx_memberships_store ON memberships(store_id);

CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    phone TEXT UNIQUE NOT NULL,
    name TEXT NULL,
    email TEXT NULL,
    default_address JSONB NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS otp_codes (
    phone TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    attempts INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (phone, created_at)
);
CREATE INDEX IF NOT EXISTS idx_otp_codes_phone ON otp_codes(phone, expires_at DESC);

-- ---------------------------------------------------------------------------
-- 5.2 Master Catalog (Global)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    parent_id TEXT NULL REFERENCES categories(id) ON DELETE SET NULL,
    restricted BOOLEAN NOT NULL DEFAULT false,
    default_online_buffer INT NOT NULL DEFAULT 1,
    few_left_threshold INT NOT NULL DEFAULT 5,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    ean TEXT UNIQUE NULL,
    name TEXT NOT NULL,
    brand TEXT NULL,
    category_id TEXT NOT NULL REFERENCES categories(id),
    unit TEXT NOT NULL CHECK (unit IN ('piece', 'g', 'ml')),
    pack_size INT NULL,
    images JSONB NOT NULL DEFAULT '[]'::jsonb,
    description TEXT NULL,
    attributes JSONB NOT NULL DEFAULT '{}'::jsonb,
    embedding TEXT NULL,
    status TEXT NOT NULL CHECK (status IN ('verified', 'pending_review')) DEFAULT 'pending_review',
    created_by_tenant_id TEXT NULL,
    normalized_key TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_products_name_trgm ON products USING gin (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_products_normalized_key ON products (normalized_key);
CREATE INDEX IF NOT EXISTS idx_products_category ON products (category_id);

-- ---------------------------------------------------------------------------
-- 5.3 Store Products and Listings
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS store_products (
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    store_sku TEXT NULL,
    price_paise BIGINT NOT NULL,
    mrp_paise BIGINT NULL,
    cost_paise BIGINT NULL,
    tax_rate_bps INT NOT NULL DEFAULT 0,
    listed BOOLEAN NOT NULL DEFAULT false,
    online_price_paise BIGINT NULL,
    max_online_qty INT NULL,
    online_buffer INT NULL,
    reorder_point INT NULL,
    reorder_qty INT NULL,
    preferred_supplier_id TEXT NULL,
    active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (store_id, product_id)
);
CREATE INDEX IF NOT EXISTS idx_store_products_tenant ON store_products(tenant_id);
CREATE INDEX IF NOT EXISTS idx_store_products_listed ON store_products(store_id, listed) WHERE listed = true;

-- ---------------------------------------------------------------------------
-- 5.4 Inventory Ledger & Reservations
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS stock_levels (
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    on_hand INT NOT NULL DEFAULT 0,
    reserved INT NOT NULL DEFAULT 0 CHECK (reserved >= 0),
    version BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (store_id, product_id)
);
CREATE INDEX IF NOT EXISTS idx_stock_levels_tenant ON stock_levels(tenant_id);

CREATE TABLE IF NOT EXISTS store_chain_heads (
    store_id TEXT PRIMARY KEY REFERENCES stores(id) ON DELETE CASCADE,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    last_hash TEXT NOT NULL,
    last_movement_id TEXT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_store_chain_heads_tenant ON store_chain_heads(tenant_id);

CREATE TABLE IF NOT EXISTS stock_movements (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    qty_delta INT NOT NULL CHECK (qty_delta <> 0),
    type TEXT NOT NULL CHECK (type IN (
        'OPENING', 'RECEIPT', 'SALE_POS', 'SALE_ONLINE', 'RETURN',
        'ADJUSTMENT_COUNT', 'DAMAGE', 'EXPIRED', 'TRANSFER_OUT', 'TRANSFER_IN'
    )),
    batch_id TEXT NULL,
    unit_cost_paise BIGINT NULL,
    ref_type TEXT NULL,
    ref_id TEXT NULL,
    reason TEXT NULL,
    actor_type TEXT CHECK (actor_type IN ('user', 'customer', 'agent', 'system', 'pos')),
    actor_id TEXT NULL,
    idempotency_key TEXT NOT NULL,
    prev_hash TEXT NOT NULL,
    hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (store_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_stock_movements_store_product ON stock_movements (store_id, product_id, created_at);
CREATE INDEX IF NOT EXISTS idx_stock_movements_store_type ON stock_movements (store_id, type, created_at);
CREATE INDEX IF NOT EXISTS idx_stock_movements_tenant ON stock_movements(tenant_id);

-- Enforce Invariant I8: stock_movements is append-only (no UPDATE or DELETE)
CREATE OR REPLACE FUNCTION prevent_stock_movement_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'stock_movements is append-only. UPDATE and DELETE operations are forbidden.';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_stock_movements_immutable ON stock_movements;
CREATE TRIGGER trg_stock_movements_immutable
    BEFORE UPDATE OR DELETE ON stock_movements
    FOR EACH ROW EXECUTE FUNCTION prevent_stock_movement_mutation();

CREATE TABLE IF NOT EXISTS reservations (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    order_id TEXT NOT NULL,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    qty INT NOT NULL CHECK (qty > 0),
    status TEXT NOT NULL CHECK (status IN ('active', 'converted', 'released', 'expired')),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_reservations_status_expires ON reservations (status, expires_at);
CREATE INDEX IF NOT EXISTS idx_reservations_order ON reservations (order_id);
CREATE INDEX IF NOT EXISTS idx_reservations_tenant ON reservations (tenant_id);

-- ---------------------------------------------------------------------------
-- 5.5 Orders, POS, Outbox, Webhooks, Search Read Model
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    customer_id TEXT NULL REFERENCES customers(id) ON DELETE SET NULL,
    channel TEXT NOT NULL CHECK (channel IN ('web', 'mcp_agent')),
    fulfillment TEXT NOT NULL CHECK (fulfillment IN ('pickup', 'delivery', 'reserve')),
    status TEXT NOT NULL,
    subtotal_paise BIGINT NOT NULL,
    delivery_fee_paise BIGINT NOT NULL DEFAULT 0,
    discount_paise BIGINT NOT NULL DEFAULT 0,
    total_paise BIGINT NOT NULL,
    payment_status TEXT NOT NULL CHECK (payment_status IN ('unpaid', 'paid', 'refund_pending', 'refunded', 'pay_at_store')),
    razorpay_order_id TEXT NULL,
    razorpay_payment_id TEXT NULL,
    pickup_code TEXT NULL,
    delivery_address JSONB NULL,
    slot_start TIMESTAMPTZ NULL,
    slot_end TIMESTAMPTZ NULL,
    expires_at TIMESTAMPTZ NULL,
    idempotency_key TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (customer_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_orders_tenant_store ON orders(tenant_id, store_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);

CREATE TABLE IF NOT EXISTS order_items (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id),
    name_snapshot TEXT NOT NULL,
    qty INT NOT NULL CHECK (qty > 0),
    unit_price_paise BIGINT NOT NULL,
    line_total_paise BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);

CREATE TABLE IF NOT EXISTS order_events (
    id BIGSERIAL PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    from_status TEXT NULL,
    to_status TEXT NOT NULL,
    actor_type TEXT NOT NULL,
    actor_id TEXT NULL,
    note TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_order_events_order ON order_events(order_id);

CREATE TABLE IF NOT EXISTS pos_sales (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    cashier_user_id TEXT NOT NULL REFERENCES users(id),
    client_txn_id TEXT NOT NULL,
    total_paise BIGINT NOT NULL,
    payment_mode TEXT NOT NULL CHECK (payment_mode IN ('cash', 'upi', 'card')),
    order_id TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (store_id, client_txn_id)
);
CREATE INDEX IF NOT EXISTS idx_pos_sales_tenant_store ON pos_sales(tenant_id, store_id);

CREATE TABLE IF NOT EXISTS pos_sale_items (
    id TEXT PRIMARY KEY,
    pos_sale_id TEXT NOT NULL REFERENCES pos_sales(id) ON DELETE CASCADE,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id),
    qty INT NOT NULL CHECK (qty > 0),
    unit_price_paise BIGINT NOT NULL,
    line_total_paise BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pos_sale_items_sale ON pos_sale_items(pos_sale_id);

CREATE TABLE IF NOT EXISTS outbox (
    id BIGSERIAL PRIMARY KEY,
    aggregate_type TEXT NOT NULL,
    aggregate_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    processed_at TIMESTAMPTZ NULL,
    attempts INT NOT NULL DEFAULT 0,
    last_error TEXT NULL
);
CREATE INDEX IF NOT EXISTS idx_outbox_unprocessed ON outbox (processed_at) WHERE processed_at IS NULL;

CREATE TABLE IF NOT EXISTS processed_webhooks (
    provider TEXT NOT NULL,
    event_id TEXT NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (provider, event_id)
);

CREATE TABLE IF NOT EXISTS import_jobs (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    source TEXT NOT NULL,
    filename TEXT NOT NULL,
    total_rows INT NOT NULL DEFAULT 0,
    summary JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_import_jobs_store ON import_jobs(store_id);

CREATE TABLE IF NOT EXISTS import_rows (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES import_jobs(id) ON DELETE CASCADE,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    row_no INT NOT NULL,
    raw JSONB NOT NULL,
    match_type TEXT NOT NULL CHECK (match_type IN ('ean', 'exact_key', 'suggested', 'new', 'error')),
    matched_product_id TEXT NULL,
    suggestions JSONB NULL,
    resolution TEXT NULL,
    error TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_import_rows_job ON import_rows(job_id);

CREATE TABLE IF NOT EXISTS listing_search (
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    tenant_id TEXT NOT NULL,
    store_slug TEXT NOT NULL,
    store_name TEXT NOT NULL,
    store_lat DOUBLE PRECISION NULL,
    store_lng DOUBLE PRECISION NULL,
    store_status TEXT NOT NULL,
    product_name TEXT NOT NULL,
    brand TEXT NULL,
    category_id TEXT NOT NULL,
    category_name TEXT NOT NULL,
    image_url TEXT NULL,
    price_paise BIGINT NOT NULL,
    availability TEXT NOT NULL CHECK (availability IN ('in_stock', 'few_left', 'out_of_stock')),
    available_qty INT NOT NULL,
    visible BOOLEAN NOT NULL DEFAULT false,
    search_tsv TSVECTOR NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (store_id, product_id)
);
CREATE INDEX IF NOT EXISTS idx_listing_search_tsv ON listing_search USING gin (search_tsv);
CREATE INDEX IF NOT EXISTS idx_listing_search_trgm ON listing_search USING gin (product_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_listing_search_visible_category ON listing_search (visible, category_id);
CREATE INDEX IF NOT EXISTS idx_listing_search_store ON listing_search (store_slug) WHERE visible = true;

CREATE TABLE IF NOT EXISTS reconciliation_runs (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ NULL,
    ok BOOLEAN NOT NULL,
    mismatches JSONB NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_reconciliation_runs_store ON reconciliation_runs(store_id, started_at DESC);

CREATE TABLE IF NOT EXISTS count_sessions (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('open', 'applied', 'cancelled')) DEFAULT 'open',
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    applied_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS idx_count_sessions_store ON count_sessions(store_id);

CREATE TABLE IF NOT EXISTS count_lines (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES count_sessions(id) ON DELETE CASCADE,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id),
    counted_qty INT NOT NULL,
    expected_on_hand_at_apply INT NULL,
    delta INT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (session_id, product_id)
);

-- ---------------------------------------------------------------------------
-- 5.6 Seed Standard Indian Retail Categories
-- ---------------------------------------------------------------------------

INSERT INTO categories (id, name, parent_id, restricted, default_online_buffer, few_left_threshold) VALUES
    ('cat_grocery', 'Grocery & Staples', NULL, false, 2, 5),
    ('cat_dairy', 'Dairy & Breakfast', NULL, false, 2, 5),
    ('cat_beverages', 'Beverages', NULL, false, 1, 5),
    ('cat_snacks', 'Snacks & Munchies', NULL, false, 2, 5),
    ('cat_personal_care', 'Personal Care', NULL, false, 1, 4),
    ('cat_household', 'Household Care', NULL, false, 1, 4),
    ('cat_baby_care', 'Baby Care', NULL, false, 1, 3),
    ('cat_stationery', 'Stationery & Office', NULL, false, 1, 5),
    ('cat_electronics', 'Electronics Accessories', NULL, false, 1, 3),
    ('cat_pharma', 'Pharma', NULL, true, 2, 5),
    ('cat_tobacco', 'Tobacco & Pan', NULL, true, 0, 5),
    ('cat_alcohol', 'Alcohol', NULL, true, 0, 5)
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 5.7 Row-Level Security (RLS) Policies
-- ---------------------------------------------------------------------------

-- Tenants Table (checks id = app.tenant_id)
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenants_tenant_isolation ON tenants;
CREATE POLICY tenants_tenant_isolation ON tenants
    AS PERMISSIVE FOR ALL
    USING (current_setting('app.bypass_rls', true) = 'on' OR id = current_setting('app.tenant_id', true))
    WITH CHECK (current_setting('app.bypass_rls', true) = 'on' OR id = current_setting('app.tenant_id', true));

-- Generic macro for tables carrying tenant_id
DO $$
DECLARE
    tbl text;
    tenant_tables text[] := ARRAY[
        'stores', 'memberships', 'store_products', 'stock_levels',
        'store_chain_heads', 'stock_movements', 'reservations',
        'orders', 'order_items', 'order_events',
        'pos_sales', 'pos_sale_items',
        'import_jobs', 'import_rows',
        'reconciliation_runs', 'count_sessions', 'count_lines'
    ];
BEGIN
    FOREACH tbl IN ARRAY tenant_tables LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I;', tbl || '_tenant_isolation', tbl);
        EXECUTE format(
            'CREATE POLICY %I ON %I AS PERMISSIVE FOR ALL ' ||
            'USING (current_setting(''app.bypass_rls'', true) = ''on'' OR tenant_id = current_setting(''app.tenant_id'', true)) ' ||
            'WITH CHECK (current_setting(''app.bypass_rls'', true) = ''on'' OR tenant_id = current_setting(''app.tenant_id'', true));',
            tbl || '_tenant_isolation', tbl
        );
    END LOOP;
END
$$;

-- Application DB Role setup (non-superuser for RLS enforcement)
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'cartpilot_app') THEN
        CREATE ROLE cartpilot_app WITH LOGIN PASSWORD 'cartpilot_pass';
    END IF;
EXCEPTION
    WHEN duplicate_object THEN NULL;
    WHEN insufficient_privilege THEN NULL;
END
$$;

DO $$
BEGIN
    GRANT USAGE ON SCHEMA public TO cartpilot_app;
    GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO cartpilot_app;
    GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO cartpilot_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO cartpilot_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO cartpilot_app;
EXCEPTION
    WHEN insufficient_privilege THEN NULL;
END
$$;
