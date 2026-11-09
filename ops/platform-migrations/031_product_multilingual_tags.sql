-- =============================================================================
-- Migration: 031_product_multilingual_tags.sql
-- Description: Table for storing local AI-generated multilingual tags,
--              transliterations, and intent phrases for Typesense search indexing.
-- =============================================================================

CREATE TABLE IF NOT EXISTS catalog.product_multilingual_tags (
    product_id TEXT PRIMARY KEY REFERENCES catalog.products(id) ON DELETE CASCADE,
    tags_hi TEXT[] NOT NULL DEFAULT '{}',
    tags_hinglish TEXT[] NOT NULL DEFAULT '{}',
    tags_ta TEXT[] NOT NULL DEFAULT '{}',
    tags_te TEXT[] NOT NULL DEFAULT '{}',
    tags_mr TEXT[] NOT NULL DEFAULT '{}',
    tags_bn TEXT[] NOT NULL DEFAULT '{}',
    tags_gu TEXT[] NOT NULL DEFAULT '{}',
    tags_kn TEXT[] NOT NULL DEFAULT '{}',
    intent_keywords TEXT[] NOT NULL DEFAULT '{}',
    is_reviewed BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_product_multilingual_tags_reviewed 
    ON catalog.product_multilingual_tags(is_reviewed);

-- Permissions
GRANT USAGE ON SCHEMA catalog TO svc_catalog, svc_market, svc_storeops, svc_worker_core, svc_monolith, cp_system;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE catalog.product_multilingual_tags 
    TO svc_catalog, svc_market, svc_storeops, svc_worker_core, svc_monolith, cp_system, cp_migrator, cartpilot_app;
GRANT SELECT ON TABLE catalog.product_multilingual_tags 
    TO cp_customer, cp_public;

-- View for easy querying alongside product details
CREATE OR REPLACE VIEW catalog.v_product_multilingual_tags AS
SELECT
    p.id AS product_id,
    p.name AS product_name,
    p.brand,
    p.category_id,
    c.name AS category_name,
    COALESCE(t.tags_hi, '{}') AS tags_hi,
    COALESCE(t.tags_hinglish, '{}') AS tags_hinglish,
    COALESCE(t.tags_ta, '{}') AS tags_ta,
    COALESCE(t.tags_te, '{}') AS tags_te,
    COALESCE(t.tags_mr, '{}') AS tags_mr,
    COALESCE(t.tags_bn, '{}') AS tags_bn,
    COALESCE(t.tags_gu, '{}') AS tags_gu,
    COALESCE(t.tags_kn, '{}') AS tags_kn,
    COALESCE(t.intent_keywords, '{}') AS intent_keywords,
    COALESCE(t.is_reviewed, false) AS is_reviewed,
    t.updated_at
FROM catalog.products p
LEFT JOIN catalog.categories c ON c.id = p.category_id
LEFT JOIN catalog.product_multilingual_tags t ON t.product_id = p.id;

GRANT SELECT ON catalog.v_product_multilingual_tags 
    TO svc_catalog, svc_market, svc_storeops, svc_worker_core, svc_monolith, cp_system, cartpilot_app, cp_customer, cp_public;

