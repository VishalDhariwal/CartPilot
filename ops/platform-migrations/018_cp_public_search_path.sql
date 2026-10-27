-- =============================================================================
-- Migration 018: Set cp_public search_path to include market schema
-- Spec 16 §3.3 & Track 6
-- =============================================================================

ALTER ROLE cp_public SET search_path = market, sec, public;
