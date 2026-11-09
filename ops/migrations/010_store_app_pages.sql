-- Migration 010: Store App Pages & Data Model
-- Spec: 11_STORE_APP_PAGES_PLAN.md Section 3

-- 1. Cost snapshots (needed for honest profit)
ALTER TABLE pos_sale_items
    ADD COLUMN IF NOT EXISTS cost_paise BIGINT NULL,
    ADD COLUMN IF NOT EXISTS cost_unit_qty INT NOT NULL DEFAULT 1 CHECK (cost_unit_qty > 0);

ALTER TABLE order_items
    ADD COLUMN IF NOT EXISTS cost_paise BIGINT NULL,
    ADD COLUMN IF NOT EXISTS cost_unit_qty INT NOT NULL DEFAULT 1 CHECK (cost_unit_qty > 0);

-- 2. store_activity (who did what audit trail)
CREATE TABLE IF NOT EXISTS store_activity (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    store_id TEXT NOT NULL,
    actor_user_id TEXT NULL,
    actor_name TEXT NOT NULL,
    actor_role TEXT NOT NULL,
    action TEXT NOT NULL,
    entity_type TEXT NULL,
    entity_id TEXT NULL,
    summary TEXT NOT NULL,
    amount_paise BIGINT NULL,
    details JSONB NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_store_activity_store_created ON store_activity (store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_store_activity_store_actor ON store_activity (store_id, actor_user_id, created_at DESC);

-- 3. day_closings (cash drawer reconciliation)
CREATE TABLE IF NOT EXISTS day_closings (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    store_id TEXT NOT NULL,
    business_date DATE NOT NULL,
    opening_cash_paise BIGINT NOT NULL DEFAULT 0,
    cash_sales_paise BIGINT NOT NULL DEFAULT 0,
    cash_from_online_paise BIGINT NOT NULL DEFAULT 0,
    cash_refunds_paise BIGINT NOT NULL DEFAULT 0,
    cash_expenses_paise BIGINT NOT NULL DEFAULT 0,
    cash_supplier_payments_paise BIGINT NOT NULL DEFAULT 0,
    expected_cash_paise BIGINT NOT NULL DEFAULT 0,
    counted_cash_paise BIGINT NOT NULL DEFAULT 0,
    difference_paise BIGINT NOT NULL DEFAULT 0,
    kept_in_drawer_paise BIGINT NOT NULL DEFAULT 0,
    upi_paise BIGINT NOT NULL DEFAULT 0,
    card_paise BIGINT NOT NULL DEFAULT 0,
    note TEXT NULL,
    status TEXT NOT NULL CHECK (status IN ('closed', 'reopened')) DEFAULT 'closed',
    closed_by TEXT NOT NULL,
    closed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    reopened_by TEXT NULL,
    reopened_at TIMESTAMPTZ NULL,
    UNIQUE (store_id, business_date)
);
CREATE INDEX IF NOT EXISTS idx_day_closings_lookup ON day_closings (store_id, business_date DESC);

-- 4. expenses (store operational expenses)
CREATE TABLE IF NOT EXISTS expenses (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    store_id TEXT NOT NULL,
    spent_on DATE NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('rent', 'electricity', 'salary', 'transport', 'tea_snacks', 'repairs', 'packaging', 'other')),
    amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
    paid_from TEXT NOT NULL CHECK (paid_from IN ('cash', 'upi', 'bank')),
    note TEXT NULL,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at TIMESTAMPTZ NULL,
    deleted_by TEXT NULL
);
CREATE INDEX IF NOT EXISTS idx_expenses_store_date ON expenses (store_id, spent_on DESC);

-- 5. supplier_payments
CREATE TABLE IF NOT EXISTS supplier_payments (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    store_id TEXT NOT NULL,
    supplier_id TEXT NOT NULL,
    amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
    paid_from TEXT NOT NULL CHECK (paid_from IN ('cash', 'upi', 'bank', 'cheque')),
    paid_on DATE NOT NULL,
    reference TEXT NULL,
    note TEXT NULL,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS idx_supplier_payments_store_date ON supplier_payments (store_id, paid_on DESC);
CREATE INDEX IF NOT EXISTS idx_supplier_payments_supplier ON supplier_payments (store_id, supplier_id, paid_on DESC);

-- 6. approval_requests (counter approvals for discount over limit, void, return, price override)
CREATE TABLE IF NOT EXISTS approval_requests (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    store_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('discount_over_limit', 'cancel_bill', 'return', 'price_override')),
    requested_by TEXT NOT NULL,
    requested_by_name TEXT NOT NULL,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    amount_paise BIGINT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'used')) DEFAULT 'pending',
    decided_by TEXT NULL,
    decided_at TIMESTAMPTZ NULL,
    decision_note TEXT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_approval_requests_store_status ON approval_requests (store_id, status, created_at DESC);

-- 7. orders: collected_mode for pay-at-store pickup orders
ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS collected_mode TEXT NULL CHECK (collected_mode IN ('cash', 'upi', 'card'));

-- 8. Row-level isolation for the new store tables (same rule as migration 007)
DO $$
DECLARE
    tbl text;
    store_expr text := 'current_setting(''app.bypass_rls'', true) = ''on'' OR (tenant_id = current_setting(''app.tenant_id'', true) AND (COALESCE(current_setting(''app.store_id'', true), '''') = '''' OR store_id = current_setting(''app.store_id'', true)))';
BEGIN
    FOREACH tbl IN ARRAY ARRAY['store_activity', 'day_closings', 'expenses', 'supplier_payments', 'approval_requests'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I;', tbl || '_isolation', tbl);
        EXECUTE format('CREATE POLICY %I ON %I AS PERMISSIVE FOR ALL USING (%s) WITH CHECK (%s);',
                       tbl || '_isolation', tbl, store_expr, store_expr);
    END LOOP;
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'cartpilot_app') THEN
        GRANT SELECT, INSERT ON store_activity TO cartpilot_app;
        GRANT SELECT, INSERT, UPDATE, DELETE ON day_closings, expenses, supplier_payments, approval_requests TO cartpilot_app;
    END IF;
END
$$;
