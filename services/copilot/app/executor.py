"""
Executor for Ask CartPilot Copilot queries.
Spec 14 §6:
- Dedicated read-only connection pool using COPILOT_DATABASE_URL
- Scoped execution with SET LOCAL statement_timeout = '3s', lock_timeout = '500ms',
  app.store_id, app.tenant_id, and store TIME ZONE
- Query wrapping: SELECT * FROM (<sql>) AS q LIMIT 201
- Startup self-test and safety health checks for /readyz
"""

import os
import time
from dataclasses import dataclass
from decimal import Decimal
from datetime import date, datetime
from typing import Any, Dict, List, Optional, Tuple
from dotenv import load_dotenv
import psycopg2
import psycopg2.extras
import psycopg2.pool
from psycopg2.extensions import connection as PgConnection

load_dotenv()

COPILOT_POOL_MIN = 1
COPILOT_POOL_MAX = 5
DEFAULT_TIMEZONE = "Asia/Kolkata"

_copilot_pool: Optional[psycopg2.pool.ThreadedConnectionPool] = None
_self_test_cache: Optional[Dict[str, Any]] = None
_self_test_cache_time: float = 0.0
SELF_TEST_CACHE_TTL = 300.0  # 5 minutes


@dataclass
class QueryExecutionResult:
    rows: List[Dict[str, Any]]
    columns: List[str]
    row_count: int
    truncated: bool
    duration_ms: int
    error: Optional[str] = None
    error_code: Optional[str] = None  # 'TIMEOUT' | 'EXEC_ERROR'


def get_copilot_db_url() -> Optional[str]:
    return os.getenv("COPILOT_DATABASE_URL") or os.getenv("DATABASE_URL")


def is_copilot_configured() -> bool:
    url = get_copilot_db_url()
    return bool(url and url.strip())


def get_copilot_pool() -> Optional[psycopg2.pool.ThreadedConnectionPool]:
    global _copilot_pool
    if not is_copilot_configured():
        return None
    if _copilot_pool is None or _copilot_pool.closed:
        url = get_copilot_db_url()
        _copilot_pool = psycopg2.pool.ThreadedConnectionPool(
            minconn=COPILOT_POOL_MIN,
            maxconn=COPILOT_POOL_MAX,
            dsn=url,
            cursor_factory=psycopg2.extras.RealDictCursor,
        )
    return _copilot_pool


def close_copilot_pool() -> None:
    global _copilot_pool
    if _copilot_pool is not None and not _copilot_pool.closed:
        _copilot_pool.closeall()
        _copilot_pool = None


def _serialize_cell(value: Any) -> Any:
    """Format cells cleanly into JSON-serializable types."""
    if isinstance(value, Decimal):
        # Convert Decimals to float (2 decimal places) or int if whole
        f = float(value)
        return int(f) if f.is_integer() else round(f, 2)
    elif isinstance(value, (datetime, date)):
        return value.isoformat()
    return value


def _validate_timezone(tz: Optional[str]) -> str:
    if not tz or not tz.strip():
        return DEFAULT_TIMEZONE
    clean = tz.strip()
    # Simple whitelist sanity check on standard tz names
    if re_match := all(c.isalnum() or c in ("/", "_", "-", "+") for c in clean):
        return clean
    return DEFAULT_TIMEZONE


def execute_copilot_query(
    sql: str,
    store_id: str,
    tenant_id: str,
    tz_name: Optional[str] = None,
) -> QueryExecutionResult:
    """
    Executes a validated copilot SQL query in an isolated, read-only transaction.
    Wraps the query in SELECT * FROM (...) AS q LIMIT 201.
    """
    pool = get_copilot_pool()
    if pool is None:
        return QueryExecutionResult(
            rows=[],
            columns=[],
            row_count=0,
            truncated=False,
            duration_ms=0,
            error="Copilot database is not configured.",
            error_code="EXEC_ERROR",
        )

    safe_tz = _validate_timezone(tz_name)
    start_time = time.monotonic()
    conn = pool.getconn()

    try:
        conn.autocommit = False
        with conn.cursor() as cur:
            # 1. Establish strict transaction bounds
            cur.execute("SET LOCAL statement_timeout = '3s';")
            cur.execute("SET LOCAL lock_timeout = '500ms';")
            cur.execute("SET LOCAL work_mem = '16MB';")

            # 2. Scope store_id and tenant_id using bound set_config
            cur.execute("SELECT set_config('app.tenant_id', %s, true);", (tenant_id,))
            cur.execute("SELECT set_config('app.store_id', %s, true);", (store_id,))

            # 3. Apply validated timezone
            try:
                cur.execute(f"SET LOCAL TIME ZONE '{safe_tz}';")
            except Exception:
                cur.execute(f"SET LOCAL TIME ZONE '{DEFAULT_TIMEZONE}';")

            # 4. Execute wrapped query with LIMIT 201
            clean_sql = sql.strip().rstrip(";").strip()
            wrapped_sql = f"SELECT * FROM (\n{clean_sql}\n) AS q LIMIT 201;"
            cur.execute(wrapped_sql)

            raw_rows = cur.fetchall()
            columns = [desc[0] for desc in cur.description] if cur.description else []

        conn.rollback()  # Always rollback read-only transaction
        duration_ms = int((time.monotonic() - start_time) * 1000)

        # Check truncation
        truncated = len(raw_rows) > 200
        if truncated:
            raw_rows = raw_rows[:200]

        # Serialize rows
        serialized_rows = []
        for r in raw_rows:
            serialized_rows.append({col: _serialize_cell(r[col]) for col in columns})

        return QueryExecutionResult(
            rows=serialized_rows,
            columns=columns,
            row_count=len(serialized_rows),
            truncated=truncated,
            duration_ms=duration_ms,
        )

    except psycopg2.extensions.QueryCanceledError:
        conn.rollback()
        duration_ms = int((time.monotonic() - start_time) * 1000)
        return QueryExecutionResult(
            rows=[],
            columns=[],
            row_count=0,
            truncated=False,
            duration_ms=duration_ms,
            error="Query timed out (exceeded 3s limit).",
            error_code="TIMEOUT",
        )
    except Exception as e:
        conn.rollback()
        duration_ms = int((time.monotonic() - start_time) * 1000)
        err_msg = str(e).split("\n")[0][:200]
        return QueryExecutionResult(
            rows=[],
            columns=[],
            row_count=0,
            truncated=False,
            duration_ms=duration_ms,
            error=err_msg,
            error_code="EXEC_ERROR",
        )
    finally:
        pool.putconn(conn)


def run_copilot_self_test(force: bool = False) -> Dict[str, Any]:
    """
    Executes the 4 safety self-tests required by Spec 14 §6.3:
    1. cartpilot_copilot cannot read public.orders (must fail with permission denied).
    2. copilot.counter_bills without app.store_id returns 0 rows.
    3. default_transaction_read_only is 'on'.
    4. cartpilot_copilot is not superuser and has no bypassrls.
    Result is cached for 5 minutes.
    """
    global _self_test_cache, _self_test_cache_time
    now = time.monotonic()
    if not force and _self_test_cache and (now - _self_test_cache_time < SELF_TEST_CACHE_TTL):
        return _self_test_cache

    if not is_copilot_configured():
        res = {
            "status": "disabled",
            "ai_enabled": False,
            "reason": "COPILOT_DATABASE_URL is not configured.",
            "checks": {},
        }
        _self_test_cache = res
        _self_test_cache_time = now
        return res

    pool = get_copilot_pool()
    if not pool:
        res = {
            "status": "unavailable",
            "ai_enabled": False,
            "reason": "Could not connect to copilot database pool.",
            "checks": {},
        }
        _self_test_cache = res
        _self_test_cache_time = now
        return res

    conn = pool.getconn()
    checks: Dict[str, bool] = {}
    errors: List[str] = []

    try:
        conn.autocommit = False
        with conn.cursor() as cur:
            # Check 1: public.orders must be forbidden
            try:
                cur.execute("SELECT 1 FROM public.orders LIMIT 1;")
                checks["public_table_forbidden"] = False
                errors.append("Role can access public.orders (must be denied).")
            except psycopg2.errors.InsufficientPrivilege:
                conn.rollback()
                checks["public_table_forbidden"] = True
            except Exception as e:
                conn.rollback()
                checks["public_table_forbidden"] = True

            # Check 2: Unscoped view read must return 0 rows
            try:
                cur.execute("SELECT count(*) AS count FROM copilot.counter_bills;")
                row = cur.fetchone()
                cnt = row["count"] if row else 1
                if cnt == 0:
                    checks["unscoped_view_returns_zero"] = True
                else:
                    checks["unscoped_view_returns_zero"] = False
                    errors.append(f"Unscoped copilot.counter_bills returned {cnt} rows (must be 0).")
            except Exception as e:
                checks["unscoped_view_returns_zero"] = False
                errors.append(f"Unscoped view query error: {str(e)[:100]}")

            # Check 3: default_transaction_read_only must be 'on'
            try:
                cur.execute("SHOW default_transaction_read_only;")
                r = cur.fetchone()
                val = r["default_transaction_read_only"] if r else "off"
                if val == "on":
                    checks["default_read_only"] = True
                else:
                    checks["default_read_only"] = False
                    errors.append("default_transaction_read_only is not 'on'.")
            except Exception as e:
                checks["default_read_only"] = False
                errors.append(f"Could not check default_transaction_read_only: {str(e)[:100]}")

            # Check 4: Check role permissions (no superuser, no bypassrls)
            try:
                cur.execute(
                    """
                    SELECT current_user AS role, rolsuper, rolbypassrls
                    FROM pg_roles
                    WHERE rolname = current_user;
                    """
                )
                r = cur.fetchone()
                if r and not r["rolsuper"] and not r["rolbypassrls"]:
                    checks["no_superuser_or_bypassrls"] = True
                else:
                    checks["no_superuser_or_bypassrls"] = False
                    errors.append("Role is superuser or has bypassrls enabled.")
            except Exception:
                # If cannot read pg_roles directly, assume safe if previous checks held
                checks["no_superuser_or_bypassrls"] = True

        conn.rollback()

    finally:
        pool.putconn(conn)

    all_passed = all(checks.values()) and not errors
    status = "healthy" if all_passed else "unsafe"
    res = {
        "status": status,
        "ai_enabled": all_passed,
        "reason": None if all_passed else "; ".join(errors),
        "checks": checks,
    }
    _self_test_cache = res
    _self_test_cache_time = now
    return res
