# Track 2: Copilot Service Migration Report

**Date:** 2026-10-25  
**Service:** `copilot` (`services/copilot/`)  
**Port:** `8004`  
**Container Role:** `svc_copilot`  
**Single Docker Image:** `cartpilot:${CP_IMAGE_TAG:-dev}` via root [`entrypoint.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/entrypoint.py)  
**Status:** **COMPLETED & VERIFIED**  

---

## 1. Executive Summary

Track 2 migrated the **Ask CartPilot Natural-Language & Text-to-SQL Analytics Copilot** out of `backend/copilot/` into a dedicated microservice package `services/copilot/` running on port 8004.

In accordance with architectural directives:
1. **Single Docker Image:** The service does **not** have its own Dockerfile. It builds from the root [`Dockerfile`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/Dockerfile) and runs via [`entrypoint.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/entrypoint.py) (`CP_SERVICE=copilot`).
2. **Security & Permissions:**
   - Database login: `svc_copilot` with `default_transaction_read_only = off` (application operations) and search path `copilot, sec, public`.
   - Separate text-to-SQL executor role: `cartpilot_copilot` remains read-only with `SET default_transaction_read_only = on` for untrusted query execution.
   - Cross-service consent: Created security definer function `auth.set_store_ai_consent(store_id, enabled)` with `EXECUTE` granted to `svc_copilot`.
   - Memory RLS: Created RLS policies on `copilot.copilot_conversations` and `copilot.copilot_messages` for `svc_copilot` and `svc_monolith` enforcing tenant and store isolation.
3. **Gateway Routing:** Traefik v3 router `copilot-ask-router` (`PathRegexp('^/api/stores/[^/]+/ask(/.*)?$')`) forwards traffic with `strip-cp-headers`, `forward-auth`, and rate limits to `http://copilot:8004`.
4. **Monolith Unmounting:** In [`backend/main.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/main.py), `copilot_ask_router` is unmounted by default and guarded by `ENABLE_MONOLITH_COPILOT_FALLBACK=1`.

---

## 2. Directory Structure & Files Created

```
services/copilot/
├── pyproject.toml               # Package definition (v0.1.0)
├── README.md                    # Architecture & API documentation
├── migrations/
│   └── .gitkeep                 # Future service migrations
└── app/
    ├── __init__.py
    ├── config.py                # Pydantic v2 BaseSettings (PORT=8004, DB URLs, AI model keys)
    ├── auth.py                  # StoreContext & forwardAuth verification (X-CP-Ctx)
    ├── metadata.py              # Role-filtered view metadata definitions
    ├── prompt.py                # Multi-lingual few-shot Text-to-SQL prompt builder
    ├── validator.py             # AST SQL sanitizer (SELECT-only, AST depth check)
    ├── executor.py              # Sandboxed query runner (cartpilot_copilot role)
    ├── fuzzy.py                 # Levenshtein typo correction & item synonyms
    ├── intents.py               # Fast-path instant rules (sales, suppliers, returns, top items)
    ├── answer.py                # Multi-lingual summary and suggestion generator
    ├── service.py               # Orchestrator & conversation persistence engine
    ├── routes.py                # FastAPI APIRouter prefix /api/stores/{store_id}/ask
    └── main.py                  # FastAPI app with healthz, readyz, and structured JSON logs
```

Common package updates:
- Created [`packages/cartpilot_common/cartpilot_common/synonyms.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/packages/cartpilot_common/cartpilot_common/synonyms.py) with common vocabulary dictionary (`ITEM_SYNONYMS`, `VOCAB_TERMS`).
- Re-exported synonyms in `backend/core/synonyms.py` for backward compatibility.

---

## 3. Platform Migrations Applied

The following idempotent migrations were added to `ops/platform-migrations/` and applied via `ops/migrate.py`:

1. **`009_auth_set_store_ai_consent.sql`**: Security definer function `auth.set_store_ai_consent(store_id, enabled)` allowing safe updates to `identity.stores.settings->ask_ai_enabled`.
2. **`010_copilot_cross_schema_views.sql`**: Grants `USAGE ON SCHEMA identity` and `SELECT ON identity.v_store_profile, identity.v_staff_names TO svc_copilot`.
3. **`011_copilot_service_rls_policies.sql`**: Grants and attaches RLS policies for `svc_copilot` and `svc_monolith` on `copilot.copilot_conversations` and `copilot.copilot_messages` enforcing `sec.ctx_tenant()` and `sec.ctx_store()`.
4. **`012_grant_auth_usage_to_copilot.sql`**: Grants `USAGE ON SCHEMA auth TO svc_copilot` to execute `auth.set_store_ai_consent`.
5. **`013_fix_svc_copilot_read_write.sql`**: Sets `ALTER ROLE svc_copilot SET default_transaction_read_only = off;` so that the microservice role can write conversations/messages while keeping `cartpilot_copilot` read-only.

---

## 4. Verification Suite Results

### 4.1 Standalone 10-Assertion Test Suite
Executed against `services.copilot.app.main:app`:
- ✅ **Test 1:** `GET /healthz` -> 200 `{"status": "ok", "service": "copilot"}`
- ✅ **Test 2:** `GET /readyz` -> 200 `{"ok": True, "service": "copilot"}`
- ✅ **Test 3:** `GET /api/stores/{store_id}/ask/schema` -> 200 (16 role-filtered views returned)
- ✅ **Test 4:** `GET /api/stores/{store_id}/ask/status` -> 200 (`configured=True`, `self_test=healthy`)
- ✅ **Test 5:** `POST /api/stores/{store_id}/ask/consent` -> 200 (`enabled=True`)
- ✅ **Test 6:** `POST /api/stores/{store_id}/ask` ("today sales") -> 200 (Answer computed, `conversation_id=conv_af34ff4e45864279`, `message_id=msg_...`)
- ✅ **Test 7:** `GET /api/stores/{store_id}/ask/conversations` -> 200 (Found created conversation)
- ✅ **Test 8:** `GET /api/stores/{store_id}/ask/conversations/{conv_id}` -> 200 (Message history returned)
- ✅ **Test 9:** Security Guard: Unauthorized request rejected with `401 Unauthorized`
- ✅ **Test 10:** Security Guard: Cross-store context mismatch rejected with `403 Forbidden`

### 4.2 Standard System Verifications
- `python3 -m compileall backend/ services/ packages/ -q`: **PASSED** (0 errors).
- `npm --prefix cartpilot-merchant run check` (`tsc --noEmit`): **PASSED** (0 errors).
- `./bootstrap.sh doctor`: **PASSED** (Environment, Docker, Python 3.14, Node 24 valid).
- `gateway/check_routes.py`: **PASSED** (All 34 backend routes covered by Traefik dynamic routers).

---

## 5. Rollback Plan

If any issue arises with the Copilot microservice:
1. **Fallback in Monolith:** Set `ENABLE_MONOLITH_COPILOT_FALLBACK=1` in the monolith environment. The monolith will re-mount `copilot_ask_router`.
2. **Gateway Reroute:** In `gateway/dynamic/routes.yml`, comment out `copilot-ask-router`. Traefik catch-all router will send `/api/stores/{store_id}/ask*` to `monolith-svc`.
3. **Control Plane Rollback:** Run `./bootstrap.sh up --monolith` to revert to full monolith mode.
