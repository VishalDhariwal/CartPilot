-- Migration 005: Calculation Audit & Fixes (Policies, Price Changes, and Integrity)

ALTER TABLE ops_policies 
ADD COLUMN IF NOT EXISTS action_cooldown_days INT NOT NULL DEFAULT 7,
ADD COLUMN IF NOT EXISTS markdown_duration_days INT NOT NULL DEFAULT 14,
ADD COLUMN IF NOT EXISTS min_margin_pct INT NOT NULL DEFAULT 10,
ADD COLUMN IF NOT EXISTS service_level_z NUMERIC(4,2) NOT NULL DEFAULT 1.65,
ADD COLUMN IF NOT EXISTS review_period_days INT NOT NULL DEFAULT 7,
ADD COLUMN IF NOT EXISTS dead_stock_min_units INT NOT NULL DEFAULT 5,
ADD COLUMN IF NOT EXISTS dead_stock_min_value_paise BIGINT NOT NULL DEFAULT 50000,
ADD COLUMN IF NOT EXISTS slow_markdown_pct INT NOT NULL DEFAULT 10,
ADD COLUMN IF NOT EXISTS dead_markdown_pct INT NOT NULL DEFAULT 20,
ADD COLUMN IF NOT EXISTS expiry_markdown_min_share NUMERIC(4,2) NOT NULL DEFAULT 0.50,
ADD COLUMN IF NOT EXISTS scan_interval_minutes INT NOT NULL DEFAULT 60;

ALTER TABLE ops_actions DROP CONSTRAINT IF EXISTS ops_actions_action_type_check;
ALTER TABLE ops_actions ADD CONSTRAINT ops_actions_action_type_check 
    CHECK (action_type IN ('draft_po', 'markdown', 'delist', 'count_task', 'transfer_suggest', 'write_off_expired', 'fefo_check'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_ops_actions_pending_prod 
ON ops_actions (store_id, (payload->>'product_id'), detector_type) 
WHERE status = 'pending' AND (payload->>'product_id') IS NOT NULL;

CREATE TABLE IF NOT EXISTS price_changes (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    action_id TEXT NULL REFERENCES ops_actions(id) ON DELETE SET NULL,
    old_price_paise BIGINT NOT NULL,
    new_price_paise BIGINT NOT NULL,
    old_online_price_paise BIGINT NULL,
    new_online_price_paise BIGINT NULL,
    cost_paise BIGINT NULL,
    reason TEXT NOT NULL,
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ends_at TIMESTAMPTZ NOT NULL,
    reverted_at TIMESTAMPTZ NULL,
    revert_status TEXT NOT NULL DEFAULT 'active' CHECK (revert_status IN ('active', 'reverted', 'overridden', 'cancelled'))
);

ALTER TABLE price_changes ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies WHERE tablename = 'price_changes' AND policyname = 'price_changes_tenant_isolation'
    ) THEN
        CREATE POLICY "price_changes_tenant_isolation" ON price_changes
            USING ((current_setting('app.bypass_rls'::text, true) = 'on') OR (tenant_id = current_setting('app.tenant_id'::text, true)))
            WITH CHECK ((current_setting('app.bypass_rls'::text, true) = 'on') OR (tenant_id = current_setting('app.tenant_id'::text, true)));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_price_changes_active ON price_changes (store_id, revert_status, ends_at) WHERE revert_status = 'active';
CREATE INDEX IF NOT EXISTS idx_price_changes_prod ON price_changes (store_id, product_id, revert_status);
