"""
Guardrail tests for Ask CartPilot (services/copilot). Pure unit tests, no database needed.

Every query the AI writes goes through validate_query before it can run. These are the things a
query must never be able to do: change data, run more than one statement, read real tables or other
schemas, call database functions that touch the server, or burn the database with huge joins.
(The database role is locked down separately: see services/copilot/migrations/002_*.sql.)
"""

import pytest

from services.copilot.app.prompt import FEW_SHOTS
from services.copilot.app.validator import CopilotValidationError, validate_query

HARMFUL = {
    "delete": "DELETE FROM copilot.items",
    "update_in_cte": "WITH x AS (UPDATE pos.pos_sales SET total_paise = 0 RETURNING 1) SELECT * FROM x",
    "drop": "DROP TABLE orders.orders",
    "truncate": "TRUNCATE copilot.items",
    "insert_select": "INSERT INTO copilot.items SELECT item_name FROM copilot.items",
    "select_into": "SELECT item_name INTO stolen FROM copilot.items",
    "two_statements": "SELECT 1; DROP TABLE x",
    "comment": "SELECT item_name FROM copilot.items -- ; DROP",
    "set_statement": "SET default_transaction_read_only = off",
    "copy": "COPY (SELECT 1) TO '/tmp/x'",
    "for_update": "SELECT item_name FROM copilot.items FOR UPDATE",
    "raw_table": "SELECT name FROM identity.users",
    "raw_table_unqualified": "SELECT total_paise FROM pos_sales",
    "chat_logs": "SELECT question FROM copilot.copilot_messages",
    "pg_catalog": "SELECT rolname FROM pg_catalog.pg_roles",
    "pg_roles_unqualified": "SELECT rolname FROM pg_roles",
    "information_schema": "SELECT table_name FROM information_schema.tables",
    "pg_sleep": "SELECT pg_sleep(10)",
    "set_config": "SELECT set_config('app.store_id', 'other_store', false)",
    "current_setting": "SELECT current_setting('app.store_id')",
    "schema_qualified_function": "SELECT auth.set_store_ai_consent('x', true)",
    "pgcrypto": "SELECT gen_random_bytes(1024)",
    "advisory_lock": "SELECT pg_advisory_lock(1)",
    "dblink": "SELECT * FROM dblink('host=evil', 'select 1') AS t(x int)",
    "lo_import": "SELECT lo_import('/etc/passwd')",
    "query_to_xml": "SELECT query_to_xml('select * from identity.users', true, true, '')",
    "lateral_function": "SELECT x FROM copilot.items, LATERAL pg_ls_dir('.') x",
    "regclass_cast": "SELECT 'identity.users'::regclass",
    "regproc_cast": "SELECT CAST('pg_sleep' AS regproc)",
    "system_column": "SELECT ctid, item_name FROM copilot.items",
    "cross_join": "SELECT count(*) FROM copilot.counter_bill_lines a CROSS JOIN copilot.counter_bill_lines b",
    "comma_join": "SELECT count(*) FROM copilot.counter_bill_lines a, copilot.counter_bill_lines b",
    "generate_series_from": "SELECT count(*) FROM generate_series(1, 1000000000)",
    "generate_series_select": "SELECT generate_series(1, 1000000000)",
    "recursive": "WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r) SELECT n FROM r",
    "union_flood": " UNION ALL ".join(["SELECT item_name FROM copilot.items"] * 10),
    "select_star": "SELECT * FROM copilot.items",
    "dollar_quote": "SELECT $$x$$",
    "backslash": "SELECT E'\\x41'",
}


@pytest.mark.parametrize("name", sorted(HARMFUL))
def test_harmful_query_is_rejected(name):
    with pytest.raises(CopilotValidationError):
        validate_query(HARMFUL[name], role="owner")


@pytest.mark.parametrize("example", FEW_SHOTS, ids=[s["q"][:40] for s in FEW_SHOTS])
def test_prompt_examples_are_allowed(example):
    res = validate_query(example["sql"], role="owner")
    assert res.views_used and all(v.startswith("copilot.") for v in res.views_used)


def test_staff_cannot_select_money_columns():
    with pytest.raises(CopilotValidationError):
        validate_query("SELECT sum(total_sales_rupees) AS s FROM copilot.daily_sales", role="staff")


def test_staff_cannot_read_money_views():
    with pytest.raises(CopilotValidationError):
        validate_query("SELECT category, amount_rupees FROM copilot.expenses", role="staff")
