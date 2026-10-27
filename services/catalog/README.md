# CartPilot Catalog Microservice (`services/catalog`)

**Port:** 8005  
**Service Role:** `svc_catalog`  
**Schema:** `catalog`  
**Spec Reference:** [17_SPLIT_STORE_CORE_PLAN.md](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docs/specs/17_SPLIT_STORE_CORE_PLAN.md) §6 Track C2  

---

## Overview

The Catalog Microservice is the authoritative system of record for:
- Master `products` and `categories`
- Store product listings (`store_products`: prices, online prices, MRP, cost, tax rate, pack options, markdown rules)
- Canonical SKU engine and sequencer (`sku_categories`, `product_families`, `sku_counters`, `tenant_skus`, `sku_aliases`)
- Price history and price changes (`price_history`, `price_changes`)
- Catalog CSV/XLSX imports (`import_jobs`, `import_rows`)
- Transactional event outbox (`catalog.outbox`)

## Published Contract Views
- `catalog.v_store_prices`: Live pricing and product parameters for POS and Orders.
- `catalog.v_items`: Master product labels and category details for Inventory and Store Ops.
- `catalog.v_price_history`: Historical price lookups for POS offline bill validation.

## Internal APIs
- `POST /internal/price-changes`: Applied by Ops Agent for automated markdowns and reverts.
- `POST /internal/products/bulk-prices`: Fast bulk price updates.
