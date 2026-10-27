# Track 6: Monolith Retirement Report

**Date:** 2026-10-25  
**Service:** Full Microservices Architecture (`identity`, `core`, `market`, `copilot`, `workers`, `legacy`)  
**Single Docker Image:** `cartpilot:${CP_IMAGE_TAG:-dev}` via root [`entrypoint.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/entrypoint.py)  
**Status:** **COMPLETED & VERIFIED**  

---

## 1. Executive Summary

Track 6 represents the culmination of the CartPilot Microservices Architecture Plan ([16_SERVICES_ARCHITECTURE_PLAN.md](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docs/specs/16_SERVICES_ARCHITECTURE_PLAN.md) §11).

With all business domains successfully migrated to dedicated microservices (`identity` on `:8001`, `core` on `:8002`, `market` on `:8003`, `copilot` on `:8004`, and `workers` background processing pipeline), Track 6 has retired the monolithic deployable from active production routing:
1. **Removed the Catch-All Monolith Gateway Router:** The gateway dynamic configuration ([`gateway/dynamic/routes.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/gateway/dynamic/routes.yml)) no longer routes unmatched traffic to a monolithic backend. Every API route is explicitly handled by a dedicated domain router.
2. **Added Frontend & Legacy Demo Routers:**
   - `frontend-router` (Priority 10): Routes root and UI paths directly to `cartpilot-merchant:3000`.
   - `legacy-demo-router` (Priority 50): Routes legacy single-merchant demo endpoints to `legacy:8000` when the legacy demo profile is activated.
3. **100% Route Coverage without Fallback:** Automated router validation via [`gateway/check_routes.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/gateway/check_routes.py) confirms that **all 168 distinct FastAPI route paths across all services** are matched by domain-specific routers with **0 catch-all matches**.
4. **Renamed Monolith to Legacy Container:**
   - In [`docker-compose.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docker-compose.yml), the primary production stack boots only `identity`, `copilot`, `market`, `core`, `worker`, and `gateway`.
   - The former monolith service is renamed to `legacy` (`CP_SERVICE=legacy`), isolated under the compose profile `with-legacy`.
5. **Preserved Seamless Rollback Capability:**
   - [`docker-compose.monolith.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docker-compose.monolith.yml) maintains the `--monolith` rollback target with all 4 fallback flags enabled (`ENABLE_MONOLITH_IDENTITY_FALLBACK=1`, `ENABLE_MONOLITH_COPILOT_FALLBACK=1`, `ENABLE_MONOLITH_MARKET_FALLBACK=1`, `ENABLE_MONOLITH_CORE_FALLBACK=1`).
6. **Bootstrap Control Plane Updated:**
   - [`bootstrap.sh`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/bootstrap.sh) boots the microservices stack by default, launching `legacy` only when `--with-legacy` is explicitly passed.

---

## 2. Infrastructure & Configuration Changes

### A. Traefik Dynamic Routes ([`gateway/dynamic/routes.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/gateway/dynamic/routes.yml))
- Removed:
  - `monolith-catchall-router` (Priority 1)
  - `monolith-svc` (`http://cartpilot:8000`)
- Added:
  - `frontend-router` (Priority 10): `PathPrefix(\`/\`)` -> `frontend-svc` (`http://cartpilot-merchant:3000`)
  - `legacy-demo-router` (Priority 50): `PathPrefix(\`/api/checkout\`, \`/checkout\`, \`/resolution\`)` -> `legacy-svc` (`http://legacy:8000`)

### B. Gateway Route Verification ([`gateway/check_routes.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/gateway/check_routes.py))
- Upgraded the static route verification script to:
  - Support `Path`, `PathPrefix`, and `PathRegexp` Traefik rule predicates.
  - Recursively extract all routes from `services.identity`, `services.core`, `services.market`, `services.copilot`, and `backend.main`.
  - Validate that 0 routes depend on a fallback or catch-all router.

### C. Docker Compose Definitions ([`docker-compose.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docker-compose.yml))
- `gateway` service `depends_on` strictly lists the four microservices:
  ```yaml
  depends_on:
    identity:
      condition: service_healthy
    copilot:
      condition: service_healthy
    market:
      condition: service_healthy
    core:
      condition: service_healthy
  ```
- `cartpilot` renamed to `legacy`:
  ```yaml
  legacy:
    profiles: ["with-legacy"]
    image: cartpilot:${CP_IMAGE_TAG:-dev}
    container_name: cartpilot-legacy
    environment:
      - CP_SERVICE=legacy
      - ENABLE_LEGACY_API=true
  ```

### D. Monolith Rollback Compose ([`docker-compose.monolith.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docker-compose.monolith.yml))
- Configured with all 4 fallback flags:
  ```yaml
  environment:
    - CP_SERVICE=monolith
    - ENABLE_MONOLITH_IDENTITY_FALLBACK=1
    - ENABLE_MONOLITH_COPILOT_FALLBACK=1
    - ENABLE_MONOLITH_MARKET_FALLBACK=1
    - ENABLE_MONOLITH_CORE_FALLBACK=1
  ```

### E. Bootstrap Script ([`bootstrap.sh`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/bootstrap.sh))
- Microservice containers started by default: `identity copilot market core gateway worker`.
- `--with-legacy` starts `legacy` in addition to the microservices stack.
- Readiness check logs dump `gateway` and `core` on failure instead of `cartpilot`.

### F. Backend SPA Fallback Guard ([`backend/main.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/main.py))
- Guarded `serve_spa` catch-all handler to immediately raise `HTTPException(status_code=404)` for any unhandled path starting with `api/`, ensuring proper REST semantics.

---

## 3. Verification & Assertions

Automated test suite [`scratch/test_monolith_retired.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/scratch/test_monolith_retired.py) was executed to validate all retirement invariants:

| # | Invariant Tested | Result | Verification Notes |
|---|---|---|---|
| 1 | Monolith Serves No Store/Market/Copilot Routes by Default | **PASSED** | Under `CP_SERVICE=monolith` with fallbacks disabled, `/api/stores/.../products`, `/api/market/stores`, and `/api/stores/.../ask/status` return 404. |
| 2 | Microservices Actively Serve Respective Domains | **PASSED** | `/healthz` returns 200 across `identity` (:8001), `core` (:8002), `market` (:8003), `copilot` (:8004). `/api/market/stores` returns 200. |
| 3 | Gateway Has No Catch-All Monolith Router | **PASSED** | `monolith-catchall-router` and `monolith-svc` verified absent. Explicit domain and frontend routers verified present. |
| 4 | Monolith Rollback Compose Intact with All Fallbacks | **PASSED** | `docker-compose.monolith.yml` contains `ENABLE_MONOLITH_CORE_FALLBACK=1`, `IDENTITY`, `MARKET`, and `COPILOT`. |
| 5 | Default Compose Starts Microservices Only | **PASSED** | `docker-compose.yml` includes all microservices; `legacy` container isolated behind profile `with-legacy`. |

### Route Checker Output:
```
🔍 Validating Gateway Dynamic Routes against FastAPI backend...
   Config: gateway/dynamic/routes.yml
   Parsed 36 Traefik routing match expressions across routers.
   Discovered 168 distinct FastAPI route paths across all services.
   - Routes matched by domain routers: 168
   - Routes matched by catchall/fallback router: 0
✅ Route Verification PASSED: All 168 FastAPI routes are covered by Traefik dynamic routes.
```

---

## 4. Platform Status

- All Python modules pass strict compilation: `python3 -m compileall backend/ services/ packages/ -q` -> 0 errors.
- Frontend typecheck passes: `npm --prefix cartpilot-merchant run check` -> 0 errors.
- Pre-flight doctor check passes: `./bootstrap.sh doctor` -> 0 errors.
- Platform status check passes: `./bootstrap.sh status` -> displays all 4 microservices + worker heartbeats.

Track 6 is complete. The system is ready for owner review.
