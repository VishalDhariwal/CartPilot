-- Migration 021: Vision Counter Billing (Few-Shot Product Refs & Scan Feedback Logs)
-- Supports Apache-2.0 RF-DETR/YOLOX + DINOv2/SigLIP/RapidOCR/FAISS vision billing

CREATE TABLE IF NOT EXISTS catalog.product_vision_refs (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES identity.tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES identity.stores(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES catalog.products(id) ON DELETE CASCADE,
    angle_tag TEXT NOT NULL DEFAULT 'front',
    image_path TEXT NOT NULL,
    ocr_tokens JSONB NOT NULL DEFAULT '[]'::jsonb,
    embedding_json JSONB NOT NULL,
    model_version TEXT NOT NULL DEFAULT 'dinov2_siglip_v1',
    source TEXT NOT NULL DEFAULT 'manual_enroll',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_product_vision_refs_store_product
    ON catalog.product_vision_refs (store_id, product_id, created_at DESC);

ALTER TABLE catalog.product_vision_refs
    DROP CONSTRAINT IF EXISTS fk_product_vision_refs_store;
ALTER TABLE catalog.product_vision_refs
    ADD CONSTRAINT fk_product_vision_refs_store
    FOREIGN KEY (tenant_id, store_id) REFERENCES identity.stores(tenant_id, id) ON DELETE CASCADE;

DROP TRIGGER IF EXISTS trg_enforce_tenant_product_vision_refs ON catalog.product_vision_refs;
CREATE TRIGGER trg_enforce_tenant_product_vision_refs
    BEFORE INSERT OR UPDATE ON catalog.product_vision_refs
    FOR EACH ROW EXECUTE FUNCTION sec.enforce_tenant('has_store');

ALTER TABLE catalog.product_vision_refs ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog.product_vision_refs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS product_vision_refs_system_isolation ON catalog.product_vision_refs;
CREATE POLICY product_vision_refs_system_isolation ON catalog.product_vision_refs
    FOR ALL TO cp_system USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS product_vision_refs_service_isolation ON catalog.product_vision_refs;
CREATE POLICY product_vision_refs_service_isolation ON catalog.product_vision_refs
    FOR ALL TO cartpilot_app, cp_system, svc_pos, svc_catalog, svc_core, svc_monolith
    USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS product_vision_refs_app_isolation ON catalog.product_vision_refs;
CREATE POLICY product_vision_refs_app_isolation ON catalog.product_vision_refs
    FOR ALL TO svc_identity, svc_market, svc_worker_core, svc_worker_market
    USING (
        tenant_id = (SELECT sec.ctx_tenant())
        AND ((SELECT sec.ctx_store()) IS NULL OR store_id = (SELECT sec.ctx_store()))
    )
    WITH CHECK (
        tenant_id = (SELECT sec.ctx_tenant())
        AND ((SELECT sec.ctx_store()) IS NULL OR store_id = (SELECT sec.ctx_store()))
    );

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.product_vision_refs
    TO svc_pos, svc_catalog, svc_core, svc_monolith, cp_system, cartpilot_app;

-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS pos.vision_scan_logs (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES identity.tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES identity.stores(id) ON DELETE CASCADE,
    scanned_by_user_id TEXT NULL,
    detected_boxes_count INTEGER NOT NULL DEFAULT 0,
    matched_items JSONB NOT NULL DEFAULT '[]'::jsonb,
    doubtful_items JSONB NOT NULL DEFAULT '[]'::jsonb,
    unmatched_boxes JSONB NOT NULL DEFAULT '[]'::jsonb,
    confirmed_items JSONB NOT NULL DEFAULT '[]'::jsonb,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_vision_scan_logs_store_created
    ON pos.vision_scan_logs (store_id, created_at DESC);

ALTER TABLE pos.vision_scan_logs
    DROP CONSTRAINT IF EXISTS fk_vision_scan_logs_store;
ALTER TABLE pos.vision_scan_logs
    ADD CONSTRAINT fk_vision_scan_logs_store
    FOREIGN KEY (tenant_id, store_id) REFERENCES identity.stores(tenant_id, id) ON DELETE CASCADE;

DROP TRIGGER IF EXISTS trg_enforce_tenant_vision_scan_logs ON pos.vision_scan_logs;
CREATE TRIGGER trg_enforce_tenant_vision_scan_logs
    BEFORE INSERT OR UPDATE ON pos.vision_scan_logs
    FOR EACH ROW EXECUTE FUNCTION sec.enforce_tenant('has_store');

ALTER TABLE pos.vision_scan_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos.vision_scan_logs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS vision_scan_logs_system_isolation ON pos.vision_scan_logs;
CREATE POLICY vision_scan_logs_system_isolation ON pos.vision_scan_logs
    FOR ALL TO cp_system USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS vision_scan_logs_service_isolation ON pos.vision_scan_logs;
CREATE POLICY vision_scan_logs_service_isolation ON pos.vision_scan_logs
    FOR ALL TO cartpilot_app, cp_system, svc_pos, svc_core, svc_monolith
    USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS vision_scan_logs_app_isolation ON pos.vision_scan_logs;
CREATE POLICY vision_scan_logs_app_isolation ON pos.vision_scan_logs
    FOR ALL TO svc_identity, svc_market, svc_worker_core, svc_worker_market
    USING (
        tenant_id = (SELECT sec.ctx_tenant())
        AND ((SELECT sec.ctx_store()) IS NULL OR store_id = (SELECT sec.ctx_store()))
    )
    WITH CHECK (
        tenant_id = (SELECT sec.ctx_tenant())
        AND ((SELECT sec.ctx_store()) IS NULL OR store_id = (SELECT sec.ctx_store()))
    );

GRANT SELECT, INSERT, UPDATE, DELETE ON pos.vision_scan_logs
    TO svc_pos, svc_core, svc_monolith, cp_system, cartpilot_app;
