# Track 3: Marketplace Microservice Migration Plan

**Date:** 2026-10-25  
**Service:** `market` (`services/market/`)  
**Port:** `8003`  
**Container Login:** `svc_market`  
**Single Docker Image:** `cartpilot:${CP_IMAGE_TAG:-dev}` via root [`entrypoint.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/entrypoint.py)  
**Status:** **IN PROGRESS**  

---

## 1. Objectives & Scope (Spec 16 §2.1, §4.1, §4.3, §11)

Extract the **Marketplace & Discovery** domain out of the monolith into an autonomous microservice:
- **Routes Covered:**
  - Public Marketplace: `/api/market/*` (stores, search, suggest, categories, products, assistant)
  - Shopper Ratings: `POST /api/orders/{order_id}/rate`, `GET /api/orders/{order_id}/rating`, `GET /api/market/stores/{slug}/ratings`
  - Model Context Protocol: `/mcp*` (8 canonical buyer tools), `/.well-known/ucp`, `/llms.txt`
- **Schema & Tables Owned:**
  - `market.listing_search` (denormalized searchable product catalog read model)
  - `market.store_directory` (public store directory and location index)
  - `market.order_ratings` (shopper star ratings and review feedback)
  - `market.ratable_orders` (completed order eligibility read model)
  - `market.outbox` (transactional outbox for marketplace events)
- **Zero Core Reads Guarantee:**
  - `svc_market` has **NO** access to schema `core`.
  - All product and store queries run against `market.listing_search`, `market.store_directory`, or published view `identity.v_public_stores`.
- **Single Docker Image Architecture:**
  - No per-service Dockerfile. Runs via root `Dockerfile` and dynamic dispatch in `entrypoint.py`.

---

## 2. Implementation Steps

1. **Platform Migrations:**
   - Update `identity.v_public_stores` to include public store fields (`timezone, opening_hours, fulfillment_modes, delivery_radius_km, delivery_fee_paise, min_order_paise, rating_avg, rating_count`) and filter `WHERE status IN ('live', 'active')`.
   - Update `market.store_directory` to store these attributes and backfill from `identity.stores`.
   - Populate `market.ratable_orders` from completed orders.
   - Attach service RLS policies for `svc_market` and `svc_monolith` on `market.order_ratings`, `market.ratable_orders`, `market.store_directory`, and `market.listing_search`.

2. **Scaffold `services/market/`:**
   - `pyproject.toml`, `README.md`, `migrations/.gitkeep`.
   - `services/market/app/`:
     - `config.py`: Port 8003, DB URLs, search limits.
     - `auth.py`: Context extraction (`X-CP-Ctx`, customer tokens for order rating).
     - `search.py`: Decoupled search, store listing, suggestions, categories from `market.listing_search` and `market.store_directory`.
     - `assistant.py`: Shopping AI assistant with grounded product validation.
     - `listing_index.py`: Indexing and read model refresh utilities.
     - `routes.py`: `/api/market/*` router.
     - `routes_ratings.py`: Shopper rating endpoints (`/api/orders/{id}/rate`, etc.).
     - `mcp.py`: FastMCP HTTP app mounted on `/mcp`.
     - `main.py`: FastAPI app with `/healthz`, `/readyz`, `/metrics`, `/.well-known/ucp`, `/llms.txt`.

3. **Wire Gateway & Infrastructure:**
   - Update `gateway/dynamic/routes.yml`: add `market-router` (priority 70) matching `/api/market`, `/mcp`, `/api/orders/{id}/rate` to `market-svc` (`:8003`).
   - Update `docker-compose.yml`: add `market` service container using single image.
   - Update `bootstrap.sh`: add `market` to `cmd_up`, `cmd_down`, `cmd_status`.
   - Update `entrypoint.py`: ensure `market` service dispatches `services.market.app.main:app`.

4. **Monolith Unmounting:**
   - Guard marketplace router, MCP mounting, and ratings routes in `backend/main.py` behind `ENABLE_MONOLITH_MARKET_FALLBACK=1`.

5. **Verifications:**
   - 10-assertion test suite.
   - `python3 -m compileall backend/ services/ packages/ -q`.
   - `npm --prefix cartpilot-merchant run check`.
   - `./bootstrap.sh doctor`.
   - `venv/bin/python gateway/check_routes.py`.

6. **Documentation & Stop:**
   - Update `docs/specs/progress/SERVICES_STATUS.md`.
   - Create `docs/specs/progress/svc-market-REPORT.md`.
   - Stop and wait for owner OK.
