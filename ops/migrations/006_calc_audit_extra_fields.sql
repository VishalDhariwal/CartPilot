-- Migration 006: Calculation Audit Additional Fields and Integrity Fixes

-- 1. Extra policy fields for expiry discounts and basket co-purchase
ALTER TABLE ops_policies 
ADD COLUMN IF NOT EXISTS expiry_markdown_pct_near INT NOT NULL DEFAULT 15,
ADD COLUMN IF NOT EXISTS expiry_markdown_pct_final INT NOT NULL DEFAULT 25,
ADD COLUMN IF NOT EXISTS expiry_final_days INT NOT NULL DEFAULT 7,
ADD COLUMN IF NOT EXISTS min_copurchase_count INT NOT NULL DEFAULT 3;

-- 2. Store products active markdown tracking
ALTER TABLE store_products
ADD COLUMN IF NOT EXISTS markdown_until TIMESTAMPTZ NULL,
ADD COLUMN IF NOT EXISTS markdown_reason TEXT NULL;

-- 3. Tax paise stored on order items and POS sale items
ALTER TABLE order_items
ADD COLUMN IF NOT EXISTS tax_paise BIGINT NOT NULL DEFAULT 0;

ALTER TABLE pos_sale_items
ADD COLUMN IF NOT EXISTS tax_paise BIGINT NOT NULL DEFAULT 0;

-- 4. Backfill store delivery settings from settings JSON if columns are null
UPDATE stores
SET delivery_fee_paise = COALESCE(delivery_fee_paise, NULLIF(settings->>'delivery_fee_paise', '')::bigint),
    min_order_paise = COALESCE(min_order_paise, NULLIF(settings->>'min_order_paise', '')::bigint),
    delivery_radius_km = COALESCE(delivery_radius_km, NULLIF(settings->>'delivery_radius_km', '')::numeric)
WHERE settings IS NOT NULL;
