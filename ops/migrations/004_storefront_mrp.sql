-- 004_storefront_mrp.sql
-- Add mrp_paise to listing_search read model and trigram index for fast suggest autocomplete

ALTER TABLE listing_search ADD COLUMN IF NOT EXISTS mrp_paise BIGINT;

-- Ensure pg_trgm extension exists for fast autocomplete
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Trigram index on product_name in listing_search for < 150ms suggest endpoint
CREATE INDEX IF NOT EXISTS idx_listing_search_product_name_trgm 
ON listing_search USING gin (product_name gin_trgm_ops);

-- Trigram index on brand in listing_search
CREATE INDEX IF NOT EXISTS idx_listing_search_brand_trgm 
ON listing_search USING gin (brand gin_trgm_ops);

-- Trigram index on stores name for store suggestions
CREATE INDEX IF NOT EXISTS idx_stores_name_trgm 
ON stores USING gin (name gin_trgm_ops);
