-- Migration 009: counter integrity + loose goods repair
--
-- 1. Repair loose-goods prices left by migration 008.
--    008 switched weighed products to "price per 1000 g/ml" (price_unit_qty = 1000) but did not
--    multiply the stored per-gram prices, so ₹55/kg (stored as 6 paise per gram) became ₹0.06 per kg.
--    Rows nobody has edited since 008 still hold the old per-gram value: scale those by 1000.
--    Rows edited after 008 were entered per kg already and are left alone.
DO $$
DECLARE
    applied TIMESTAMPTZ;
BEGIN
    SELECT applied_at INTO applied FROM schema_migrations WHERE filename LIKE '008%' ORDER BY applied_at LIMIT 1;
    IF applied IS NOT NULL THEN
        UPDATE store_products sp
           SET price_paise        = sp.price_paise * 1000,
               online_price_paise = CASE WHEN sp.online_price_paise IS NULL THEN NULL ELSE sp.online_price_paise * 1000 END,
               mrp_paise          = CASE WHEN sp.mrp_paise IS NULL THEN NULL ELSE sp.mrp_paise * 1000 END,
               updated_at         = now()
          FROM products p
         WHERE p.id = sp.product_id
           AND p.unit IN ('g', 'ml')
           AND sp.price_unit_qty = 1000
           AND sp.updated_at <= applied;
    END IF;
END
$$;

-- 2. Costs carry their own unit, like prices: cost is per cost_unit_qty base units
--    (1 for packets, 1000 = per kg/litre for loose goods). Existing rows keep 1, which is exactly
--    what they stored (per piece / per gram), so no existing cost changes meaning.
ALTER TABLE store_products    ADD COLUMN IF NOT EXISTS cost_unit_qty INT NOT NULL DEFAULT 1 CHECK (cost_unit_qty > 0);
ALTER TABLE supplier_products ADD COLUMN IF NOT EXISTS cost_unit_qty INT NOT NULL DEFAULT 1 CHECK (cost_unit_qty > 0);
ALTER TABLE po_items          ADD COLUMN IF NOT EXISTS cost_unit_qty INT NOT NULL DEFAULT 1 CHECK (cost_unit_qty > 0);
ALTER TABLE grn_items         ADD COLUMN IF NOT EXISTS cost_unit_qty INT NOT NULL DEFAULT 1 CHECK (cost_unit_qty > 0);
ALTER TABLE batches           ADD COLUMN IF NOT EXISTS cost_unit_qty INT NOT NULL DEFAULT 1 CHECK (cost_unit_qty > 0);
ALTER TABLE stock_movements   ADD COLUMN IF NOT EXISTS cost_unit_qty INT NOT NULL DEFAULT 1 CHECK (cost_unit_qty > 0);

-- 3. When a stock change really happened in the shop (offline sales sync later).
--    created_at stays the ledger insert time (hash-chain order); forecasting uses occurred_at.
ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS occurred_at TIMESTAMPTZ NULL;
ALTER TABLE stock_movements DISABLE TRIGGER trg_stock_movements_immutable;
UPDATE stock_movements SET occurred_at = created_at WHERE occurred_at IS NULL;
ALTER TABLE stock_movements ENABLE TRIGGER trg_stock_movements_immutable;

-- 4. Counter bill integrity
ALTER TABLE pos_sales
    ADD COLUMN IF NOT EXISTS sold_at          TIMESTAMPTZ NULL,                    -- time on the counter device
    ADD COLUMN IF NOT EXISTS items_total_paise BIGINT NULL,                        -- sum of lines before discount
    ADD COLUMN IF NOT EXISTS discount_paise   BIGINT NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
    ADD COLUMN IF NOT EXISTS round_off_paise  BIGINT NOT NULL DEFAULT 0,           -- to nearest rupee, can be negative
    ADD COLUMN IF NOT EXISTS payment_ref      TEXT NULL,                           -- e.g. last digits of UPI UTR
    ADD COLUMN IF NOT EXISTS upi_confirmed    BOOLEAN NOT NULL DEFAULT false,      -- cashier confirmed money arrived
    ADD COLUMN IF NOT EXISTS price_source     TEXT NOT NULL DEFAULT 'live' CHECK (price_source IN ('live', 'offline_snapshot')),
    ADD COLUMN IF NOT EXISTS needs_review     BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS review_reason    TEXT NULL,
    ADD COLUMN IF NOT EXISTS status           TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'partially_returned', 'returned', 'voided'));
UPDATE pos_sales SET sold_at = created_at WHERE sold_at IS NULL;
UPDATE pos_sales SET items_total_paise = total_paise WHERE items_total_paise IS NULL;

ALTER TABLE pos_sale_items
    ADD COLUMN IF NOT EXISTS line_no        INT NULL,
    ADD COLUMN IF NOT EXISTS discount_paise BIGINT NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
    ADD COLUMN IF NOT EXISTS returned_qty   INT NOT NULL DEFAULT 0 CHECK (returned_qty >= 0);

-- 5. Price history (so an offline bill can be checked against the price that applied when it was made)
CREATE TABLE IF NOT EXISTS price_history (
    id BIGSERIAL PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    store_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    price_paise BIGINT NOT NULL,
    price_unit_qty INT NOT NULL,
    valid_from TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_price_history_lookup ON price_history (store_id, product_id, valid_from DESC);

INSERT INTO price_history (tenant_id, store_id, product_id, price_paise, price_unit_qty, valid_from)
SELECT sp.tenant_id, sp.store_id, sp.product_id, sp.price_paise, sp.price_unit_qty, COALESCE(sp.updated_at, sp.created_at, now())
  FROM store_products sp
 WHERE NOT EXISTS (SELECT 1 FROM price_history ph WHERE ph.store_id = sp.store_id AND ph.product_id = sp.product_id);

CREATE OR REPLACE FUNCTION record_price_history() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'INSERT'
       OR NEW.price_paise IS DISTINCT FROM OLD.price_paise
       OR NEW.price_unit_qty IS DISTINCT FROM OLD.price_unit_qty THEN
        INSERT INTO price_history (tenant_id, store_id, product_id, price_paise, price_unit_qty, valid_from)
        VALUES (NEW.tenant_id, NEW.store_id, NEW.product_id, NEW.price_paise, NEW.price_unit_qty, now());
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_store_products_price_history ON store_products;
CREATE TRIGGER trg_store_products_price_history
AFTER INSERT OR UPDATE OF price_paise, price_unit_qty ON store_products
FOR EACH ROW EXECUTE FUNCTION record_price_history();

-- 6. Counter returns / voids
CREATE TABLE IF NOT EXISTS pos_returns (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    store_id TEXT NOT NULL,
    pos_sale_id TEXT NOT NULL REFERENCES pos_sales(id),
    kind TEXT NOT NULL CHECK (kind IN ('return', 'void')),
    reason TEXT NOT NULL,
    refund_paise BIGINT NOT NULL CHECK (refund_paise >= 0),
    refund_mode TEXT NOT NULL CHECK (refund_mode IN ('cash', 'upi', 'card', 'none')),
    restock BOOLEAN NOT NULL DEFAULT true,          -- false for damaged/expired goods (written off instead)
    client_txn_id TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (store_id, client_txn_id)
);
CREATE TABLE IF NOT EXISTS pos_return_items (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    store_id TEXT NOT NULL,
    pos_return_id TEXT NOT NULL REFERENCES pos_returns(id),
    pos_sale_item_id TEXT NOT NULL REFERENCES pos_sale_items(id),
    product_id TEXT NOT NULL,
    qty INT NOT NULL CHECK (qty > 0),
    refund_paise BIGINT NOT NULL CHECK (refund_paise >= 0)
);

-- 7. Web store read model needs units and packs for loose goods
ALTER TABLE listing_search
    ADD COLUMN IF NOT EXISTS unit TEXT NOT NULL DEFAULT 'piece',
    ADD COLUMN IF NOT EXISTS price_unit_qty INT NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS pack_options JSONB NULL;

-- 8. Row-level isolation for the new store tables (same rule as migration 007)
DO $$
DECLARE
    tbl text;
    store_expr text := 'current_setting(''app.bypass_rls'', true) = ''on'' OR (tenant_id = current_setting(''app.tenant_id'', true) AND (COALESCE(current_setting(''app.store_id'', true), '''') = '''' OR store_id = current_setting(''app.store_id'', true)))';
BEGIN
    FOREACH tbl IN ARRAY ARRAY['price_history', 'pos_returns', 'pos_return_items'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I;', tbl || '_isolation', tbl);
        EXECUTE format('CREATE POLICY %I ON %I AS PERMISSIVE FOR ALL USING (%s) WITH CHECK (%s);',
                       tbl || '_isolation', tbl, store_expr, store_expr);
    END LOOP;
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'cartpilot_app') THEN
        GRANT SELECT, INSERT ON price_history, pos_returns, pos_return_items TO cartpilot_app;
        GRANT USAGE, SELECT ON SEQUENCE price_history_id_seq TO cartpilot_app;
    END IF;
END
$$;
