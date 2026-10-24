-- Migration 016: Canonical SKU Codes and Product Families (Spec 15 Part B)
-- Format: {CATEGORY}-{PRODUCT_CODE}-{VARIANT} (e.g. FLO-001-5KG, GRO-002-LOOSE)

-- 1. sku_categories: Platform category codes
CREATE TABLE IF NOT EXISTS public.sku_categories (
    code CHAR(3) PRIMARY KEY,
    name TEXT NOT NULL,
    sort INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Seed standard categories
INSERT INTO public.sku_categories (code, name, sort) VALUES
    ('FLO', 'Flour and atta', 10),
    ('GRO', 'General grocery and staples', 20),
    ('DAI', 'Dairy', 30),
    ('SNK', 'Snacks', 40),
    ('BIS', 'Biscuits', 50),
    ('CLN', 'Cleaning products', 60),
    ('PER', 'Personal care', 70),
    ('BEV', 'Beverages', 80),
    ('DAL', 'Pulses and dals', 90),
    ('RIC', 'Rice', 100),
    ('OIL', 'Edible oils and ghee', 110),
    ('SPI', 'Spices and masala', 120),
    ('DRY', 'Dry fruits', 130),
    ('INS', 'Instant food (noodles, ready mixes)', 140),
    ('BAK', 'Bread and bakery', 150),
    ('FRZ', 'Frozen', 160),
    ('BAB', 'Baby care', 170),
    ('HOM', 'Home and kitchen', 180),
    ('OTH', 'Other', 999)
ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, sort = EXCLUDED.sort;

-- Add sku_code to categories table if not present
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_schema = 'public' AND table_name = 'categories' AND column_name = 'sku_code'
    ) THEN
        ALTER TABLE public.categories ADD COLUMN sku_code CHAR(3) REFERENCES public.sku_categories(code);
    END IF;
END $$;

-- 2. product_families
CREATE TABLE IF NOT EXISTS public.product_families (
    id TEXT PRIMARY KEY DEFAULT ('fml_' || substr(md5(random()::text), 1, 16)),
    tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
    category_code CHAR(3) NOT NULL REFERENCES public.sku_categories(code),
    family_no INT NOT NULL,
    name TEXT NOT NULL,
    brand TEXT NULL,
    normalized_name TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_product_families_no UNIQUE (tenant_id, category_code, family_no),
    CONSTRAINT uq_product_families_identity UNIQUE (tenant_id, category_code, normalized_name, brand)
);

CREATE INDEX IF NOT EXISTS idx_product_families_lookup 
    ON public.product_families (tenant_id, category_code, normalized_name);

-- 3. sku_counters (row locks for atomic sequential family_no allocation)
CREATE TABLE IF NOT EXISTS public.sku_counters (
    tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
    category_code CHAR(3) NOT NULL REFERENCES public.sku_categories(code),
    next_no INT NOT NULL DEFAULT 1,
    PRIMARY KEY (tenant_id, category_code)
);

-- 4. tenant_skus
CREATE TABLE IF NOT EXISTS public.tenant_skus (
    tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
    sku TEXT NOT NULL,
    product_id TEXT NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
    family_id TEXT NOT NULL REFERENCES public.product_families(id) ON DELETE CASCADE,
    variant TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    retired_at TIMESTAMPTZ NULL,
    PRIMARY KEY (tenant_id, sku),
    CONSTRAINT chk_sku_format CHECK (
        sku ~ '^[A-Z]{3}-[0-9]{3,4}-(LOOSE|[0-9]+(G|KG|ML|L|PC)|[0-9]+X[0-9]+(G|KG|ML|L|PC))(-[A-Z0-9]{1,8})?$'
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_skus_live_product 
    ON public.tenant_skus (tenant_id, product_id) WHERE retired_at IS NULL;

-- 5. sku_aliases
CREATE TABLE IF NOT EXISTS public.sku_aliases (
    tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
    alias TEXT NOT NULL,
    product_id TEXT NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, alias, product_id)
);

CREATE INDEX IF NOT EXISTS idx_sku_aliases_search 
    ON public.sku_aliases (tenant_id, alias);

-- 6. Trigger to mirror tenant_skus to store_products.store_sku
CREATE OR REPLACE FUNCTION sec.sync_store_sku_from_tenant_skus()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.retired_at IS NULL THEN
        UPDATE public.store_products
        SET store_sku = NEW.sku
        WHERE tenant_id = NEW.tenant_id AND product_id = NEW.product_id;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_store_sku ON public.tenant_skus;
CREATE TRIGGER trg_sync_store_sku
AFTER INSERT OR UPDATE ON public.tenant_skus
FOR EACH ROW EXECUTE FUNCTION sec.sync_store_sku_from_tenant_skus();

-- 7. RLS Configuration (Part A Hardened Standard)
ALTER TABLE public.product_families ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_families FORCE ROW LEVEL SECURITY;

ALTER TABLE public.sku_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sku_counters FORCE ROW LEVEL SECURITY;

ALTER TABLE public.tenant_skus ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_skus FORCE ROW LEVEL SECURITY;

ALTER TABLE public.sku_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sku_aliases FORCE ROW LEVEL SECURITY;

-- product_families policies
DROP POLICY IF EXISTS product_families_app_isolation ON public.product_families;
CREATE POLICY product_families_app_isolation ON public.product_families
    FOR ALL TO cartpilot_app
    USING (tenant_id = (SELECT sec.ctx_tenant()))
    WITH CHECK (tenant_id = (SELECT sec.ctx_tenant()));

DROP POLICY IF EXISTS product_families_system_isolation ON public.product_families;
CREATE POLICY product_families_system_isolation ON public.product_families
    FOR ALL TO cp_system
    USING (true)
    WITH CHECK (true);

-- sku_counters policies
DROP POLICY IF EXISTS sku_counters_app_isolation ON public.sku_counters;
CREATE POLICY sku_counters_app_isolation ON public.sku_counters
    FOR ALL TO cartpilot_app
    USING (tenant_id = (SELECT sec.ctx_tenant()))
    WITH CHECK (tenant_id = (SELECT sec.ctx_tenant()));

DROP POLICY IF EXISTS sku_counters_system_isolation ON public.sku_counters;
CREATE POLICY sku_counters_system_isolation ON public.sku_counters
    FOR ALL TO cp_system
    USING (true)
    WITH CHECK (true);

-- tenant_skus policies
DROP POLICY IF EXISTS tenant_skus_app_isolation ON public.tenant_skus;
CREATE POLICY tenant_skus_app_isolation ON public.tenant_skus
    FOR ALL TO cartpilot_app
    USING (tenant_id = (SELECT sec.ctx_tenant()))
    WITH CHECK (tenant_id = (SELECT sec.ctx_tenant()));

DROP POLICY IF EXISTS tenant_skus_system_isolation ON public.tenant_skus;
CREATE POLICY tenant_skus_system_isolation ON public.tenant_skus
    FOR ALL TO cp_system
    USING (true)
    WITH CHECK (true);

-- sku_aliases policies
DROP POLICY IF EXISTS sku_aliases_app_isolation ON public.sku_aliases;
CREATE POLICY sku_aliases_app_isolation ON public.sku_aliases
    FOR ALL TO cartpilot_app
    USING (tenant_id = (SELECT sec.ctx_tenant()))
    WITH CHECK (tenant_id = (SELECT sec.ctx_tenant()));

DROP POLICY IF EXISTS sku_aliases_system_isolation ON public.sku_aliases;
CREATE POLICY sku_aliases_system_isolation ON public.sku_aliases
    FOR ALL TO cp_system
    USING (true)
    WITH CHECK (true);

-- 8. Immutability Triggers (sec.enforce_tenant)
DROP TRIGGER IF EXISTS trg_sec_enforce_tenant ON public.product_families;
CREATE TRIGGER trg_sec_enforce_tenant
BEFORE INSERT OR UPDATE ON public.product_families
FOR EACH ROW EXECUTE FUNCTION sec.enforce_tenant('tenant_only');

DROP TRIGGER IF EXISTS trg_sec_enforce_tenant ON public.sku_counters;
CREATE TRIGGER trg_sec_enforce_tenant
BEFORE INSERT OR UPDATE ON public.sku_counters
FOR EACH ROW EXECUTE FUNCTION sec.enforce_tenant('tenant_only');

DROP TRIGGER IF EXISTS trg_sec_enforce_tenant ON public.tenant_skus;
CREATE TRIGGER trg_sec_enforce_tenant
BEFORE INSERT OR UPDATE ON public.tenant_skus
FOR EACH ROW EXECUTE FUNCTION sec.enforce_tenant('tenant_only');

DROP TRIGGER IF EXISTS trg_sec_enforce_tenant ON public.sku_aliases;
CREATE TRIGGER trg_sec_enforce_tenant
BEFORE INSERT OR UPDATE ON public.sku_aliases
FOR EACH ROW EXECUTE FUNCTION sec.enforce_tenant('tenant_only');

-- 9. Ownership and Grants
ALTER TABLE public.sku_categories OWNER TO cp_migrator;
ALTER TABLE public.product_families OWNER TO cp_migrator;
ALTER TABLE public.sku_counters OWNER TO cp_migrator;
ALTER TABLE public.tenant_skus OWNER TO cp_migrator;
ALTER TABLE public.sku_aliases OWNER TO cp_migrator;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.sku_categories, public.product_families, public.sku_counters, public.tenant_skus, public.sku_aliases TO cartpilot_app, cp_system;
GRANT SELECT ON public.sku_categories TO cp_customer;
