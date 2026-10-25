-- =============================================================================
-- Migration 015: Grant Multi-Schema Outbox Dispatcher Access to svc_worker_core
-- Spec 16 §5.1 & Track 4
-- =============================================================================

GRANT USAGE ON SCHEMA market, identity, core, platform TO svc_worker_core;
GRANT SELECT, UPDATE ON identity.outbox TO svc_worker_core;
GRANT SELECT, UPDATE ON market.outbox TO svc_worker_core;
GRANT SELECT, UPDATE ON core.outbox TO svc_worker_core;

-- Ensure platform tables are accessible
GRANT ALL ON TABLE platform.worker_heartbeats TO svc_worker_core, svc_worker_market, svc_monolith;
GRANT ALL ON TABLE platform.event_consumers TO svc_worker_core, svc_worker_market, svc_monolith;
