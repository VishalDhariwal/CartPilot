-- Migration 003: Procurement, Goods Receipt Notes (GRN), Batches, and Ops Agent Autonomy
-- Supports Phase 4: Suppliers, Purchase Orders, Goods Receipts, Expiry Management, and Ops Anomaly Actions.

-- ---------------------------------------------------------------------------
-- 1. Suppliers and Supplier Catalog
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS suppliers (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    contact_person TEXT NULL,
    phone TEXT NOT NULL,
    email TEXT NULL,
    gstin TEXT NULL,
    address TEXT NULL,
    payment_terms_days INT NOT NULL DEFAULT 30,
    active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_suppliers_tenant ON suppliers(tenant_id);

CREATE TABLE IF NOT EXISTS supplier_products (
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    supplier_id TEXT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    supplier_sku TEXT NULL,
    cost_paise BIGINT NOT NULL CHECK (cost_paise > 0),
    lead_time_days INT NOT NULL DEFAULT 3 CHECK (lead_time_days >= 0),
    moq INT NOT NULL DEFAULT 1 CHECK (moq > 0),
    pack_qty INT NOT NULL DEFAULT 1 CHECK (pack_qty > 0),
    is_preferred BOOLEAN NOT NULL DEFAULT false,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (supplier_id, product_id)
);
CREATE INDEX IF NOT EXISTS idx_supplier_products_product ON supplier_products(product_id);

-- ---------------------------------------------------------------------------
-- 2. Purchase Orders and Goods Receipts (GRN)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS purchase_orders (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    supplier_id TEXT NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
    po_number TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('draft', 'issued', 'partially_received', 'received', 'cancelled')),
    total_cost_paise BIGINT NOT NULL DEFAULT 0,
    expected_delivery_date DATE NULL,
    issued_at TIMESTAMPTZ NULL,
    created_by_user_id TEXT NULL,
    notes TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (store_id, po_number)
);
CREATE INDEX IF NOT EXISTS idx_po_store_status ON purchase_orders(store_id, status);

CREATE TABLE IF NOT EXISTS po_items (
    id TEXT PRIMARY KEY,
    po_id TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id),
    order_qty INT NOT NULL CHECK (order_qty > 0),
    unit_cost_paise BIGINT NOT NULL CHECK (unit_cost_paise > 0),
    line_cost_paise BIGINT NOT NULL CHECK (line_cost_paise > 0),
    received_qty INT NOT NULL DEFAULT 0 CHECK (received_qty >= 0),
    UNIQUE (po_id, product_id)
);

CREATE TABLE IF NOT EXISTS goods_receipts (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    po_id TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE RESTRICT,
    grn_number TEXT NOT NULL,
    supplier_invoice_no TEXT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    received_by_user_id TEXT NULL,
    notes TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (store_id, grn_number)
);

CREATE TABLE IF NOT EXISTS grn_items (
    id TEXT PRIMARY KEY,
    grn_id TEXT NOT NULL REFERENCES goods_receipts(id) ON DELETE CASCADE,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id),
    received_qty INT NOT NULL CHECK (received_qty > 0),
    unit_cost_paise BIGINT NOT NULL CHECK (unit_cost_paise > 0),
    batch_number TEXT NULL,
    expiry_date DATE NULL
);

-- ---------------------------------------------------------------------------
-- 3. Batches with Expiry Tracking
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS batches (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    batch_number TEXT NOT NULL,
    expiry_date DATE NOT NULL,
    initial_qty INT NOT NULL CHECK (initial_qty > 0),
    current_qty INT NOT NULL CHECK (current_qty >= 0),
    cost_paise BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (store_id, product_id, batch_number)
);
CREATE INDEX IF NOT EXISTS idx_batches_expiry ON batches(store_id, expiry_date);

-- ---------------------------------------------------------------------------
-- 4. Ops Agent Policies and Action Inbox
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS ops_policies (
    store_id TEXT PRIMARY KEY REFERENCES stores(id) ON DELETE CASCADE,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    auto_draft_po BOOLEAN NOT NULL DEFAULT true,
    auto_approve_po BOOLEAN NOT NULL DEFAULT false,
    max_po_amount_paise BIGINT NOT NULL DEFAULT 5000000, -- ₹50,000 auto limit
    auto_markdown_enabled BOOLEAN NOT NULL DEFAULT true,
    max_markdown_pct INT NOT NULL DEFAULT 20, -- Up to 20% auto markdown
    slow_stock_days INT NOT NULL DEFAULT 30,
    dead_stock_days INT NOT NULL DEFAULT 60,
    near_expiry_days INT NOT NULL DEFAULT 20,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ops_actions (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    detector_type TEXT NOT NULL CHECK (detector_type IN ('stockout_risk', 'dead_stock', 'near_expiry', 'negative_stock', 'count_variance', 'high_no_show')),
    action_type TEXT NOT NULL CHECK (action_type IN ('draft_po', 'markdown', 'delist', 'count_task', 'transfer_suggest')),
    status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'executed')),
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    explanation TEXT NOT NULL,
    confidence NUMERIC(4, 2) NOT NULL DEFAULT 0.90,
    impact_estimate JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    resolved_at TIMESTAMPTZ NULL,
    resolved_by_user_id TEXT NULL,
    feedback_note TEXT NULL
);
CREATE INDEX IF NOT EXISTS idx_ops_actions_store_status ON ops_actions(store_id, status);

-- ---------------------------------------------------------------------------
-- 5. Row-Level Security (RLS) for New Procurement & Ops Tables
-- ---------------------------------------------------------------------------

ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplier_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE po_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE goods_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE grn_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops_actions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_suppliers ON suppliers;
CREATE POLICY tenant_isolation_suppliers ON suppliers
    FOR ALL USING (tenant_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation_supplier_products ON supplier_products;
CREATE POLICY tenant_isolation_supplier_products ON supplier_products
    FOR ALL USING (tenant_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation_purchase_orders ON purchase_orders;
CREATE POLICY tenant_isolation_purchase_orders ON purchase_orders
    FOR ALL USING (tenant_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation_po_items ON po_items;
CREATE POLICY tenant_isolation_po_items ON po_items
    FOR ALL USING (tenant_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation_goods_receipts ON goods_receipts;
CREATE POLICY tenant_isolation_goods_receipts ON goods_receipts
    FOR ALL USING (tenant_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation_grn_items ON grn_items;
CREATE POLICY tenant_isolation_grn_items ON grn_items
    FOR ALL USING (tenant_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation_batches ON batches;
CREATE POLICY tenant_isolation_batches ON batches
    FOR ALL USING (tenant_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation_ops_policies ON ops_policies;
CREATE POLICY tenant_isolation_ops_policies ON ops_policies
    FOR ALL USING (tenant_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation_ops_actions ON ops_actions;
CREATE POLICY tenant_isolation_ops_actions ON ops_actions
    FOR ALL USING (tenant_id = current_setting('app.tenant_id', true));
