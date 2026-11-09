# Ask CartPilot (Text-to-SQL for Store Owners) — Build & Handover Report

**Specification:** `docs/specs/14_ASK_CARTPILOT_TEXT2SQL_PLAN.md`  
**Status:** Completed  
**Verification:**
- Frontend: `npm run check` (`tsc --noEmit`) passed with **0 errors**.
- Backend: `python -m py_compile` passed on all copilot modules with **0 errors**.
- Database: Migration `012_copilot.sql` successfully applied; role `cartpilot_copilot` created and safety-configured.
- Isolation Self-Test: All 4 safety assertions passed (`public_table_forbidden`, `unscoped_view_returns_zero`, `default_read_only`, `no_superuser_or_bypassrls`).

---

## 1. Architecture Implemented

```
Question ──► Ask API (/api/stores/{id}/ask)
                  │
                  ├─► Fast path: Rule Intents (intents.py) ──► instant deterministic answer
                  │
                  ├─► Prompt Builder (prompt.py) from role-filtered metadata
                  ├─► LLM (generate_structured with CopilotLLMOutput schema)
                  │        └─► {sql, plan, chart, clarify, language}
                  │
                  ├─► AST Validator (validator.py using sqlglot, Postgres dialect)
                  │        ├─► Single SELECT, allowed views/columns, allow-listed functions
                  │        └─► On failure: 1 repair attempt
                  │
                  ├─► Executor (executor.py using dedicated cartpilot_copilot pool)
                  │        ├─► READ ONLY transaction, 3s timeout, 500ms lock timeout
                  │        ├─► SET LOCAL app.tenant_id, app.store_id, TIME ZONE
                  │        ├─► Wrapped query: SELECT * FROM (<sql>) AS q LIMIT 201
                  │        └─► On EXEC_ERROR: 1 repair attempt
                  │
                  ├─► Answer Builder (answer.py)
                  │        ├─► Single value (big number) / Table / Chart formatting
                  │        └─► Regex anti-hallucination number verification
                  │
                  └─► Store in copilot_conversations & copilot_messages
```

---

## 2. Deliverables Summary

### 2.1 Database & Roles (`ops/`)
1. **`ops/migrations/012_copilot.sql`**:
   - Creates NOLOGIN role `cartpilot_copilot_owner` (`NOSUPERUSER`, `NOBYPASSRLS`).
   - Creates schema `copilot` owned by `cartpilot_copilot_owner`.
   - Creates memory & log tables with FORCE RLS: `copilot_conversations` and `copilot_messages` (granted to `cartpilot_app`, never to `cartpilot_copilot`).
   - Creates all 16 `copilot.*` views `WITH (security_barrier = true)` filtering `WHERE store_id = current_setting('app.store_id', true)`.
   - Adds indexes on `pos_sales (store_id, sold_at)` and `stock_movements (store_id, product_id, created_at)`.
2. **`ops/scripts/create_copilot_role.py`**:
   - Idempotently creates/alters role `cartpilot_copilot` (`LOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, `CONNECTION LIMIT 10`).
   - Sets `statement_timeout = '4s'`, `idle_in_transaction_session_timeout = '10s'`, `default_transaction_read_only = on`.
   - Revokes all permissions on `public` schema and grants `USAGE & SELECT` on `copilot` schema.
3. **Environment & Docker Config**:
   - Updated `.env.example`, `.env`, and `docker-compose.yml` with `COPILOT_DB_PASSWORD` and `COPILOT_DATABASE_URL`.

### 2.2 Backend Package (`backend/copilot/`)
| File | Role & Implementation |
|---|---|
| `metadata.py` | Canonical metadata dictionary for all 16 views. Role filtering drops money-sensitive views (`expenses`, `cash_closings`) and money columns for staff unless `staff_can_see_money` is true. Column kinds (`money`, `qty`, `date`, `number`, `text`). |
| `validator.py` | Strict `sqlglot` AST validator: enforces single statement, SELECT only, qualifies unqualified view names, verifies allowed columns, enforces function allow-list (blocks `set_config`, `current_setting`, `pg_*`, `lo_*`), cost guards (max 4 joins, max 3 CTEs, max depth 4, rejects cross joins without conditions). |
| `executor.py` | Dedicated connection pool (min 1, max 5) using `COPILOT_DATABASE_URL`. Scoped execution inside `BEGIN READ ONLY; SET LOCAL statement_timeout = '3s'; SET LOCAL app.store_id = %s; SELECT * FROM (<sql>) AS q LIMIT 201; ROLLBACK;`. Includes 4-point safety self-test and `/readyz` integration. |
| `prompt.py` | Renders dynamic system prompt with role-filtered schema, strict KPI rules (sales, counter sales, online sales, profit coverage, low stock, staff actions), and 8 few-shot examples. Structured output schema `CopilotLLMOutput`. |
| `intents.py` | Fast-path heuristic rules ported and enhanced from `storeapp/ask.py` for instant free queries (sales today/yesterday, top selling items, cancelled bills, supplier dues) with role money guards. |
| `answer.py` | Formats single values (`₹`, `kg`, counts), tables with sticky headers, charts (bar/line), and generates multi-row summaries via `generate_text`. Implements strict regex anti-hallucination number checking dropping prose if unbacked numbers appear. |
| `service.py` | Orchestration pipeline: question normalization, 60s cache, fast path check, consent & health check, 4-turn conversation memory, LLM call, 1-attempt repair on validation or execution errors, and logging without raw rows. |
| `routes.py` | API mounted at `/api/stores/{store_id}/ask`: `POST /`, `GET /conversations`, `GET /conversations/{id}`, `DELETE /conversations/{id}`, `POST /messages/{id}/feedback`, `GET /schema`, `GET /status`, `POST /consent`. Rate limited to 30/hr per user and 300/day per store. |

### 2.3 Frontend Implementation (`cartpilot-merchant/`)
| File | Description |
|---|---|
| `pages/store-admin/AskPage.tsx` | Full-page desktop and mobile chat interface. Desktop 3-column layout (Conversation history on left, chat stream in center, collapsible "What can I ask?" on right). Web Speech API mic button for voice input in English/Hinglish. URL `?q=` handling. |
| `components/store-admin/ask/ConversationList.tsx` | New chat button, list of recent 20 chats with relative timestamps and delete button. |
| `components/store-admin/ask/AnswerCard.tsx` | User bubble, big value line, summary text, chart, table, "How I got this" expander, feedback 👍/👎, and follow-up suggestion chips. |
| `components/store-admin/ask/ResultTable.tsx` | Sortable columns, right-aligned numbers, ₹ and kg formatting, "Show all N rows" after 10 rows, and client-side CSV download. |
| `components/store-admin/ask/ResultChart.tsx` | Recharts bar and line visualization based on LLM chart hints. |
| `components/store-admin/ask/HowComputed.tsx` | Expandable section with plan, data used, row count, execution latency, source badge ("Quick answer" vs "AI"), and monospace SQL block with Copy button for owner/manager. |
| `components/store-admin/ask/SuggestionChips.tsx` | Grouped question suggestions (**Sales · Items · Stock · Staff · Suppliers · Money**) filtered by role permissions. |
| `components/store-admin/ask/ConsentCard.tsx` | One-time owner consent banner with "Enable AI Answers" button explaining privacy boundaries. |
| `components/store-admin/AskSheet.tsx` | Redirects directly to `/store-admin/ask`. |
| `StoreAdminLayout.tsx` | Added **Ask** navigation item directly under **Today** in `MAIN_NAV_ITEMS`. |
| `lib/api/platform.ts` | Added `askCopilot`, `getCopilotConversations`, `getCopilotConversationMessages`, `deleteCopilotConversation`, `submitCopilotFeedback`, `getCopilotSchema`, `getCopilotStatus`, `setCopilotConsent`. |
| `App.tsx` | Registered route `<Route path="/store-admin/ask" component={AdminAsk} />`. |

### 2.4 Test Suites & Evals
| File | Description |
|---|---|
| `tests/copilot/test_validator.py` | Unit test suite verifying validator accepts aggregates, CTEs, window functions, date filters, ILIKE, and UNIONs; and strictly rejects multiple statements, semicolons, comments, DML/DDL, system tables, hidden money columns, forbidden functions, and `SELECT *` from views. |
| `tests/copilot/test_isolation.py` | Integration test suite verifying multi-tenant isolation, fail-closed view behavior (0 rows when store_id is unset), and DB role boundary. |
| `tests/copilot/test_metadata_matches_views.py` | Asserts that `COPILOT_SCHEMA` metadata columns match `information_schema.columns` for `copilot.*` views. |
| `backend/copilot/evals/golden.yaml` | 40+ golden benchmark cases covering sales, items, loose goods, staff, suppliers, expenses, online orders, and profit coverage. |
| `scripts/copilot_eval.py` | Benchmark script executing golden questions against database views, comparing outputs against ground-truth expected SQL results. |

---

## 3. How to Run Tests and Verification

Per Ground Rule 2 ("Don't run test suites without the owner's permission"), the tests are written and ready for the owner to run:

```bash
# 1. Run Validator Unit Tests (pure unit tests, no DB needed)
./venv/bin/pytest tests/copilot/test_validator.py -v

# 2. Run Metadata-to-View Match Test
./venv/bin/pytest tests/copilot/test_metadata_matches_views.py -v

# 3. Run Isolation and Security Tests
./venv/bin/pytest tests/copilot/test_isolation.py -v

# 4. Run Golden Eval Benchmark Suite
./venv/bin/python scripts/copilot_eval.py
```
