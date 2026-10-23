from contextlib import contextmanager
from typing import Optional, Generator
import psycopg2
import psycopg2.extras
import psycopg2.pool

from backend.core.config import get_settings

_pool: Optional[psycopg2.pool.ThreadedConnectionPool] = None


def get_pool(database_url: Optional[str] = None) -> psycopg2.pool.ThreadedConnectionPool:
    """
    Get or initialize the ThreadedConnectionPool for PostgreSQL.
    """
    global _pool
    if _pool is None or _pool.closed:
        settings = get_settings()
        dsn = database_url or settings.database_url
        _pool = psycopg2.pool.ThreadedConnectionPool(
            minconn=1,
            maxconn=settings.db_pool_max,
            dsn=dsn,
            cursor_factory=psycopg2.extras.RealDictCursor,
        )
    return _pool


def close_pool() -> None:
    """
    Close all connections in the connection pool.
    """
    global _pool
    if _pool is not None and not _pool.closed:
        _pool.closeall()
        _pool = None


@contextmanager
def transaction(
    tenant_id: Optional[str] = None,
    bypass_rls: bool = False,
    database_url: Optional[str] = None,
    store_id: Optional[str] = None,
) -> Generator[psycopg2.extensions.connection, None, None]:
    """
    Yields a psycopg2 connection with RealDictCursor rows.
    Executes within an atomic transaction: BEGIN ... COMMIT; ROLLBACK on exception.
    - If tenant_id is given: SET LOCAL app.tenant_id = %s  (RLS: only this tenant's rows).
    - If store_id is given:  SET LOCAL app.store_id = %s   (RLS: only this store's rows, on
      tables that have a store_id column; see migration 007).
    - If bypass_rls: SET LOCAL app.bypass_rls = 'on' (workers / platform admin / public read models only).
    """
    pool = get_pool(database_url)
    conn = pool.getconn()
    try:
        conn.autocommit = False
        with conn.cursor() as cur:
            if bypass_rls:
                cur.execute("SET LOCAL app.bypass_rls = 'on';")
            if tenant_id:
                cur.execute("SET LOCAL app.tenant_id = %s;", (tenant_id,))
            if store_id:
                if not tenant_id:
                    raise ValueError("store_id scoping requires tenant_id")
                cur.execute("SET LOCAL app.store_id = %s;", (store_id,))
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        # Return connection to pool
        pool.putconn(conn)


def rls_role_status() -> dict:
    """Reports whether the connected DB role is subject to Row-Level Security."""
    pool = get_pool(None)
    conn = pool.getconn()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT current_user AS role, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user;")
            r = cur.fetchone()
        conn.rollback()
        return {
            "role": r["role"],
            "superuser": bool(r["rolsuper"]),
            "bypassrls": bool(r["rolbypassrls"]),
            "effective": not (r["rolsuper"] or r["rolbypassrls"]),
        }
    finally:
        pool.putconn(conn)
