-- =============================================================================
-- Migration 016: Attach Worker RLS Policies for Outbox and Market Read Models
-- Spec 16 §5 & Track 4
-- =============================================================================

-- 1. Identity & Market Outbox Worker Policies
DROP POLICY IF EXISTS outbox_worker_policy ON identity.outbox;
CREATE POLICY outbox_worker_policy ON identity.outbox
    FOR ALL TO svc_worker_core, svc_worker_market, svc_monolith, cp_system
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS outbox_worker_policy ON market.outbox;
CREATE POLICY outbox_worker_policy ON market.outbox
    FOR ALL TO svc_worker_core, svc_worker_market, svc_monolith, cp_system
    USING (true)
    WITH CHECK (true);

-- 2. Store Directory Worker Policy
DROP POLICY IF EXISTS store_directory_worker_policy ON market.store_directory;
CREATE POLICY store_directory_worker_policy ON market.store_directory
    FOR ALL TO svc_worker_market, svc_monolith, cp_system
    USING (true)
    WITH CHECK (true);

-- 3. Listing Search Worker Policy
DROP POLICY IF EXISTS listing_search_worker_policy ON market.listing_search;
CREATE POLICY listing_search_worker_policy ON market.listing_search
    FOR ALL TO svc_worker_market, svc_monolith, cp_system
    USING (true)
    WITH CHECK (true);

-- 4. Ratable Orders Worker Policy & Grants
GRANT ALL ON market.ratable_orders TO svc_worker_market;
DROP POLICY IF EXISTS ratable_orders_worker_policy ON market.ratable_orders;
CREATE POLICY ratable_orders_worker_policy ON market.ratable_orders
    FOR ALL TO svc_worker_market, svc_monolith, cp_system
    USING (true)
    WITH CHECK (true);
