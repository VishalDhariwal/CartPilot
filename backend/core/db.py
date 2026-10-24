"""
backend/core/db.py

Role-Based Multi-Pool Database Architecture & Signed Context Engine (Spec 15 Part A)
- cartpilot_app: DML on tenant tables strictly via RLS
- cp_customer: Customer/shopper routes scoped by customer_id RLS
- cp_public: Public read models & marketplace views (public_api.*)
- cp_system: Background workers, reconcilers, system jobs (bypass_rls eliminated)
- HMAC-signed app.ctx generation verified by sec.ctx_*()
"""

from contextlib import contextmanager
import hashlib
import hmac
import logging
import os
import time
from typing import Any, Dict, Generator, Optional, Tuple
import psycopg2
import psycopg2.extras
import psycopg2.pool

from backend.core.config import get_settings

logger = logging.getLogger("cartpilot.db")

# Global pool cache keyed by (role, cluster)
_pools: Dict[Tuple[str, str], psycopg2.pool.ThreadedConnectionPool] = {}

# Tenant -> (cluster, cached_at) cache
_tenant_cluster_cache: Dict[str, Tuple[str, float]] = {}
TENANT_CLUSTER_CACHE_TTL = 60.0  # seconds


def sign_context(
    tenant_id: Optional[str] = None,
    store_id: Optional[str] = None,
    user_id: Optional[str] = None,
    role: Optional[str] = None,
    customer_id: Optional[str] = None,
    exp_seconds: int = 300,
    key_version: int = 1,
) -> str:
    """
    Builds a tamper-proof HMAC-SHA256 signed context string for app.ctx.
    Format:
      v1|tenant=<t>|store=<s>|user=<u>|role=<r>|exp=<e>|sig=<hex>
    or customer context:
      v1|cust=<c>|exp=<e>|sig=<hex>
    """
    settings = get_settings()
    exp_ts = int(time.time()) + exp_seconds

    if customer_id:
        payload = f"v{key_version}|cust={customer_id}|exp={exp_ts}"
    else:
        t = tenant_id or "-"
        s = store_id or "-"
        u = user_id or "-"
        r = role or "-"
        payload = f"v{key_version}|tenant={t}|store={s}|user={u}|role={r}|exp={exp_ts}"

    secret_key = settings.context_hmac_key.encode("utf-8")
    sig = hmac.new(secret_key, payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{payload}|sig={sig}"


def get_tenant_cluster(tenant_id: str) -> str:
    """
    Looks up the DB cluster for a tenant (Spec 15 §A8). Cached for 60s.
    """
    now = time.time()
    if tenant_id in _tenant_cluster_cache:
        cluster, cached_at = _tenant_cluster_cache[tenant_id]
        if now - cached_at < TENANT_CLUSTER_CACHE_TTL:
            return cluster

    # Look up from main database using system pool
    try:
        pool = get_pool_for_role("cp_system", "main")
        conn = pool.getconn()
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT db_cluster FROM tenants WHERE id = %s;", (tenant_id,))
                row = cur.fetchone()
                cluster = row["db_cluster"] if row and row.get("db_cluster") else "main"
        finally:
            pool.putconn(conn)
    except Exception as e:
        logger.warning(f"Failed to lookup db_cluster for tenant {tenant_id}: {e}; defaulting to 'main'")
        cluster = "main"

    _tenant_cluster_cache[tenant_id] = (cluster, now)
    return cluster


def get_pool_for_role(role: str, cluster: str = "main") -> psycopg2.pool.ThreadedConnectionPool:
    """
    Returns or initializes the ThreadedConnectionPool for a given role and cluster.
    """
    key = (role, cluster)
    pool = _pools.get(key)
    if pool is None or pool.closed:
        settings = get_settings()
        if cluster == "main":
            if role == "cartpilot_app":
                dsn = settings.database_url
            elif role == "cp_customer":
                dsn = settings.database_customer_url
            elif role == "cp_public":
                dsn = settings.database_public_url
            elif role == "cp_system":
                dsn = settings.database_system_url
            elif role == "cp_migrator":
                dsn = settings.database_admin_url or settings.database_url
            else:
                dsn = settings.database_url
        else:
            # Cluster-specific URL from env: e.g. DATABASE_URL_CLUSTER2
            env_var = f"DATABASE_URL_{cluster.upper()}"
            dsn = os.getenv(env_var, settings.database_url)

        pool = psycopg2.pool.ThreadedConnectionPool(
            minconn=1,
            maxconn=settings.db_pool_max,
            dsn=dsn,
            cursor_factory=psycopg2.extras.RealDictCursor,
        )
        _pools[key] = pool
    return pool


def get_pool(database_url: Optional[str] = None) -> psycopg2.pool.ThreadedConnectionPool:
    """Legacy get_pool for backwards compatibility."""
    if database_url:
        return get_pool_for_role("cartpilot_app", "main")
    return get_pool_for_role("cartpilot_app", "main")


def get_tenant_pool(tenant_id: Optional[str] = None) -> psycopg2.pool.ThreadedConnectionPool:
    """Returns the pool for cartpilot_app routed to the tenant's cluster."""
    cluster = get_tenant_cluster(tenant_id) if tenant_id else "main"
    return get_pool_for_role("cartpilot_app", cluster)


def close_pool() -> None:
    """Closes all connection pools across all roles and clusters."""
    global _pools
    for pool in _pools.values():
        if pool and not pool.closed:
            pool.closeall()
    _pools.clear()


@contextmanager
def transaction(
    tenant_ctx: Optional[Any] = None,
    tenant_id: Optional[str] = None,
    store_id: Optional[str] = None,
    user_id: Optional[str] = None,
    role: Optional[str] = None,
    bypass_rls: bool = False,
    database_url: Optional[str] = None,
) -> Generator[psycopg2.extensions.connection, None, None]:
    """
    Standard application transaction using role 'cartpilot_app' under RLS.
    Sets signed app.ctx, verifying fail-closed tenant and store scope.

    bypass_rls is PERMANENTLY REMOVED: calling with bypass_rls=True raises RuntimeError.
    Use system_transaction(), customer_transaction(), or public_transaction() instead.
    """
    if bypass_rls:
        raise RuntimeError(
            "bypass_rls is permanently removed (Spec 15 §A4). "
            "Use system_transaction(), customer_transaction(), or public_transaction()."
        )

    # Extract fields if tenant_ctx passed
    if tenant_ctx is not None:
        if hasattr(tenant_ctx, "tenant_id"):
            tenant_id = tenant_ctx.tenant_id
            if store_id is None and hasattr(tenant_ctx, "store_id"):
                store_id = tenant_ctx.store_id
            if user_id is None and hasattr(tenant_ctx, "user_id"):
                user_id = getattr(tenant_ctx, "user_id", None)
            if role is None and hasattr(tenant_ctx, "role"):
                role = getattr(tenant_ctx, "role", None)
        elif isinstance(tenant_ctx, dict):
            tenant_id = tenant_ctx.get("tenant_id", tenant_id)
            store_id = tenant_ctx.get("store_id", store_id)
            user_id = tenant_ctx.get("user_id", user_id)
            role = tenant_ctx.get("role", role)

    pool = get_tenant_pool(tenant_id)
    conn = pool.getconn()
    try:
        conn.autocommit = False
        with conn.cursor() as cur:
            # Build and set signed context
            if tenant_id:
                ctx_str = sign_context(
                    tenant_id=tenant_id,
                    store_id=store_id,
                    user_id=user_id,
                    role=role,
                )
                cur.execute("SELECT set_config('app.ctx', %s, true);", (ctx_str,))
                # Set legacy session variables for logging / copilot read models
                cur.execute("SET LOCAL app.tenant_id = %s;", (tenant_id,))
                if store_id:
                    cur.execute("SET LOCAL app.store_id = %s;", (store_id,))
            else:
                # Blank context: will evaluate to NULL in sec.ctx_*() -> 0 rows (fail-closed)
                cur.execute("SELECT set_config('app.ctx', '', true);")

        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        pool.putconn(conn)


@contextmanager
def customer_transaction(
    customer_id: str,
) -> Generator[psycopg2.extensions.connection, None, None]:
    """
    Shopper/Customer transaction using role 'cp_customer' under RLS.
    Sets signed customer context verified against customer_id.
    """
    pool = get_pool_for_role("cp_customer", "main")
    conn = pool.getconn()
    try:
        conn.autocommit = False
        with conn.cursor() as cur:
            ctx_str = sign_context(customer_id=customer_id)
            cur.execute("SELECT set_config('app.ctx', %s, true);", (ctx_str,))

        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        pool.putconn(conn)


@contextmanager
def public_transaction() -> Generator[psycopg2.extensions.connection, None, None]:
    """
    Public/Marketplace transaction using role 'cp_public'.
    Access is strictly limited to public_api.* views.
    """
    pool = get_pool_for_role("cp_public", "main")
    conn = pool.getconn()
    try:
        conn.autocommit = False
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        pool.putconn(conn)


@contextmanager
def system_transaction(
    tenant_id: Optional[str] = None,
    store_id: Optional[str] = None,
) -> Generator[psycopg2.extensions.connection, None, None]:
    """
    System transaction using role 'cp_system' for background workers, webhooks,
    and outbox processors. Has full DML via dedicated system policies.
    If tenant_id is supplied, also sets signed context so defaults and triggers fire.
    """
    pool = get_pool_for_role("cp_system", "main")
    conn = pool.getconn()
    try:
        conn.autocommit = False
        with conn.cursor() as cur:
            if tenant_id:
                ctx_str = sign_context(
                    tenant_id=tenant_id,
                    store_id=store_id,
                    role="system",
                )
                cur.execute("SELECT set_config('app.ctx', %s, true);", (ctx_str,))
                cur.execute("SET LOCAL app.tenant_id = %s;", (tenant_id,))
                if store_id:
                    cur.execute("SET LOCAL app.store_id = %s;", (store_id,))

        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        pool.putconn(conn)


def rls_role_status() -> dict:
    """Reports whether the connected DB role is subject to Row-Level Security."""
    pool = get_pool_for_role("cartpilot_app", "main")
    conn = pool.getconn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT current_user AS role, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user;"
            )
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
