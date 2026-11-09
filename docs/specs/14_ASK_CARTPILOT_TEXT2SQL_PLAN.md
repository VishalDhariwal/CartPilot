# 14 — "Ask CartPilot": Text-to-SQL for Store Owners

**For:** the implementing agent
**What it is:** a dedicated page in the store app (`/store-admin/ask`) where the owner or staff type a question in plain English or Hinglish ("aaj kitna becha?", "which items didn't sell this month?", "how much did Raju bill today?") and get a short answer, a table and, where useful, a chart. Every answer can show exactly how it was computed.
**Replaces:** the rule-based "Ask" in spec 11 §13. Keep those rules only as a fast path (§7.1).
**Reference:** the FactoryOS Text2SQL pattern (read-only view layer, read-only DB role, one metadata file, a deterministic validator, strict KPI rules, short memory, "View SQL"). This plan adapts it to CartPilot and closes two weak spots in that design (§1.2).

---

## 0. Ground rules

1. **Don't commit or push anything.** The owner handles git.
2. **Don't run test suites without the owner's permission.** Write the tests (§11); the owner runs them. `tsc --noEmit` and Python `ast.parse` checks are fine.
3. **Use the existing LLM wrapper** `backend/engine/llm.py` (`generate_structured`, `generate_text`). It already handles OpenAI/Gemini, provider preference (`LLM_PROVIDER`) and timeouts. Don't add another SDK.
4. **The LLM never touches real tables and never writes.** It only sees and queries the `copilot` schema, through a separate read-only database role, inside a read-only transaction scoped to one store.
5. **No online-payment or refund data** in this feature (out of scope for now). Counter returns/cancelled bills are fine; they are store operations.
6. **Store isolation comes from the database, not from the LLM's SQL.** The query result must be correct even if the model forgets a filter or tries to remove one.
7. **Numbers in answers come from query results only.** The model never computes or invents a number in prose (§7.4).
8. Plain words in the UI; ₹ and kg/pcs formatting as in spec 11.

---

## 1. Architecture

```
Question ──► Ask API ──► (fast path: rule intents) ──► answer
                  │
                  ├─► build prompt from copilot_metadata (only views/columns this role may see)
                  ├─► LLM → {sql, plan, chart_hint, clarify?}
                  ├─► Validator (sqlglot AST): single SELECT, allow-listed views/columns/functions, no catalogs
                  │        └─ on failure: one repair attempt with the error
                  ├─► Executor: copilot DB role, READ ONLY txn, SET LOCAL app.store_id/tenant_id/TimeZone,
                  │             statement_timeout, wrapped LIMIT
                  ├─► Answer builder: deterministic formatting; LLM summary only over returned rows (+ number check)
                  └─► log + return {answer, table, chart, how_computed}
```

New package: `backend/copilot/`

| File | What it does |
|---|---|
| `metadata.py` | The single source of truth (§3) |
| `prompt.py` | Renders the system prompt from metadata and KPI rules (§4) |
| `validator.py` | AST checks (§5) |
| `executor.py` | Read-only, store-scoped execution (§6) |
| `answer.py` | Answer and chart building, number check (§7.3–7.4) |
| `intents.py` | Fast-path rules (the current `storeapp/ask.py` logic moved here) |
| `service.py` | Orchestration, memory, caching, logging |
| `routes.py` | API (§8) |
| `evals/golden.yaml` + `scripts/copilot_eval.py` | Quality checks (§11) |

### 1.2 What we do better than the reference

- **The tenant check is not a string search.** The reference checks `tenant_id in sql_query`, which a comment or a string literal can satisfy. Here, isolation comes from **row-level security on the base tables plus a `store_id` filter inside every view**, both bound to `SET LOCAL app.store_id` by the executor. The LLM never writes a store filter and can't change it.
- **The LIMIT is not string appending.** The reference adds `LIMIT 100` if the word "limit" is missing, which breaks on subqueries and on `LIMIT` inside a CTE. Here the executor **wraps** the query: `SELECT * FROM (<sql>) AS q LIMIT 201`.
- **Functions are on an allow-list.** This stops `set_config('app.store_id', …)`, `pg_sleep`, `pg_read_file`, `dblink`, `lo_*` and so on, which would otherwise defeat the store binding or the server.

---

## 2. Database layer — migration `ops/migrations/012_copilot.sql`

### 2.1 Roles

1. **`cartpilot_copilot_owner`**: `NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`. It owns all `copilot.*` views. It gets `SELECT` only on the base tables/columns the views need. Because it isn't the table owner, and the store tables have FORCE RLS, **RLS applies to every view read**.
2. **`cartpilot_copilot`** (the login role used by the executor): `LOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, `NOCREATEDB`, `NOCREATEROLE`, `CONNECTION LIMIT 10`. Grants:
   - `GRANT USAGE ON SCHEMA copilot`, `GRANT SELECT ON ALL TABLES IN SCHEMA copilot`, and default privileges for future views.
   - `REVOKE ALL ON SCHEMA public FROM cartpilot_copilot`, and `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM cartpilot_copilot`.
   - `ALTER ROLE cartpilot_copilot SET statement_timeout = '4s'`, `idle_in_transaction_session_timeout = '10s'`, `default_transaction_read_only = on`.
   - **Its password is not in the migration.** Create the login role with `ops/scripts/create_copilot_role.py`, which reads `COPILOT_DB_PASSWORD` from env and is idempotent. The migration creates the NOLOGIN owner role and the views. It grants to `cartpilot_copilot` inside a `DO` block only if the role exists, and the setup script re-applies the grants.
3. Add `COPILOT_DATABASE_URL` to `.env.example` and `docker-compose.yml` (API service). **If it's unset, Ask runs in fast-path-only mode** and the page says "AI answers aren't set up yet".

### 2.2 Isolation inside views

Every view:
- includes `store_id`, and filters `WHERE <base>.store_id = current_setting('app.store_id', true)`. If the setting is missing, the result is empty (fail closed);
- is created `WITH (security_barrier = true)`, so user-supplied predicates can't be pushed below the store filter.

The base tables already have FORCE RLS on `store_id` (migration 007/010). **Verify the policies fail closed** when `app.store_id` is unset: with no setting, a `SELECT count(*)` from each base table as `cartpilot_copilot_owner` must return 0. Put this check in the startup self-test (§6.3).

### 2.3 Units and money in views

The LLM must never deal with paise or grams:
- Money columns end in `_rupees`, type `numeric(12,2)`, computed as `paise / 100.0`.
- Quantities are in **display units**. Loose goods go in kg or L (`grams / 1000.0`), packs in pcs. Each row carries a `unit_label` (`'kg' | 'L' | 'pcs'`).
- Dates and times are converted to the store's local time in the view: `(ts AT TIME ZONE s.timezone)`. Each view exposes a local `*_at` timestamp, a `*_date` date and an `hour` (0–23), so the LLM rarely needs timezone maths.
- Use the same formulas as the app. Line totals are already stored (`line_total_paise`). Cost uses the stored snapshot (`cost_paise`, `cost_unit_qty`) as `line_total(qty, cost, cost_unit_qty)`, written in SQL as `ROUND(qty::numeric * cost_paise / cost_unit_qty)`. For pieces, divide by 1, which is consistent with `round_half_up` on integer inputs (`backend/core/pricing.py`).

### 2.4 The views (v1)

Names are what the LLM sees. Keep column names plain and self-explanatory. 🔒 = money-sensitive (§3.2).

| View | One row per | Columns (main) |
|---|---|---|
| `copilot.items` | item in this shop (active + archived) | `item_name, brand, category, sold_as ('pack','loose'), unit_label, in_stock_qty, counter_price_rupees` (per pc or per kg/L), `online_price_rupees, mrp_rupees, cost_price_rupees🔒, stock_value_at_cost_rupees🔒, listed_online, is_active, last_sold_at, days_since_last_sale, nearest_expiry_date` |
| `copilot.daily_sales` | **local date** (canonical KPI view) | `sale_date, counter_sales_rupees🔒, online_sales_rupees🔒, counter_returns_rupees🔒, total_sales_rupees🔒, bills_count, online_orders_completed, avg_bill_rupees🔒` |
| `copilot.counter_bills` | counter bill | `bill_code` (first 8 of id, upper), `sold_at, sale_date, hour, weekday` (Mon…Sun), `cashier_name, payment_mode ('cash','upi','card'), items_total_rupees🔒, discount_rupees🔒, round_off_rupees🔒, bill_total_rupees🔒, status ('completed','partially_returned','returned','cancelled'), made_offline, needs_check` |
| `copilot.counter_bill_lines` | bill line | `bill_code, sale_date, hour, cashier_name, item_name, category, unit_label, qty, line_total_rupees🔒, discount_share_rupees🔒, net_rupees🔒, cost_rupees🔒, profit_rupees🔒` (null if cost unknown), `returned_qty, entered_as` ('qty','weight','amount') |
| `copilot.online_orders` | online order | `order_code, placed_at, order_date, hour, status` (plain labels: New, Packing, Ready, On the way, Done, Cancelled, Timed out), `pickup_or_delivery, customer_first_name, items_count, order_total_rupees🔒, paid_where ('online','at store'), completed_at, minutes_to_complete` |
| `copilot.online_order_lines` | online order line | `order_code, order_date, item_name, category, unit_label, qty, pack_label, line_total_rupees🔒, cost_rupees🔒, profit_rupees🔒` |
| `copilot.stock_changes` | stock movement | `changed_at, change_date, item_name, unit_label, change_qty` (+/−, display units), `reason_label` (Sold at counter, Online order, Received from supplier, Stock count fix, Damaged, Expired, Returned by customer, Opening stock, Repacked), `by_person, note` |
| `copilot.counter_returns` | return or cancelled bill | `returned_at, return_date, bill_code, kind ('return','cancelled bill'), amount_given_back_rupees🔒, given_back_by ('cash','upi','card','none'), by_person, reason, put_back_on_shelf` |
| `copilot.goods_received` | goods-received line | `received_at, received_date, supplier_name, item_name, unit_label, qty, cost_per_unit_rupees🔒` (per pc or per kg), `value_rupees🔒, batch_number, expiry_date` |
| `copilot.suppliers` | supplier | `supplier_name, items_supplied_count, total_received_rupees🔒, total_paid_rupees🔒, amount_due_rupees🔒, payment_terms_days, last_delivery_date` |
| `copilot.expenses` 🔒 | expense (not deleted) | `spent_on, category, amount_rupees, paid_from, note` |
| `copilot.cash_closings` 🔒 | day closing | `business_date, expected_cash_rupees, counted_cash_rupees, difference_rupees, closed_by, note` |
| `copilot.staff_activity` | activity log row | `happened_at, activity_date, person, role, what` (plain label of the action), `summary, amount_rupees🔒` |
| `copilot.expiring_batches` | batch with stock | `item_name, batch_number, expiry_date, days_to_expiry, qty, unit_label` |
| `copilot.ratings` *(only if spec 13 §3 is built)* | rating | `rated_date, order_code, stars, tags, comment` |
| `copilot.customer_issues` *(only if spec 13 §4 is built)* | issue | `reported_date, order_code, kind, status, resolution` |

**Never in any view:**
- phone numbers, emails, addresses, lat/lng, customer ids;
- password hashes, tokens, OTPs;
- Razorpay ids, payment refs and UPI refs;
- pickup codes;
- internal hash-chain columns, idempotency keys, raw `details` JSON;
- other stores' data.

Customers appear by **first name only**.

**Indexes:** the views lean on existing indexes (`store_id, created_at`). Add `(store_id, sold_at)` on `pos_sales` and `(store_id, product_id, created_at)` on `stock_movements` if they're missing.

---

## 3. Metadata — `backend/copilot/metadata.py` (single source of truth)

### 3.1 Shape

```python
COPILOT_SCHEMA = {
  "copilot.counter_bills": {
    "description": "Bills made at the shop counter. One row per bill. Times are shop local time.",
    "grain": "one row per bill",
    "sensitivity": "mixed",          # 'none' | 'mixed' | 'money'
    "columns": [
      {"name": "bill_code", "type": "text", "description": "Short bill number shown on receipts."},
      {"name": "sale_date", "type": "date", "description": "Local date of the sale."},
      {"name": "cashier_name", "type": "text", "description": "Staff member who made the bill. Use ILIKE."},
      {"name": "payment_mode", "type": "text", "enum": ["cash", "upi", "card"]},
      {"name": "bill_total_rupees", "type": "numeric", "unit": "INR", "money": True,
       "description": "Final amount paid for the bill after discount and round-off."},
      {"name": "status", "type": "text",
       "enum": ["completed", "partially_returned", "returned", "cancelled"],
       "description": "Exclude 'cancelled' when counting sales."},
    ],
    "sample_questions": ["How many bills today?", "Sales by payment mode this week"],
  },
  # … every view from §2.4
}
```

It drives:
1. the system prompt (§4);
2. the validator allow-list of views **and columns** (§5);
3. `GET /api/stores/{id}/ask/schema` (powers the "What can I ask?" help panel);
4. the suggested questions on the page.

A unit check (§11) asserts metadata and the actual view columns match (it reads `information_schema.columns` for schema `copilot`).

### 3.2 Role filtering

Before building the prompt and validating, filter metadata by the viewer:
- **owner/manager:** everything.
- **staff:** drop views with `sensitivity="money"` and every column with `money: True`, **unless** the store setting `staff_can_see_money` is on.

The prompt for staff never mentions those columns, and the validator rejects them (§5).

---

## 4. Prompt — `backend/copilot/prompt.py`

The system prompt has these parts, in order:

1. **Role:** "You write ONE PostgreSQL SELECT query over the views below to answer a shop owner's question. You never answer from memory. If the question can't be answered from these views, set `clarify` instead of guessing."
2. **Views and columns:** rendered from filtered metadata (name, grain, description, columns with type, enum and unit).
3. **Strict rules:**
   - Use only the views listed. Never use schemas other than `copilot`. Never use system tables.
   - **Don't filter by store.** The data is already only this shop's.
   - **Names are free text:** `ILIKE '%…%'` on item_name, category, cashier_name, person, supplier_name, customer_first_name. Never `=` on names. Item names may be Hindi words in English letters (atta, chawal, dal, cheeni, tel); match them with ILIKE.
   - **Dates:** use the local date columns (`sale_date`, `order_date`, …) with `current_date` (the session is already in the shop's timezone). Never hardcode calendar dates unless the user gives one.
     - "today" = `= current_date`
     - "yesterday" = `= current_date - 1`
     - "this week" = `>= date_trunc('week', current_date)` (Monday start; same as the Money page)
     - "last 7 days" = `>= current_date - 6`
     - "this month" = `>= date_trunc('month', current_date)`
     - "last month" = `>= date_trunc('month', current_date) - interval '1 month' AND < date_trunc('month', current_date)`
   - **Quantities:** they're already in kg/L or pcs, with `unit_label`. **Never add quantities with different `unit_label`s.** When summing qty across items, group by `unit_label`.
   - **Money** columns end with `_rupees`. Round to 2 decimals in the output.
   - Always give result columns readable aliases (`AS total_sales`, `AS item`, `AS sold_qty`).
   - For "top/most/least" questions, ORDER BY and LIMIT 10 unless the user asks for a number.
   - At most 200 rows. Prefer aggregates over raw rows.
4. **KPI definitions (must match the app):**
   - **Sales (total):** `SELECT coalesce(sum(total_sales_rupees),0) FROM copilot.daily_sales WHERE …`. Always use `daily_sales` for "sales/revenue/kitna becha (₹)" totals and trends.
   - **Counter sales:** `counter_bills` with `status <> 'cancelled'`, summing `bill_total_rupees`. Returns are separate (in `counter_returns`).
   - **Online sales:** `online_orders` with `status = 'Done'`, summing `order_total_rupees`.
   - **Bills count:** count of `counter_bills` with `status <> 'cancelled'`.
   - **Average bill:** `avg_bill_rupees` from `daily_sales` (or the sum of bill totals ÷ bills count).
   - **Profit:** sum of `profit_rupees` from `counter_bill_lines` + `online_order_lines`. Lines with an unknown cost have a NULL profit. **Always also return coverage:** `round(100.0 * sum(net_rupees) FILTER (WHERE profit_rupees IS NOT NULL) / nullif(sum(net_rupees),0), 0) AS cost_known_pct`.
   - **Item sold quantity:** `sum(qty) - sum(returned_qty)` from the bill lines + online lines, grouped by item_name and unit_label.
   - **Not selling:** `items` where `is_active` and `in_stock_qty > 0` and (`days_since_last_sale >= 30` or `last_sold_at IS NULL`).
   - **Running low:** don't compute your own rule. Use `copilot.items.in_stock_qty` ordered ascending, and explain it's by quantity left.
   - **Staff performance:** bills/sales by `cashier_name` from `counter_bills`; discounts by `cashier_name` (sum of `discount_rupees`); cancellations from `staff_activity` where `what = 'Cancelled bill'`.
5. **Few-shot examples:** 8 pairs (question → SQL), generated from `evals/golden.yaml` entries marked `few_shot: true`. Include: today's sales, top items this week by quantity (grouped by unit), sales by hour today, cashier comparison, not-selling items, supplier dues, Hinglish ("kal kitne bill bane?"), and a follow-up.
6. **Output format** (`generate_structured`, JSON):

```json
{"sql": "…", "plan": "one short sentence in plain words of what the query does",
 "chart": {"type": "none|bar|line", "x": "col", "y": "col"},
 "clarify": null, "language": "en|hi-latn"}
```

`language` records whether the user wrote in Hinglish. The answer text follows it (§7.3).

**Prompt size:** keep it under ~6k tokens. Column descriptions are one line each.

---

## 5. Validator — `backend/copilot/validator.py`

Use **`sqlglot`** (Postgres dialect), added to `requirements.txt`. It gives a real AST: tables, CTEs, columns and function calls. Reject on parse failure.

`validate(sql: str, allowed: AllowedSchema) -> ValidatedQuery` checks, in order:

1. **Basic hygiene:** length ≤ 4000 chars. Strip one trailing `;`. Reject any other `;`. Reject comments (`--`, `/*`), dollar-quoting (`$$`) and any `\` escape.
2. **Single statement**, and the root is `SELECT` (a `UNION` / `INTERSECT` / `EXCEPT` of SELECTs is allowed). Also allowed: `WITH` (CTEs). Rejected: `WITH RECURSIVE`, `SELECT … INTO`, `FOR UPDATE/SHARE`, `LOCK`, `TABLESAMPLE`, and any DML/DDL node anywhere in the tree.
3. **Relations:** every table reference is either a CTE defined in the same query, or `copilot.<view>` in the role's allowed set. An unqualified view name gets qualified to `copilot.<name>` if it matches; anything else is rejected. No `pg_*`, `information_schema`, `public.*` or other schemas.
4. **Columns:** every column reference resolves to an allowed column of a referenced view or CTE output (use sqlglot's `qualify` with a schema built from metadata). Money columns are rejected for roles without money access. `SELECT *` is only allowed from a CTE, never directly from a view (it keeps hidden columns hidden for staff and keeps outputs readable).
5. **Functions:** allow-list only:
   - aggregates: `count, sum, avg, min, max`, `string_agg` (with LIMIT), `bool_or, bool_and`;
   - arithmetic and maths: `round, abs, ceil, floor, greatest, least, coalesce, nullif`;
   - text: `lower, upper, trim, length, initcap, concat, left, right, replace, split_part, position`;
   - dates: `date_trunc, date_part, extract, to_char, make_date, age, current_date, now, localtimestamp`, interval literals;
   - `CASE`, `CAST` (to numeric, int, text, date only);
   - window functions: `row_number, rank, dense_rank, lag, lead` with `OVER`;
   - `FILTER (WHERE …)`.
   Everything else is rejected, explicitly including `set_config`, `current_setting`, `pg_*`, `dblink*`, `lo_*`, `query_to_xml`, `xpath`, `generate_series` beyond 1000 rows (allow it only with literal bounds within 400 days for date gaps), `random`, `version` and `inet_*`.
6. **Cost guards:** max 4 joins, max 3 CTEs, max nesting depth 4. No `CROSS JOIN` without a condition, except a `generate_series` date spine joined on a date column.
7. **Output:** the normalized SQL (`sqlglot` regenerated, qualified names), the list of views used, and the columns referenced.

Errors are short, plain sentences ("Column cost_price_rupees isn't available to your role", "Only views in the copilot schema can be used"). They're used for the repair attempt and logged. Show the user a friendly version (§9.4).

---

## 6. Executor — `backend/copilot/executor.py`

### 6.1 Connection
A separate small `ThreadedConnectionPool` (min 1, max 5) from `COPILOT_DATABASE_URL`. **Never** use the main app pool.

### 6.2 Per query

```sql
BEGIN READ ONLY;
SET LOCAL statement_timeout = '3s';
SET LOCAL lock_timeout = '500ms';
SET LOCAL work_mem = '16MB';
SET LOCAL app.tenant_id = %s;   -- via set_config(..., true)
SET LOCAL app.store_id  = %s;
SET LOCAL TIME ZONE %s;         -- store timezone, validated against pg_timezone_names
SELECT * FROM ( <validated sql> ) AS q LIMIT 201;
ROLLBACK;
```

- Values are set with `SELECT set_config('app.store_id', %s, true)` using bound parameters. The store id comes from the authenticated `store_ctx`, never from the request body.
- Fetch at most 201 rows. If you got 201, return 200 with `truncated = true`.
- Convert `Decimal` to float with 2 decimals, dates to ISO.
- Record the duration.
- On a timeout or error, return a structured error (`TIMEOUT`, `EXEC_ERROR` with the Postgres message trimmed to 200 chars). Never return a stack trace.

### 6.3 Startup self-test (when `COPILOT_DATABASE_URL` is set)
Run at app startup and on `/readyz` (spec 13 §5), and cache the result for 5 minutes:
- As `cartpilot_copilot`: `SELECT 1 FROM public.orders LIMIT 1` must fail with **permission denied**.
- `SELECT count(*) FROM copilot.counter_bills` **without** setting `app.store_id` must return 0.
- `SHOW default_transaction_read_only` must be `on`.
- The role must not be superuser or bypass RLS (`pg_roles` lookup through the main pool).

If any check fails: log an ERROR, set `copilot_status = "unsafe"`, and **turn off AI answers** (fast path only). The page shows "AI answers are switched off: setup check failed". `/readyz` reports it.

---

## 7. The answer pipeline — `backend/copilot/service.py`

### 7.1 Steps
1. **Normalize the question:** trim it, cap it at 500 chars, and lower-case a copy for matching.
2. **Cache:** a key of (store_id, role group, normalized question, conversation's last SQL hash) is cached for 60 s in-process.
3. **Fast path:** `intents.py` (the existing spec 11 rule set). If an intent matches with high confidence (exact keyword pattern + resolved item/person), answer from the existing endpoints' logic and mark `source="rules"`. This is free, instant and works without AI keys.
4. **LLM SQL:**
   - Build the prompt (§4) with the role-filtered metadata, plus **memory** (§7.2).
   - Call `generate_structured` with a 15 s timeout and low temperature (≤ 0.1).
   - If `clarify` is set, return a clarification answer with 2–3 quick-reply chips when possible (e.g. "Which dal? Toor dal · Moong dal · Chana dal", taken from a lookup on `copilot.items`).
5. **Validate** (§5). On failure, do **one repair call** with the error message and the original SQL. If that fails too, return "I couldn't build a safe query for that" + suggestions.
6. **Execute** (§6). On `EXEC_ERROR` (not a timeout), do one repair call with the trimmed DB error.
7. **Build the answer** (§7.3).
8. **Log** (§10), save the turn to memory, and return.

### 7.2 Memory (follow-ups)
`copilot_conversations` and `copilot_messages` (§10). For the prompt, include the **last 4 turns** of this conversation as `user: question` / `assistant: SQL + row_count + column names` (**never the row data**). That makes "and yesterday?" or "only for Raju" work. A new conversation starts on "New chat" or after 30 minutes idle.

### 7.3 Answer building — `backend/copilot/answer.py`
Shapes (decided from the result):
- **Single value** (1 row × 1–2 columns): a big number with a deterministic sentence from a template keyed on the column name and unit. For example "Total sales today: ₹12,430". In Hinglish: "Aaj ki total sale: ₹12,430".
- **Single row, several columns:** labelled values.
- **Several rows:** a table, plus a chart if `chart.type ≠ none` and the x/y columns exist with ≤ 60 points (line for dates/hours, bar otherwise).
- **Zero rows:** "Nothing found for that" + the `plan` sentence so the user sees what was checked.

**Summary sentence for multi-row results:** an optional LLM call (`generate_text`, 8 s timeout) given the question, the column names and **at most 30 rows** (no other data). It's instructed: "Write 1–2 short sentences using ONLY numbers that appear in the rows. No advice. Same language as the question."

### 7.4 Number check (anti-hallucination)
Extract every number from the summary (handling ₹, commas, decimals, "k"/"lakh" words). Each one must match, within rounding, a value in the rows or a simple derived count (row count). If any number fails, **drop the LLM summary** and use the deterministic "Here's what I found (N rows)". Log `summary_rejected=true`.

### 7.5 "How I got this"
Every answer returns:
- `plan` (one sentence);
- `views_used` (shown with friendly names, e.g. "Counter bills", "Daily sales");
- `row_count`, `truncated`, `duration_ms`, `source` (`rules` | `ai`);
- `sql`: **only for owner/manager**. For staff it's omitted from the response.

---

## 8. API — `backend/copilot/routes.py`

Prefix `/api/stores/{store_id}/ask`, roles owner/manager/staff (filtered as above).

| Method | Path | Body / query | Returns |
|---|---|---|---|
| POST | `` | `{question, conversation_id?}` | `{conversation_id, message_id, answer:{text, big_value?, language}, table?:{columns:[{name,label,kind:'money'|'qty'|'text'|'date'|'number', unit?}], rows}, chart?:{type,x,y}, clarify?:{question, options[]}, how:{plan, views_used, row_count, truncated, duration_ms, source, sql?}, suggestions:[…]}` |
| GET | `/conversations` | | list (last 20) |
| GET | `/conversations/{id}` | | messages |
| DELETE | `/conversations/{id}` | | soft delete (own only) |
| POST | `/messages/{id}/feedback` | `{helpful: bool, note?}` | ok |
| GET | `/schema` | | role-filtered metadata: view friendly name, description, columns (name + description), sample questions |
| GET | `/status` | | `{ai_enabled, reason?, owner_consent: bool}` |
| POST | `/consent` | `{enabled: bool}` (owner only) | stores `settings.ask_ai_enabled` |

`column.kind` is derived from metadata (`unit: INR` → money; quantity columns → qty, with `unit_label` taken from the row) so the UI formats correctly.

**Limits** (spec 13 §9 limiter): 30 questions per user per hour, 300 per store per day. A 429 shows "You've asked a lot today; try again later".

**Consent:** AI answers send the question, the schema and up to 30 result rows (no phones/addresses) to the configured AI provider. The owner must switch it on once (`settings.ask_ai_enabled`). Until then, only rules answers are used, and the page shows a one-time card explaining what's shared, with an **Enable** button (owner only).

---

## 9. The page — `/store-admin/ask` ("Ask CartPilot")

### 9.1 Navigation
- Sidebar: add **Ask** under Today (desktop). On mobile, put it in "More" and keep the floating Ask button (spec 11 §1). That button now navigates to `/store-admin/ask` (it passes `?q=` when opened with text).
- Roles: everyone (content is role-filtered).

### 9.2 Layout

**Desktop:** a left column with the conversation list ("New chat" + the last 20, titled by their first question). The main area is the chat. On the right, a collapsible "What can I ask?" panel (from `/schema`: friendly view names and sample questions).

**Mobile:** the chat only. Conversations sit behind a header button; "What can I ask?" is a bottom sheet.

**Empty state:** a greeting ("Ask about your shop's sales, items, stock, staff or suppliers") plus suggestion chips grouped by **Sales · Items · Stock · Staff · Suppliers · Money** (role-filtered). For example:
- "Aaj kitna becha?"
- "Top 10 items this week"
- "Sales by hour today"
- "Which items haven't sold in 30 days?"
- "Bills by each staff member today"
- "How much do I owe suppliers?"
- "Profit this month"
- "Expenses this month by category"

**Input:** a text box with send. Enter sends, Shift+Enter adds a new line. Show a mic button only if the browser supports the Web Speech API (`lang = en-IN`), feature-detected, and hide it otherwise.

### 9.3 Answer card (one per answer)
1. **Answer line:** a big value when it's a single value (`text-3xl font-extrabold`), otherwise 1–2 sentences.
2. **Chart** (bar/line via the existing `components/ui/chart.tsx`), when provided.
3. **Table:** sticky header, right-aligned numbers, ₹ via `formatINR`, qty with its `unit_label` ("42.5 kg"), dates as "Mon 21 Oct". Columns are sortable on click. "Show all N rows" after 10. **Download CSV** (client-side).
4. **"How I got this"** expander: plan sentence · data used (friendly names) · rows · time · source badge ("Quick answer" for rules, "AI" for LLM). Owner/manager also see **SQL** in a monospace block with a Copy button.
5. **Feedback:** 👍 / 👎 (👎 opens an optional "What was wrong?" text).
6. **Follow-up chips:** 2–3 deterministic suggestions based on the views used:
   - after `daily_sales`: "Compare with last week", "By payment mode";
   - after item lists: "Show for this month", "Only loose items";
   - after a cashier query: "Discounts by person".

### 9.4 Other states
- **Thinking:** skeleton lines + "Checking your shop's data…" (no fake progress steps).
- **Clarify:** the question + option chips. Tapping one sends a follow-up.
- **Couldn't answer safely:** "I couldn't answer that from your shop's data. Try asking about sales, items, stock, staff or suppliers." + 3 suggestion chips. Never show validator internals to staff; owner/manager can expand "Why?" to see the short reason.
- **AI off** (no key / not consented / self-test failed): a banner explaining it, with an Enable button for the owner where relevant. Quick answers still work.
- **429:** a friendly limit message.

### 9.5 Files
- `pages/store-admin/AskPage.tsx` (layout + state)
- `components/store-admin/ask/` — `ConversationList.tsx`, `AnswerCard.tsx`, `ResultTable.tsx`, `ResultChart.tsx`, `HowComputed.tsx`, `SuggestionChips.tsx`, `ConsentCard.tsx`
- API methods in `lib/api/platform.ts`

---

## 10. Logging, memory tables — in `012_copilot.sql`

All tables are store-scoped with RLS + FORCE, granted to `cartpilot_app` (main app role; **not** to the copilot role).

- **`copilot_conversations`** — `id, tenant_id, store_id, user_id, title, created_at, last_at, deleted_at`.
- **`copilot_messages`** — `id, conversation_id, tenant_id, store_id, user_id, question, language, source ('rules','ai'), sql_generated TEXT NULL, sql_executed TEXT NULL, views_used TEXT[], row_count INT, truncated BOOL, duration_ms INT, llm_ms INT, status ('ok','clarify','rejected','exec_error','timeout','llm_error'), error TEXT NULL, repaired BOOL, summary_rejected BOOL, provider TEXT, model TEXT, helpful BOOL NULL, feedback_note TEXT NULL, created_at`. **Result rows are not stored.**
- Retention: delete messages older than 90 days in the worker's daily job.
- **Owner view (later; not in this round's UI):** the logs are queryable for improving prompts. The eval script reads 👎 rows to suggest new golden cases.

---

## 11. Quality: tests and evals (write them; the owner runs them)

1. **`tests/copilot/test_validator.py`** (pure unit tests, no DB). Must cover:
   - **accepts:** simple aggregates, CTEs, window functions, date filters, ILIKE, UNION of selects;
   - **rejects:**
     - multiple statements;
     - `;` inside the query;
     - comments;
     - `INSERT`, `UPDATE`, `DELETE`, `DROP`, `COPY`;
     - `pg_catalog.pg_user`, `information_schema.tables`, `public.orders`, an unknown view;
     - a hidden money column for staff;
     - `set_config(...)`, `current_setting(...)`, `pg_sleep(...)`, `dblink(...)`;
     - `WITH RECURSIVE`, `SELECT INTO`, `FOR UPDATE`;
     - more than 4 joins;
     - `SELECT *` straight from a view;
     - dollar quoting.
2. **`tests/copilot/test_isolation.py`** (needs a DB). Seed 2 stores, then:
   - executing `SELECT count(*) FROM copilot.counter_bills` with store A set returns only A's count;
   - with no store set it returns 0;
   - an attempt that slips past validation (call the executor directly with `SELECT set_config('app.store_id','B',true)`) still can't read B, because the executor's SET LOCAL happens first, the view uses `security_barrier`, and RLS holds. Document the result;
   - the copilot role can't read `public.orders`.
3. **`tests/copilot/test_metadata_matches_views.py`:** the metadata columns equal the `information_schema.columns` for each copilot view.
4. **`backend/copilot/evals/golden.yaml`:** ~40 questions over a seeded demo store, each with `question`, `expected` (a reference SQL whose result is the truth) and `compare` (`value`, `set`, or `top_n`). Include English and Hinglish, loose goods (kg), staff, suppliers, profit with coverage, and follow-ups (a two-turn case).
5. **`scripts/copilot_eval.py`:** runs the golden set through the full pipeline against a seeded DB, compares the results (not the SQL text), and prints accuracy, average latency and the failures. **Target before enabling for real stores: ≥ 90% correct, 0 isolation/validator escapes.**

---

## 12. Build order

1. `012_copilot.sql` (owner role, schema, views, log tables, indexes) + `ops/scripts/create_copilot_role.py` + env/docker updates.
2. `metadata.py` + the metadata-matches-views test.
3. `validator.py` + validator unit tests.
4. `executor.py` + startup self-test + isolation test.
5. `prompt.py` (rules, KPI definitions, few-shots from golden.yaml).
6. `intents.py` (move the current `storeapp/ask.py` rules here; the old route proxies to the new service or is removed once the page uses `/ask`).
7. `service.py` (pipeline, memory, cache, repair, number check) + `answer.py`.
8. `routes.py` + limits + consent/status.
9. Frontend: `AskPage` and components, nav entry, floating button → page, consent card, states.
10. `golden.yaml` + `copilot_eval.py`.
11. Final pass: `tsc --noEmit`, Python parse, a hand-over note `docs/specs/progress/ASK_COPILOT_REPORT.md` listing setup steps (`COPILOT_DB_PASSWORD`, run the role script, `COPILOT_DATABASE_URL`, AI key, owner consent) and how to run the tests/eval.

---

## 13. Acceptance checklist

**Safety**
- [ ] The copilot DB role can read only `copilot.*` views. `public.*` gives permission denied (checked by the startup self-test).
- [ ] Every query runs READ ONLY with a 3 s timeout, store/tenant/timezone set via SET LOCAL from the authenticated context, wrapped in `LIMIT 201`.
- [ ] With no store set, views return 0 rows. Two-store test: no cross-store rows ever.
- [ ] The validator rejects everything in §11.1's reject list, including `set_config`/`current_setting` and system catalogs.
- [ ] Staff (without `staff_can_see_money`) never see money columns: not in the prompt, rejected by the validator, no SQL shown.
- [ ] No phone, address, payment id or pickup code is reachable through any view.
- [ ] If the self-test fails, AI answers switch off automatically and `/readyz` reports it.

**Correctness**
- [ ] "Sales today" from Ask equals the Today page tile for the same moment.
- [ ] Loose quantities are answered in kg/L and are never added to pcs.
- [ ] "This week" = Monday to today in the store's timezone (same as the Money page).
- [ ] Profit answers always include the cost-known percentage.
- [ ] Any number in an AI summary appears in the result rows; otherwise the summary is replaced.
- [ ] The golden eval is ≥ 90% correct.

**Experience**
- [ ] Rule-based quick answers work with no AI key set.
- [ ] Follow-ups ("and yesterday?", "only for Raju") work within a conversation.
- [ ] Answer cards show the value/table/chart, "How I got this", feedback, and a CSV download. SQL is visible to owner/manager only.
- [ ] Clarifying questions offer tappable options when the item/person is ambiguous.
- [ ] Works at 360 px. Hinglish questions get Hinglish answer lines.
- [ ] The owner must enable AI answers once. The consent card explains what is shared.

**Process**
- [ ] No commits/pushes. No test suites run without the owner's OK. `tsc --noEmit` passes.
