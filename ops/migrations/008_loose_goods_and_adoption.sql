-- Migration 008: Loose Goods and Kirana Adoption Foundations (Spec 09)

-- 1. Store products: pricing per price_unit_qty (1000 for kg/l, 1 for packs), pack options for online, and POS presets
ALTER TABLE store_products 
ADD COLUMN IF NOT EXISTS price_unit_qty INT NOT NULL DEFAULT 1 CHECK (price_unit_qty > 0),
ADD COLUMN IF NOT EXISTS pack_options JSONB NULL,
ADD COLUMN IF NOT EXISTS quick_weights JSONB NULL;

-- 2. Master products: repack linking for pre-packed store packets
ALTER TABLE products 
ADD COLUMN IF NOT EXISTS repack_of_product_id TEXT NULL REFERENCES products(id),
ADD COLUMN IF NOT EXISTS repack_qty INT NULL;

-- 3. Supplier products: wholesale bulk purchasing (bori, tin, crate)
ALTER TABLE supplier_products 
ADD COLUMN IF NOT EXISTS purchase_unit_label TEXT NULL,
ADD COLUMN IF NOT EXISTS purchase_unit_qty INT NULL;

-- 4. Categories: natural handling loss / moisture drift allowance in bps (e.g. 50 = 0.5%)
ALTER TABLE categories 
ADD COLUMN IF NOT EXISTS handling_loss_bps INT NOT NULL DEFAULT 0;

-- 5. POS sale items: track input method ('qty', 'weight', 'amount', 'scale') and requested amount
ALTER TABLE pos_sale_items 
ADD COLUMN IF NOT EXISTS entered_as TEXT NULL CHECK (entered_as IN ('qty', 'weight', 'amount', 'scale')),
ADD COLUMN IF NOT EXISTS requested_amount_paise BIGINT NULL,
ADD COLUMN IF NOT EXISTS price_unit_qty INT NOT NULL DEFAULT 1;

-- 6. Order items: support price_unit_qty and pack option label
ALTER TABLE order_items
ADD COLUMN IF NOT EXISTS price_unit_qty INT NOT NULL DEFAULT 1,
ADD COLUMN IF NOT EXISTS pack_label TEXT NULL;

-- 7. Stock movement types: allow REPACK_OUT, REPACK_IN, and SALE_UNRECORDED
ALTER TABLE stock_movements DROP CONSTRAINT IF EXISTS stock_movements_type_check;
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_type_check CHECK (type IN (
    'OPENING', 'RECEIPT', 'SALE_POS', 'SALE_ONLINE', 'RETURN',
    'ADJUSTMENT_COUNT', 'DAMAGE', 'EXPIRED', 'TRANSFER_OUT', 'TRANSFER_IN',
    'REPACK_OUT', 'REPACK_IN', 'SALE_UNRECORDED'
));

-- 8. Backfill price_unit_qty for weighed products (g, ml) to 1000
UPDATE store_products sp
SET price_unit_qty = 1000
FROM products p
WHERE p.id = sp.product_id AND p.unit IN ('g', 'ml') AND sp.price_unit_qty = 1;
