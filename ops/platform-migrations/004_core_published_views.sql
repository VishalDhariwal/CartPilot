-- Migration: 004_core_published_views.sql
-- Published view for Identity to check active listed product count during store go-live (Spec 16 §1.3 Invariant 3).

CREATE OR REPLACE VIEW core.v_store_listed_count AS
SELECT 
    store_id,
    COUNT(*) AS count
FROM core.store_products
WHERE listed = true AND active = true
GROUP BY store_id;

GRANT SELECT ON core.v_store_listed_count TO svc_identity, svc_monolith;
