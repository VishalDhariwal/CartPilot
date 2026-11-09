-- Migration 020: Inventory Stockout & Replenishment Intelligence
-- Adds configurable running_out_warning_days threshold to storeops.ops_policies
ALTER TABLE storeops.ops_policies
  ADD COLUMN IF NOT EXISTS running_out_warning_days INTEGER NOT NULL DEFAULT 5;

-- Ensure svc_storeops can read supplier catalog for stockout replenishment POs
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'procurement' AND tablename = 'supplier_products' AND policyname = 'supplier_products_app_isolation') THEN
    ALTER POLICY supplier_products_app_isolation ON procurement.supplier_products TO cartpilot_app,svc_core,svc_identity,svc_market,svc_monolith,svc_worker_core,svc_worker_market,svc_storeops;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'procurement' AND tablename = 'suppliers' AND policyname = 'suppliers_app_isolation') THEN
    ALTER POLICY suppliers_app_isolation ON procurement.suppliers TO cartpilot_app,svc_core,svc_identity,svc_market,svc_monolith,svc_worker_core,svc_worker_market,svc_storeops;
  END IF;
END $$;

GRANT SELECT ON procurement.supplier_products TO svc_storeops;
GRANT SELECT ON procurement.suppliers TO svc_storeops;


