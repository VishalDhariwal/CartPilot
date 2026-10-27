# Track 6: Retire the Monolith Implementation Plan

**Date:** 2026-10-25  
**Service:** `legacy` / Monolith Retirement  
**Parent Specification:** [`docs/specs/16_SERVICES_ARCHITECTURE_PLAN.md`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docs/specs/16_SERVICES_ARCHITECTURE_PLAN.md) §2.1, §2.2, §11 Track 6  

---

## 1. Objectives & Scope

Track 6 is the final migration track of Phase 5. It completes the transition from the monolithic architecture to the decoupled microservices deployment:

1. **Remove Gateway Catch-all to Monolith:**
   - In `gateway/dynamic/routes.yml`, eliminate `monolith-catchall-router` pointing to `monolith-svc`.
   - Add frontend routing rule for web assets (priority 10).
   - If `--with-legacy` is active, route legacy endpoints to `legacy-svc`.

2. **Contain Monolith / Legacy Container:**
   - Rename/configure container `cartpilot` in `docker-compose.yml` to `legacy` under profile `with-legacy` (`CP_SERVICE=legacy`).
   - The default `docker-compose up` boots ONLY microservices (`gateway`, `identity`, `core`, `market`, `copilot`, `worker`, `db`, `redis`).
   - Legacy container boots only when `./bootstrap.sh up --with-legacy` is requested.

3. **Preserve `--monolith` Rollback (Spec 16 §11 Track 6 & §10):**
   - Ensure `docker-compose.monolith.yml` has all fallback flags enabled (`ENABLE_MONOLITH_*_FALLBACK=1`) so running `./bootstrap.sh down && ./bootstrap.sh up --monolith` restores the monolith state without errors.

4. **Verify Gateway Route Coverage:**
   - Update `gateway/check_routes.py` to confirm all active microservice routes are explicitly covered by domain routers.

5. **Sanity Verification:**
   - `python3 -m compileall backend/ services/ packages/ -q`
   - `npm --prefix cartpilot-merchant run check`
   - `./bootstrap.sh doctor`
   - `./bootstrap.sh status`
   - `python3 gateway/check_routes.py`

6. **Documentation & Reporting:**
   - Update `docs/specs/progress/SERVICES_STATUS.md`.
   - Generate `docs/specs/progress/svc-monolith-retire-REPORT.md`.
