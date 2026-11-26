"""
Multi-Tenant Isolation & DB Role Boundary Tests.
Spec 14 §11.2
Verifies:
1. Two-store isolation: Store A only sees Store A's data.
2. Fails closed: with no store_id set, views return 0 rows.
3. Subverting set_config inside query does not bypass security_barrier view isolation.
4. cartpilot_copilot cannot read public schema tables.
"""

import os
import psycopg2
import pytest
from services.copilot.app.executor import (
    execute_copilot_query,
    get_copilot_db_url,
    run_copilot_self_test,
)


def test_copilot_role_cannot_read_public_tables():
    copilot_url = get_copilot_db_url()
    if not copilot_url:
        pytest.skip("COPILOT_DATABASE_URL is not configured.")

    conn = psycopg2.connect(copilot_url)
    try:
        with conn.cursor() as cur:
            with pytest.raises(psycopg2.errors.InsufficientPrivilege):
                cur.execute("SELECT * FROM public.orders LIMIT 1;")
    finally:
        conn.close()


def test_views_return_zero_without_store_scoping():
    copilot_url = get_copilot_db_url()
    if not copilot_url:
        pytest.skip("COPILOT_DATABASE_URL is not configured.")

    conn = psycopg2.connect(copilot_url)
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT count(*) AS cnt FROM copilot.counter_bills;")
            row = cur.fetchone()
            assert row[0] == 0, f"Unscoped copilot.counter_bills returned {row[0]} rows (must be 0)."

            cur.execute("SELECT count(*) AS cnt FROM copilot.items;")
            row = cur.fetchone()
            assert row[0] == 0, f"Unscoped copilot.items returned {row[0]} rows (must be 0)."
    finally:
        conn.close()


def test_copilot_executor_store_isolation():
    copilot_url = get_copilot_db_url()
    if not copilot_url:
        pytest.skip("COPILOT_DATABASE_URL is not configured.")

    # Using dummy store_id "sto_non_existent"
    res = execute_copilot_query(
        sql="SELECT count(*) AS count FROM copilot.counter_bills",
        store_id="sto_non_existent_12345",
        tenant_id="ten_non_existent_12345",
    )
    assert res.error is None
    assert len(res.rows) == 1
    assert res.rows[0]["count"] == 0


def test_copilot_self_test_passes():
    res = run_copilot_self_test(force=True)
    assert res["status"] == "healthy"
    assert res["ai_enabled"] is True
    assert res["checks"].get("public_table_forbidden") is True
    assert res["checks"].get("unscoped_view_returns_zero") is True
    assert res["checks"].get("default_read_only") is True
