# Track 3: Marketplace Service Migration Report

**Date:** 2026-10-25  
**Service:** `market` (`services/market/`)  
**Port:** `8003`  
**Container Role:** `svc_market`  
**Single Docker Image:** `cartpilot:${CP_IMAGE_TAG:-dev}` via root [`entrypoint.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/entrypoint.py)  
**Status:** **COMPLETED & VERIFIED**  

---

## 1. Executive Summary

Track 3 migrated the **Public Marketplace, Catalog Search, Store Directory, AI Shopping Assistant, Model Context Protocol (MCP) Server, and Shopper Order Ratings** out of `backend/marketplace/` and `backend/mcp_server.py` into a dedicated microservice package `services/market/` running on port 8003.

### Core Architectural Guarantees Achieved:
1. **Zero Core Reads Guarantee:** The `svc_market` database role has **no permissions** (`USAGE` or `SELECT`) on schema `core`. All search queries, store listings, category navigation, and autocomplete suggestions read exclusively from `market.listing_search`, `market.store_directory`, and the published contract view `identity.v_public_stores`.
2. **Single Docker Image:** The service does **not** have its own Dockerfile. It builds from the root [`Dockerfile`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/Dockerfile) and runs via [`entrypoint.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/entrypoint.py) (`CP_SERVICE=market`).
3. **Data Privacy Invariant I6:** Search and catalog endpoints never leak internal wholesale costs (`cost_paise`) or exact warehouse stock levels (`on_hand`), publishing only customer-facing availability states (`in_stock`, `low_stock`, `out_of_stock`).
4. **Gateway Routing:** Traefik v3 routers `market-public-router` (priority 70) and `market-ratings-router` (priority 85) route public traffic, agent discovery (`/.well-known/ucp`, `/llms.txt`), and shopper ratings directly to `http://market:8003`.
5. **Monolith Unmounting:** In [`backend/main.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/main.py), `platform_marketplace_router` and `buyer_mcp` are unmounted by default and guarded behind `ENABLE_MONOLITH_MARKET_FALLBACK=1`.

---

## 2. Directory Structure & Files Created

```
services/market/
├── pyproject.toml               # Package definition (v0.1.0)
├── README.md                    # Architecture & API documentation
├── migrations/
│   └── .gitkeep                 # Future service migrations
└── app/
    ├── __init__.py
    ├── config.py                # Pydantic v2 BaseSettings (PORT=8003, DB URLs, Search cache)
    ├── auth.py                  # CustomerContext & forwardAuth verification (X-CP-Ctx)
    ├── search.py                # Decoupled public catalog search & store directory (Zero core reads)
    ├── assistant.py             # Store-aware AI shopping assistant with grounded listing validation
    ├── listing_index.py         # Read model refresh & indexer utilities
    ├── mcp.py                   # FastMCP buyer tools, UCP discovery profile & llms.txt
    ├── routes_ratings.py        # Store public ratings and order rating endpoints
    ├── routes.py                # FastAPI APIRouter prefix /api/market
    └── main.py                  # FastAPI app with healthz, readyz, metrics & structured JSON logs
```

### Shared Common Package Updates:
- Added [`packages/cartpilot_common/cartpilot_common/availability.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/packages/cartpilot_common/cartpilot_common/availability.py) verbatim and re-exported in `backend/inventory/availability.py`.
- Updated `public_transaction()` in [`packages/cartpilot_common/cartpilot_common/db.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/packages/cartpilot_common/cartpilot_common/db.py) to resolve `svc_market` when `CP_SERVICE_ROLE=svc_market`.

---

## 3. Platform Migrations Applied

The following idempotent migration was created and applied via `ops/migrate.py`:

**`014_marketplace_schema_and_views.sql`**:
- Updated `identity.v_public_stores` view to include public store fields (`timezone, opening_hours, fulfillment_modes, delivery_radius_km, delivery_fee_paise, min_order_paise, rating_avg, rating_count`) and filter `WHERE status IN ('live', 'active')` (preserving original 13 column order).
- Added missing columns to `market.store_directory` (`timezone, opening_hours, fulfillment_modes, delivery_radius_km, delivery_fee_paise, min_order_paise, rating_avg, rating_count`) and backfilled from `identity.stores`.
- Backfilled `market.ratable_orders` from `core.orders`.
- Added RLS policies `listing_search_market_isolation` and `store_directory_isolation` allowing read access to `svc_market, cp_public, cp_customer, cartpilot_app`.
- Granted schema privileges on `market` to `svc_market`, `cp_public`, and `cp_customer`.

---

## 4. Verification Suite Results

### 4.1 Standalone 10-Assertion Test Suite
Executed against `services.market.app.main:app`:
- ✅ **Test 1:** Liveness Probe (`GET /healthz`) -> 200 `{"status": "ok", "service": "market"}`
- ✅ **Test 2:** Readiness Probe (`GET /readyz`) -> 200 `{"ok": True, "service": "market", "listing_count": 1070}`
- ✅ **Test 3:** Store Directory (`GET /api/market/stores`) -> 200 (Live stores listed with opening hours and fulfillment modes)
- ✅ **Test 4:** Store Profile (`GET /api/market/stores/{slug}`) -> 200 (Store details, categories, and active status)
- ✅ **Test 5:** Catalog Search & Privacy Invariant I6 (`GET /api/market/search?q=milk`) -> 200 (No wholesale `cost_paise` or `on_hand` exposed)
- ✅ **Test 6:** Autocomplete Suggestions (`GET /api/market/suggest?q=oil`) -> 200 (Fast suggestions returned)
- ✅ **Test 7:** Category Tree (`GET /api/market/categories`) -> 200 (Category tree with item counts)
- ✅ **Test 8:** AI Shopping Assistant (`POST /api/market/assistant/chat`) -> 200 (Grounded reply with validated candidate blocks)
- ✅ **Test 9:** Agent Discovery (`GET /.well-known/ucp` & `GET /llms.txt`) -> 200 (UCP profile with `/mcp` entrypoint & agent documentation)
- ✅ **Test 10:** Ratings Endpoints & Zero Core Reads Enforcement:
  - `GET /api/market/stores/{slug}/ratings` -> 200 (Public ratings summary & star distribution)
  - Database permission check: `SELECT count(*) FROM core.stores;` fails with `InsufficientPrivilege` under `svc_market` (**Zero Core Reads strictly enforced**).

### 4.2 Standard System Verifications
- `python3 -m compileall backend/ services/ packages/ -q`: **PASSED** (0 errors).
- `npm --prefix cartpilot-merchant run check` (`tsc --noEmit`): **PASSED** (0 errors).
- `./bootstrap.sh doctor`: **PASSED** (Environment, Docker, Python 3.14, Node 24 valid).
- `gateway/check_routes.py`: **PASSED** (All 33 backend routes covered by Traefik dynamic routers).

---

## 5. Rollback Plan

If any issue arises with the Marketplace microservice:
1. **Fallback in Monolith:** Set `ENABLE_MONOLITH_MARKET_FALLBACK=1` in the monolith environment. The monolith will re-mount `platform_marketplace_router` and `buyer_mcp`.
2. **Gateway Reroute:** In `gateway/dynamic/routes.yml`, comment out `market-ratings-router` and `market-public-router`. Traefik catch-all router will send `/api/market/*` and `/mcp*` to `monolith-svc`.
3. **Control Plane Rollback:** Run `./bootstrap.sh up --monolith` to revert to full monolith mode.
