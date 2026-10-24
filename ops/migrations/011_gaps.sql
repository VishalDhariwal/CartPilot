-- Migration 011: Closing the Gaps from Requirements Check (Spec 13)
-- Covers:
-- 1. stores: rating_avg, rating_count
-- 2. order_ratings (customer reviews on completed orders)
-- 3. order_issues (customer problems/help on orders)
-- 4. worker_heartbeats (monitoring and readyz check)
-- 5. push_subscriptions (web push order alerts)
-- 6. users: token_version, must_change_password
-- 7. customer_addresses (saved delivery addresses)
-- 8. supplier_returns (goods returned to supplier reducing dues)
-- 9. listing_search index enhancements
-- 10. RLS policies and grants

-- 1. stores ratings summary
ALTER TABLE stores
    ADD COLUMN IF NOT EXISTS rating_avg NUMERIC(2,1) NULL,
    ADD COLUMN IF NOT EXISTS rating_count INT NOT NULL DEFAULT 0;

-- 2. order_ratings
CREATE TABLE IF NOT EXISTS order_ratings (
    order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    stars SMALLINT NOT NULL CHECK (stars BETWEEN 1 AND 5),
    tags TEXT[] NOT NULL DEFAULT '{}',
    comment TEXT NULL,
    store_reply TEXT NULL,
    store_replied_at TIMESTAMPTZ NULL,
    hidden BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_order_ratings_store ON order_ratings(store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_order_ratings_customer ON order_ratings(customer_id);

-- 3. order_issues
CREATE TABLE IF NOT EXISTS order_issues (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('missing_item','wrong_item','damaged_item','quality','late','other')),
    item_ids TEXT[] NULL,
    message TEXT NOT NULL,
    photo_url TEXT NULL,
    status TEXT NOT NULL CHECK (status IN ('open','in_progress','resolved','closed')) DEFAULT 'open',
    resolution TEXT NULL CHECK (resolution IN ('replaced','delivered_missing','apology','not_valid','other') OR resolution IS NULL),
    store_note TEXT NULL,
    resolved_by TEXT NULL,
    resolved_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_order_issues_store_status ON order_issues(store_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_order_issues_order ON order_issues(order_id);
CREATE INDEX IF NOT EXISTS idx_order_issues_customer ON order_issues(customer_id);

-- 4. worker_heartbeats
CREATE TABLE IF NOT EXISTS worker_heartbeats (
    name TEXT PRIMARY KEY,
    last_beat_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    details JSONB NOT NULL DEFAULT '{}'::jsonb
);

-- 5. push_subscriptions
CREATE TABLE IF NOT EXISTS push_subscriptions (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    user_agent TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_ok_at TIMESTAMPTZ NULL,
    disabled_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS idx_push_subs_store ON push_subscriptions(store_id);

-- 6. users staff auth additions
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;

-- 7. customer_addresses
CREATE TABLE IF NOT EXISTS customer_addresses (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    label TEXT NOT NULL DEFAULT 'Home',
    line1 TEXT NOT NULL,
    landmark TEXT NULL,
    city TEXT NOT NULL,
    pincode TEXT NOT NULL,
    lat NUMERIC(9,6) NULL,
    lng NUMERIC(9,6) NULL,
    is_default BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_customer_addresses_cust ON customer_addresses(customer_id);

-- 8. supplier_returns
CREATE TABLE IF NOT EXISTS supplier_returns (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    supplier_id TEXT NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
    items JSONB NOT NULL DEFAULT '[]'::jsonb,
    value_paise BIGINT NOT NULL CHECK (value_paise >= 0),
    note TEXT NULL,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_supplier_returns_store ON supplier_returns(store_id, supplier_id, created_at DESC);

-- 9. listing_search index enhancements
CREATE INDEX IF NOT EXISTS idx_listing_search_vis_status_cat ON listing_search (visible, store_status, category_id);
CREATE INDEX IF NOT EXISTS idx_listing_search_coords ON listing_search (store_lat, store_lng) WHERE visible;

-- 10. Row-level security for store-isolated tables
DO $$
DECLARE
    tbl text;
    store_expr text := 'current_setting(''app.bypass_rls'', true) = ''on'' OR (tenant_id = current_setting(''app.tenant_id'', true) AND (COALESCE(current_setting(''app.store_id'', true), '''') = '''' OR store_id = current_setting(''app.store_id'', true)))';
BEGIN
    FOREACH tbl IN ARRAY ARRAY['order_ratings', 'order_issues', 'push_subscriptions', 'supplier_returns'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I;', tbl || '_isolation', tbl);
        EXECUTE format('CREATE POLICY %I ON %I AS PERMISSIVE FOR ALL USING (%s) WITH CHECK (%s);',
                       tbl || '_isolation', tbl, store_expr, store_expr);
    END LOOP;

    -- customer_addresses RLS: by bypass_rls or customer_id
    ALTER TABLE customer_addresses ENABLE ROW LEVEL SECURITY;
    ALTER TABLE customer_addresses FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS customer_addresses_isolation ON customer_addresses;
    CREATE POLICY customer_addresses_isolation ON customer_addresses AS PERMISSIVE FOR ALL
        USING (current_setting('app.bypass_rls', true) = 'on' OR customer_id = current_setting('app.customer_id', true))
        WITH CHECK (current_setting('app.bypass_rls', true) = 'on' OR customer_id = current_setting('app.customer_id', true));

    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'cartpilot_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON order_ratings, order_issues, push_subscriptions, customer_addresses, supplier_returns TO cartpilot_app;
        GRANT SELECT, INSERT, UPDATE, DELETE ON worker_heartbeats TO cartpilot_app;
    END IF;
END
$$;
