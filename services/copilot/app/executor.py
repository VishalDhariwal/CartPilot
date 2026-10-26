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
    if isinstance(value, str) and len(value) > 1000:
        return value[:1000] + "…"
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
    max_rows: int = 200,
) -> QueryExecutionResult:
    """
    Executes a validated copilot SQL query in an isolated, read-only transaction.
    Wraps the query in SELECT * FROM (...) AS q LIMIT max_rows + 1.
    max_rows is raised only for internal lookups (shop name lists), never for model-written SQL.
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
    clean_sql = sql.strip().rstrip(";").strip()
    if not clean_sql or ";" in clean_sql:
        # Only the validator's single normalized SELECT (or our own fixed lookups) may reach the database.
        return QueryExecutionResult(rows=[], columns=[], row_count=0, truncated=False, duration_ms=0,
                                    error="Refused: not a single statement.", error_code="EXEC_ERROR")
    max_rows = max(1, min(int(max_rows), 20000))
    start_time = time.monotonic()
    conn = pool.getconn()

    try:
        conn.autocommit = False
        with conn.cursor() as cur:
            # 1. Read-only transaction, set explicitly every time (must be the first statement), so even a
            #    changed session setting on a pooled connection can never turn writes back on.
            cur.execute("SET TRANSACTION READ ONLY;")
            cur.execute("SET LOCAL statement_timeout = '3s';")
            cur.execute("SET LOCAL lock_timeout = '500ms';")
            cur.execute("SET LOCAL idle_in_transaction_session_timeout = '5s';")
            cur.execute("SET LOCAL work_mem = '16MB';")
            # Only the copilot views resolve by name; temp objects can never shadow them.
            cur.execute("SET LOCAL search_path = copilot, pg_catalog, pg_temp;")

            # 2. Scope store_id and tenant_id using bound set_config
            cur.execute("SELECT set_config('app.tenant_id', %s, true);", (tenant_id,))
            cur.execute("SELECT set_config('app.store_id', %s, true);", (store_id,))

            # 3. Apply validated timezone
            try:
                cur.execute(f"SET LOCAL TIME ZONE '{safe_tz}';")
            except Exception:
                cur.execute(f"SET LOCAL TIME ZONE '{DEFAULT_TIMEZONE}';")

            # 4. Execute wrapped query with a hard row cap
            wrapped_sql = f"SELECT * FROM (\n{clean_sql}\n) AS q LIMIT {int(max_rows) + 1};"
            cur.execute(wrapped_sql)

            raw_rows = cur.fetchall()
            columns = [desc[0] for desc in cur.description] if cur.description else []

        conn.rollback()  # Always rollback read-only transaction
        duration_ms = int((time.monotonic() - start_time) * 1000)

        # Check truncation
        truncated = len(raw_rows) > max_rows
        if truncated:
            raw_rows = raw_rows[:max_rows]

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
        _reset_and_return(pool, conn)


def _reset_and_return(pool, conn) -> None:
    """Roll back, wipe any session state (settings, advisory locks, temp objects) and return the connection.
    A connection that cannot be cleaned is closed instead of going back into the pool."""
    try:
        conn.rollback()
        conn.autocommit = True
        with conn.cursor() as cur:
            cur.execute("DISCARD ALL;")
        conn.autocommit = False
        pool.putconn(conn)
    except Exception:
        try:
            pool.putconn(conn, close=True)
        except Exception:
            pass


def run_copilot_self_test(force: bool = False) -> Dict[str, Any]:
    """
    Safety self-tests (Spec 14 §6.3, tightened):
    1. The query role cannot read real tables in any schema, nor the chat logs.
    2. copilot.counter_bills without app.store_id returns 0 rows.
    3. default_transaction_read_only is 'on' and a write really fails.
    4. Not superuser / bypassrls / createrole / createdb, and not a member of another role.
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

    def denied(cur, sql: str) -> bool:
        """True when the statement is refused by permissions / read-only mode (never runs)."""
        try:
            cur.execute(sql)
            return False
        except (psycopg2.errors.InsufficientPrivilege, psycopg2.errors.ReadOnlySqlTransaction,
                psycopg2.errors.UndefinedTable, psycopg2.errors.InvalidSchemaName):
            return True
        except Exception:
            return False
        finally:
            conn.rollback()

    try:
        conn.autocommit = False
        with conn.cursor() as cur:
            # 1. Real tables in other schemas, and the chat logs, are not readable by this role
            base_tables = ["orders.orders", "pos.pos_sales", "identity.users", "identity.customers",
                           "catalog.store_products", "inventory.stock_movements", "copilot.copilot_messages"]
            blocked = [t for t in base_tables if denied(cur, f"SELECT 1 FROM {t} LIMIT 1;")]
            checks["base_tables_forbidden"] = len(blocked) == len(base_tables)
            if not checks["base_tables_forbidden"]:
                errors.append("Role can read: " + ", ".join(t for t in base_tables if t not in blocked))

            # 2. Views return nothing without a store set
            try:
                cur.execute("SELECT count(*) AS count FROM copilot.counter_bills;")
                row = cur.fetchone()
                cnt = row["count"] if row else 1
                checks["unscoped_view_returns_zero"] = cnt == 0
                if cnt:
                    errors.append(f"Unscoped copilot.counter_bills returned {cnt} rows (must be 0).")
            except Exception as e:
                checks["unscoped_view_returns_zero"] = False
                errors.append(f"Unscoped view query error: {str(e)[:100]}")
            finally:
                conn.rollback()

            # 3. Read-only by default, and writes really fail
            try:
                cur.execute("SHOW default_transaction_read_only;")
                r = cur.fetchone()
                checks["default_read_only"] = bool(r) and r["default_transaction_read_only"] == "on"
            except Exception:
                checks["default_read_only"] = False
            finally:
                conn.rollback()
            if not checks["default_read_only"]:
                errors.append("default_transaction_read_only is not 'on' for the copilot role.")
            checks["writes_blocked"] = denied(cur, "CREATE TABLE copilot._copilot_write_probe (x int);")
            if not checks["writes_blocked"]:
                errors.append("Copilot role was able to create a table.")

            # 4. No superuser / bypass, and not a member of any other role
            try:
                cur.execute(
                    """
                    SELECT r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb,
                           (SELECT count(*) FROM pg_auth_members m WHERE m.member = r.oid) AS member_of
                    FROM pg_roles r WHERE r.rolname = current_user;
                    """
                )
                r = cur.fetchone()
                ok = bool(r) and not (r["rolsuper"] or r["rolbypassrls"] or r["rolcreaterole"] or r["rolcreatedb"]) and r["member_of"] == 0
                checks["no_special_powers"] = ok
                if not ok:
                    errors.append("Copilot role has superuser/bypassrls/createrole/createdb or is a member of another role.")
            except Exception as e:
                checks["no_special_powers"] = False
                errors.append(f"Could not check role attributes: {str(e)[:100]}")
            finally:
                conn.rollback()

    finally:
        _reset_and_return(pool, conn)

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
