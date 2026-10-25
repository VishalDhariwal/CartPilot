# Track 2: Copilot Service Migration Plan (`svc-copilot-PLAN.md`)

**Date:** 2026-10-25  
**Service:** `copilot`  
**Port:** `:8004`  
**Database Role:** `svc_copilot`  
**Architecture:** Single root Docker image (`cartpilot:<tag>`), dynamic dispatch via `entrypoint.py`  

---

## 1. Service Scope & Responsibility

The Copilot service is responsible for store-level operational analytics and natural-language / Hinglish text-to-SQL (Spec 14 & Spec 16 §2.4):
- Role-filtered query assistance for store owners, managers, and staff ("Ask CartPilot").
- Multi-dialect Hinglish parsing, synonym normalization, and domain entity extraction.
- Strict read-only SQL generation restricted exclusively to the 16 analytical views in schema `copilot.*`.
- Conversational state tracking, user feedback capture, and AI consent controls.

---

## 2. Schema Ownership & Database Access

### Tables Owned (Schema `copilot`):
- `copilot.copilot_conversations`: Chat sessions (store_id, user_id, title, timestamps, deleted_at).
- `copilot.copilot_messages`: Individual queries & responses (question, sql_executed, answer_text, status, feedback).

### Read-Only Analytics Views (Schema `copilot`):
The service queries only the 16 published views in `copilot`:
1. `copilot.sales_summary_daily`
2. `copilot.product_sales_daily`
3. `copilot.category_sales_daily`
4. `copilot.customer_purchases`
5. `copilot.inventory_levels`
6. `copilot.stock_movements_daily`
7. `copilot.counter_sales_daily`
8. `copilot.counter_returns`
9. `copilot.cashier_performance`
10. `copilot.hourly_traffic`
11. `copilot.payment_breakdown`
12. `copilot.orders_summary`
13. `copilot.order_items_detail`
14. `copilot.supplier_purchases`
15. `copilot.store_customers`
16. `copilot.staff_activity`

### Invariant I3 & Cross-Schema Rules:
- `svc_copilot` has `USAGE ON SCHEMA copilot, sec, platform, public` and `ALL ON copilot.copilot_conversations, copilot.copilot_messages`.
- `svc_copilot` CANNOT write to `core.*`, `identity.*`, or `market.*`.
- For AI consent (`POST /api/stores/{store_id}/ask/consent`), which updates `identity.stores.settings`, Copilot calls an internal endpoint on Identity (`PUT /internal/stores/{store_id}/ai-consent`) or invokes a dedicated security-definer function `auth.set_store_ai_consent`.

---

## 3. Endpoints to Move

All routes mounted under `/api/stores/{store_id}/ask`:
- `POST   /api/stores/{store_id}/ask` (Ask natural-language / Hinglish question)
- `GET    /api/stores/{store_id}/ask/conversations` (List recent user conversations)
- `GET    /api/stores/{store_id}/ask/conversations/{id}` (Get conversation history)
- `DELETE /api/stores/{store_id}/ask/conversations/{id}` (Soft-delete conversation)
- `POST   /api/stores/{store_id}/ask/messages/{id}/feedback` (Submit helpful/unhelpful rating)
- `GET    /api/stores/{store_id}/ask/schema` (Role-filtered schema overview)
- `GET    /api/stores/{store_id}/ask/status` (AI enablement and self-test health status)
- `POST   /api/stores/{store_id}/ask/consent` (Toggle owner AI consent)

---

## 4. Gateway Routing & Middleware Configuration

In [`gateway/dynamic/routes.yml`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/gateway/dynamic/routes.yml):
- Add `copilot-svc` pointing to `http://copilot:8004`.
- Traefik router rule matching `PathPrefix(`/api/stores/{store_id:[^/]+}/ask`)` at Priority 95.
- Apply middlewares:
  - `strip-cp-headers` (strip incoming client context)
  - `forward-auth` (mints `X-CP-Ctx` via `identity:8001/internal/authz`)
  - `copilot-timeout` (30s timeout for LLM queries)
  - `cors`

---

## 5. Execution Steps

1. **Plan:** Documented in this file.
2. **Build (`services/copilot/`):**
   - Create `pyproject.toml`, `README.md`, `migrations/.gitkeep`.
   - Implement `app/config.py`, `app/auth.py`, `app/metadata.py`, `app/prompt.py`, `app/validator.py`, `app/executor.py`, `app/fuzzy.py`, `app/intents.py`, `app/answer.py`, `app/service.py`, `app/routes.py`, `app/main.py`.
3. **Wire Up:**
   - Update `gateway/dynamic/routes.yml` & `middlewares.yml`.
   - Update `docker-compose.yml` (`copilot` service container).
   - Update `bootstrap.sh` (`cmd_up`, `cmd_down`, `cmd_status`).
4. **Remove from Monolith:**
   - Unmount `copilot_ask_router` from `backend/main.py`.
5. **Check:**
   - Compileall, tsc check, doctor check, TestClient route tests, and security boundary tests.
6. **Report & Stop:**
   - Write `docs/specs/progress/svc-copilot-REPORT.md`, update `SERVICES_STATUS.md`, and **STOP**.
