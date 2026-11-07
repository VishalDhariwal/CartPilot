-- =============================================================================
-- Migration 030: Multi-Schema Outbox Dispatcher & Consumers Grants & Policies
-- Spec 16 §5.1, §5.2 & Spec 17 §4.3
-- =============================================================================

-- 1. Schema Usages for Worker Roles
GRANT USAGE ON SCHEMA catalog, inventory, orders, pos, procurement, storeops, core, market, identity, platform
TO svc_worker_core, svc_worker_market, svc_monolith;

-- 2. Outbox Table Privileges
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
    identity.outbox,
    market.outbox,
    core.outbox,
    catalog.outbox,
    inventory.outbox,
    orders.outbox,
    pos.outbox,
    procurement.outbox,
    storeops.outbox
TO svc_worker_core, svc_worker_market, svc_monolith;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA
    catalog, inventory, orders, pos, procurement, storeops, identity, market, core
TO svc_worker_core, svc_worker_market, svc_monolith;

-- 3. Outbox Worker RLS Policies
DROP POLICY IF EXISTS outbox_worker_policy ON catalog.outbox;
CREATE POLICY outbox_worker_policy ON catalog.outbox
    FOR ALL TO svc_worker_core, svc_worker_market, svc_monolith, cp_system
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS outbox_worker_policy ON inventory.outbox;
CREATE POLICY outbox_worker_policy ON inventory.outbox
    FOR ALL TO svc_worker_core, svc_worker_market, svc_monolith, cp_system
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS outbox_worker_policy ON orders.outbox;
CREATE POLICY outbox_worker_policy ON orders.outbox
    FOR ALL TO svc_worker_core, svc_worker_market, svc_monolith, cp_system
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS outbox_worker_policy ON pos.outbox;
CREATE POLICY outbox_worker_policy ON pos.outbox
    FOR ALL TO svc_worker_core, svc_worker_market, svc_monolith, cp_system
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS outbox_worker_policy ON procurement.outbox;
CREATE POLICY outbox_worker_policy ON procurement.outbox
    FOR ALL TO svc_worker_core, svc_worker_market, svc_monolith, cp_system
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS outbox_worker_policy ON storeops.outbox;
CREATE POLICY outbox_worker_policy ON storeops.outbox
    FOR ALL TO svc_worker_core, svc_worker_market, svc_monolith, cp_system
    USING (true)
    WITH CHECK (true);

-- 4. Worker Heartbeats & Event Consumers Grants
GRANT ALL ON TABLE platform.worker_heartbeats TO
    svc_worker_core, svc_worker_market, svc_monolith,
    svc_catalog, svc_inventory, svc_market, svc_orders, svc_pos, svc_procurement, svc_storeops, svc_core, svc_identity,
    cartpilot_app, cp_system;

GRANT ALL ON TABLE platform.event_consumers TO
    svc_worker_core, svc_worker_market, svc_monolith,
    svc_catalog, svc_inventory, svc_market, svc_orders, svc_pos, svc_procurement, svc_storeops, svc_core, svc_identity,
    cartpilot_app, cp_system;

