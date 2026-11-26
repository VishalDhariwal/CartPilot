"""
Unit tests for Ask CartPilot SQL Validator.
Spec 14 §11.1 (pure unit tests, no DB required).
"""

import pytest
from services.copilot.app.validator import validate_query, CopilotValidationError


def test_validator_accepts_simple_aggregate():
    sql = "SELECT coalesce(sum(total_sales_rupees), 0) AS total_sales FROM copilot.daily_sales WHERE sale_date = current_date"
    res = validate_query(sql, role="owner")
    assert "copilot.daily_sales" in res.views_used
    assert "total_sales_rupees" in res.columns_referenced


def test_validator_qualifies_unqualified_view_names():
    sql = "SELECT bill_code, cashier_name FROM counter_bills WHERE sale_date = current_date"
    res = validate_query(sql, role="owner")
    assert "copilot.counter_bills" in res.views_used
    assert "copilot.counter_bills" in res.sql.lower()


def test_validator_accepts_cte_and_star_from_cte():
    sql = """
    WITH top_items AS (
        SELECT item_name, sum(qty) as total_qty
        FROM copilot.counter_bill_lines
        WHERE sale_date >= current_date - 7
        GROUP BY item_name
    )
    SELECT * FROM top_items ORDER BY total_qty DESC LIMIT 10
    """
    res = validate_query(sql, role="owner")
    assert "copilot.counter_bill_lines" in res.views_used


def test_validator_accepts_window_functions():
    sql = """
    SELECT item_name, qty,
           rank() OVER (ORDER BY qty DESC) AS rank
    FROM copilot.counter_bill_lines
    WHERE sale_date = current_date
    """
    res = validate_query(sql, role="owner")
    assert "copilot.counter_bill_lines" in res.views_used


def test_validator_accepts_union_of_selects():
    sql = """
    SELECT item_name, unit_label FROM copilot.items WHERE in_stock_qty > 0
    UNION
    SELECT item_name, unit_label FROM copilot.counter_bill_lines WHERE sale_date = current_date
    """
    res = validate_query(sql, role="owner")
    assert "copilot.items" in res.views_used
    assert "copilot.counter_bill_lines" in res.views_used


def test_validator_accepts_ilike():
    sql = "SELECT item_name, in_stock_qty, unit_label FROM copilot.items WHERE item_name ILIKE '%atta%'"
    res = validate_query(sql, role="owner")
    assert "copilot.items" in res.views_used


def test_validator_rejects_semicolon_inside():
    sql = "SELECT item_name FROM copilot.items; DROP TABLE users"
    with pytest.raises(CopilotValidationError, match="Multiple SQL statements"):
        validate_query(sql, role="owner")


def test_validator_rejects_sql_comments():
    sql = "SELECT item_name FROM copilot.items -- fetch all items"
    with pytest.raises(CopilotValidationError, match="SQL comments"):
        validate_query(sql, role="owner")

    sql_block = "SELECT item_name /* comment */ FROM copilot.items"
    with pytest.raises(CopilotValidationError, match="SQL comments"):
        validate_query(sql_block, role="owner")


def test_validator_rejects_dollar_quoting():
    sql = "SELECT $$malicious$$ AS test FROM copilot.items"
    with pytest.raises(CopilotValidationError, match="Dollar-quoted strings"):
        validate_query(sql, role="owner")


def test_validator_rejects_dml_and_ddl():
    queries = [
        "INSERT INTO copilot.items (item_name) VALUES ('hack')",
        "UPDATE copilot.items SET item_name = 'hack'",
        "DELETE FROM copilot.items",
        "DROP TABLE copilot.items",
        "CREATE TABLE hack (id int)",
        "ALTER TABLE copilot.items ADD COLUMN hack text",
    ]
    for q in queries:
        with pytest.raises(CopilotValidationError):
            validate_query(q, role="owner")


def test_validator_rejects_system_catalogs_and_public_schema():
    queries = [
        "SELECT * FROM pg_catalog.pg_user",
        "SELECT * FROM information_schema.tables",
        "SELECT * FROM public.orders",
        "SELECT * FROM non_existent_view",
    ]
    for q in queries:
        with pytest.raises(CopilotValidationError):
            validate_query(q, role="owner")


def test_validator_rejects_hidden_money_for_staff():
    # Staff without staff_can_see_money cannot access cost_price_rupees
    sql = "SELECT item_name, cost_price_rupees FROM copilot.items"
    with pytest.raises(CopilotValidationError, match="not available to your role"):
        validate_query(sql, role="staff", staff_can_see_money=False)

    # But staff with permission or owner CAN access it
    res = validate_query(sql, role="staff", staff_can_see_money=True)
    assert "copilot.items" in res.views_used


def test_validator_rejects_forbidden_functions():
    forbidden = [
        "SELECT set_config('app.store_id', '1', true)",
        "SELECT current_setting('app.store_id')",
        "SELECT pg_sleep(5)",
        "SELECT dblink('conn', 'SELECT 1')",
        "SELECT query_to_xml('SELECT 1', true, true, '')",
        "SELECT random()",
        "SELECT version()",
    ]
    for q in forbidden:
        with pytest.raises(CopilotValidationError, match="forbidden|not permitted"):
            validate_query(q, role="owner")


def test_validator_rejects_recursive_cte_into_and_for_update():
    recursive_sql = """
    WITH RECURSIVE nums AS (
        SELECT 1 AS n
        UNION ALL
        SELECT n + 1 FROM nums WHERE n < 10
    )
    SELECT * FROM nums
    """
    with pytest.raises(CopilotValidationError, match="WITH RECURSIVE"):
        validate_query(recursive_sql, role="owner")

    for_update_sql = "SELECT item_name FROM copilot.items FOR UPDATE"
    with pytest.raises(CopilotValidationError, match="FOR UPDATE"):
        validate_query(for_update_sql, role="owner")


def test_validator_rejects_excessive_joins():
    sql = """
    SELECT b.bill_code
    FROM copilot.counter_bills b
    JOIN copilot.counter_bill_lines l1 ON l1.bill_code = b.bill_code
    JOIN copilot.counter_bill_lines l2 ON l2.bill_code = b.bill_code
    JOIN copilot.counter_bill_lines l3 ON l3.bill_code = b.bill_code
    JOIN copilot.counter_bill_lines l4 ON l4.bill_code = b.bill_code
    JOIN copilot.counter_bill_lines l5 ON l5.bill_code = b.bill_code
    """
    with pytest.raises(CopilotValidationError, match="maximum allowed joins"):
        validate_query(sql, role="owner")


def test_validator_rejects_star_directly_from_view():
    sql = "SELECT * FROM copilot.items"
    with pytest.raises(CopilotValidationError, match="SELECT \\* directly from views is not permitted"):
        validate_query(sql, role="owner")
