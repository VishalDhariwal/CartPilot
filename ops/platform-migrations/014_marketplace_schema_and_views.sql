-- =============================================================================
-- Migration: ops/platform-migrations/014_marketplace_schema_and_views.sql
-- Description:
--   1. Updates identity.v_public_stores to include full store metadata and live stores.
--   2. Updates market.store_directory schema and backfills from identity.stores.
--   3. Backfills market.ratable_orders from core.orders.
--   4. Updates RLS policies on market.listing_search, market.store_directory,
--      market.order_ratings, and market.ratable_orders for public/customer access.
--   5. Ensures schema grants for svc_market, cp_public, and cp_customer.
-- =============================================================================

-- 1. Published View: identity.v_public_stores
CREATE OR REPLACE VIEW identity.v_public_stores AS
SELECT
    id,
    tenant_id,
    slug,
    name,
    phone,
    address_line,
    city,
    state,
    pincode,
    lat,
    lng,
    status,
    settings,
    timezone,
    opening_hours,
    fulfillment_modes,
    delivery_radius_km,
    delivery_fee_paise,
    min_order_paise,
    rating_avg,
    rating_count,
    created_at,
    updated_at
FROM identity.stores
WHERE status IN ('live', 'active');

ALTER VIEW identity.v_public_stores OWNER TO cp_migrator;
GRANT SELECT ON identity.v_public_stores TO svc_market, svc_monolith, cartpilot_app, cp_public, cp_customer;

-- 2. market.store_directory columns & backfill
ALTER TABLE market.store_directory ADD COLUMN IF NOT EXISTS timezone TEXT;
ALTER TABLE market.store_directory ADD COLUMN IF NOT EXISTS opening_hours JSONB;
ALTER TABLE market.store_directory ADD COLUMN IF NOT EXISTS fulfillment_modes JSONB;
ALTER TABLE market.store_directory ADD COLUMN IF NOT EXISTS delivery_radius_km NUMERIC;
ALTER TABLE market.store_directory ADD COLUMN IF NOT EXISTS delivery_fee_paise BIGINT;
ALTER TABLE market.store_directory ADD COLUMN IF NOT EXISTS min_order_paise BIGINT;
ALTER TABLE market.store_directory ADD COLUMN IF NOT EXISTS rating_avg NUMERIC;
ALTER TABLE market.store_directory ADD COLUMN IF NOT EXISTS rating_count INTEGER;

INSERT INTO market.store_directory (
    store_id, tenant_id, slug, name, phone, address_line, city, state, pincode,
    lat, lng, status, settings, timezone, opening_hours, fulfillment_modes,
    delivery_radius_km, delivery_fee_paise, min_order_paise, rating_avg, rating_count, updated_at
)
SELECT
    id, tenant_id, slug, name, phone, address_line, city, state, pincode,
    lat, lng, status, settings, timezone, opening_hours, fulfillment_modes,
    delivery_radius_km, delivery_fee_paise, min_order_paise, rating_avg, rating_count, updated_at
FROM identity.stores
WHERE status IN ('live', 'active')
ON CONFLICT (store_id) DO UPDATE SET
    slug = EXCLUDED.slug,
    name = EXCLUDED.name,
    phone = EXCLUDED.phone,
    address_line = EXCLUDED.address_line,
    city = EXCLUDED.city,
    state = EXCLUDED.state,
    pincode = EXCLUDED.pincode,
    lat = EXCLUDED.lat,
    lng = EXCLUDED.lng,
    status = EXCLUDED.status,
    settings = EXCLUDED.settings,
    timezone = EXCLUDED.timezone,
    opening_hours = EXCLUDED.opening_hours,
    fulfillment_modes = EXCLUDED.fulfillment_modes,
    delivery_radius_km = EXCLUDED.delivery_radius_km,
    delivery_fee_paise = EXCLUDED.delivery_fee_paise,
    min_order_paise = EXCLUDED.min_order_paise,
    rating_avg = EXCLUDED.rating_avg,
    rating_count = EXCLUDED.rating_count,
    updated_at = EXCLUDED.updated_at;

-- 3. market.ratable_orders backfill
INSERT INTO market.ratable_orders (order_id, customer_id, store_id, completed_at, created_at)
SELECT id, customer_id, store_id, updated_at, created_at
FROM core.orders
WHERE status = 'COMPLETED'
ON CONFLICT (order_id) DO NOTHING;

-- 4. RLS Policies on Market Tables
DO $$
BEGIN
    -- market.listing_search (Public read model for catalog search)
    DROP POLICY IF EXISTS listing_search_market_isolation ON market.listing_search;
    CREATE POLICY listing_search_market_isolation ON market.listing_search
    FOR ALL TO svc_market, svc_monolith, cartpilot_app, cp_public, cp_customer, cp_system
    USING (true)
    WITH CHECK (tenant_id = (SELECT sec.ctx_tenant()) OR current_user IN ('cp_system', 'cp_migrator'));

    -- market.store_directory (Public store directory)
    DROP POLICY IF EXISTS store_directory_isolation ON market.store_directory;
    CREATE POLICY store_directory_isolation ON market.store_directory
    FOR ALL TO cartpilot_app, svc_monolith, svc_market, cp_public, cp_customer, cp_system
    USING (true)
    WITH CHECK (tenant_id = (SELECT sec.ctx_tenant()) OR current_user IN ('cp_system', 'cp_migrator'));

    -- market.ratable_orders
    ALTER TABLE market.ratable_orders ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS ratable_orders_isolation ON market.ratable_orders;
    CREATE POLICY ratable_orders_isolation ON market.ratable_orders
    FOR ALL TO cartpilot_app, svc_monolith, svc_market, cp_customer, cp_system
    USING (true)
    WITH CHECK (true);

    -- market.order_ratings (Public reads of unhidden reviews + customer rating submissions)
    DROP POLICY IF EXISTS order_ratings_market_read ON market.order_ratings;
    CREATE POLICY order_ratings_market_read ON market.order_ratings
    FOR SELECT TO svc_market, svc_monolith, cp_public, cp_customer
    USING (hidden = false OR customer_id = (SELECT sec.ctx_customer()));

    DROP POLICY IF EXISTS order_ratings_market_write ON market.order_ratings;
    CREATE POLICY order_ratings_market_write ON market.order_ratings
    FOR ALL TO svc_market, svc_monolith
    USING (true)
    WITH CHECK (true);
END;
$$;

-- 5. Role Grants
DO $$
BEGIN
    -- Ensure svc_market search_path
    ALTER ROLE svc_market SET search_path = market, sec, public;

    GRANT USAGE ON SCHEMA market TO svc_market, svc_monolith, cartpilot_app, cp_public, cp_customer;
    GRANT USAGE ON SCHEMA identity TO svc_market, cp_public, cp_customer;

    GRANT ALL ON ALL TABLES IN SCHEMA market TO svc_market, svc_monolith;
    GRANT ALL ON ALL SEQUENCES IN SCHEMA market TO svc_market, svc_monolith;

    GRANT SELECT ON market.listing_search, market.store_directory, market.order_ratings TO cp_public;
    GRANT SELECT, INSERT, UPDATE ON market.order_ratings TO cp_customer;
    GRANT SELECT ON market.ratable_orders, market.listing_search, market.store_directory TO cp_customer;
END;
$$;
