import sys

# Legacy compatibility re-exports
from cartpilot_common.legacy_db import (
    get_db,
    init_db,
    is_postgres,
    PostgresRow,
    PostgresCursorWrapper,
    PostgresConnectionWrapper,
    get_database_url,
)
import cartpilot_common.legacy_db as legacy_db

def __getattr__(name):
    if name in ('DB_PATH', 'BASE_DIR'):
        return getattr(legacy_db, name)
    raise AttributeError(f"module '{__name__}' has no attribute '{name}'")

# Sync legacy_db attributes dynamically
class _DBModuleProxy(sys.modules[__name__].__class__):
    @property
    def DB_PATH(self):
        return legacy_db.DB_PATH
    @DB_PATH.setter
    def DB_PATH(self, val):
        legacy_db.DB_PATH = val
    @property
    def BASE_DIR(self):
        return legacy_db.BASE_DIR
    @BASE_DIR.setter
    def BASE_DIR(self, val):
        legacy_db.BASE_DIR = val

sys.modules[__name__].__class__ = _DBModuleProxy


"""
Database Connection & Transaction Engine (Spec 16 §3.1, §3.3 & §6).
Multi-pool architecture per service login with signed context generation and fail-closed RLS.
"""

from contextlib import contextmanager
import hashlib
import hmac
import logging
import os
import time
from typing import Any, Dict, Generator, Optional, Tuple, Union
import psycopg2
import psycopg2.extras
import psycopg2.pool

logger = logging.getLogger("cartpilot.common.db")

# Global pool cache keyed by (role, cluster)
_pools: Dict[Tuple[str, str], psycopg2.pool.ThreadedConnectionPool] = {}

# Tenant -> (cluster, cached_at) cache
_tenant_cluster_cache: Dict[str, Tuple[str, float]] = {}
TENANT_CLUSTER_CACHE_TTL = 60.0  # seconds

DEFAULT_HMAC_KEY = "c47p1l0t_s3cur3_hm4c_k3y_s1gn1ng_t0k3n_2026_01"


def get_hmac_key() -> str:
    """Fetches HMAC secret key from environment or fallback."""
    return os.getenv("CONTEXT_HMAC_KEY", DEFAULT_HMAC_KEY)


def sign_context(
    tenant_id: Optional[str] = None,
    store_id: Optional[str] = None,
    user_id: Optional[str] = None,
    role: Optional[str] = None,
    customer_id: Optional[str] = None,
    kind: str = "staff",
    aud: str = "core",
    exp_seconds: int = 300,
    key_version: int = 1,
) -> str:
    """
    Builds a tamper-proof HMAC-SHA256 signed context string for app.ctx (Spec 16 §3.1).
    Format:
      v1|tenant=<t>|store=<s>|user=<u>|role=<r>|kind=<k>|aud=<a>|exp=<e>|sig=<hex>
    or customer context:
      v1|tenant=<t>|cust=<c>|kind=customer|aud=<a>|exp=<e>|sig=<hex>
    """
    exp_ts = int(time.time()) + exp_seconds

    if customer_id or kind == "customer":
        cid = customer_id or "-"
        t = tenant_id or "-"
        payload = f"v{key_version}|tenant={t}|cust={cid}|kind=customer|aud={aud}|exp={exp_ts}"
    else:
        t = tenant_id or "-"
        s = store_id or "-"
        u = user_id or "-"
        r = role or "-"
        payload = f"v{key_version}|tenant={t}|store={s}|user={u}|role={r}|kind={kind}|aud={aud}|exp={exp_ts}"

    secret_key = get_hmac_key().encode("utf-8")
    sig = hmac.new(secret_key, payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{payload}|sig={sig}"


def get_tenant_cluster(tenant_id: str) -> str:
    """Looks up the DB cluster for a tenant (Spec 15 §A8). Cached for 60s."""
    now = time.time()
    if tenant_id in _tenant_cluster_cache:
        cluster, cached_at = _tenant_cluster_cache[tenant_id]
        if now - cached_at < TENANT_CLUSTER_CACHE_TTL:
            return cluster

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


def get_db_url_for_role(role: str) -> str:
    """Resolves database connection URL for a role from environment."""
    base_url = os.getenv("DATABASE_URL", "postgresql://svc_monolith:svc_monolith_secret_pass@localhost:5432/cartpilot")
    
    # Specific per-role overrides
    role_env_map = {
        "svc_identity": "DATABASE_IDENTITY_URL",
        "svc_core": "DATABASE_CORE_URL",
        "svc_storeops": "DATABASE_STOREOPS_URL",
        "svc_inventory": "DATABASE_INVENTORY_URL",
        "svc_catalog": "DATABASE_CATALOG_URL",
        "svc_procurement": "DATABASE_PROCUREMENT_URL",
        "svc_orders": "DATABASE_ORDERS_URL",
        "svc_pos": "DATABASE_POS_URL",
        "svc_market": "DATABASE_MARKET_URL",
        "svc_copilot": "DATABASE_COPILOT_URL",
        "svc_worker_core": "DATABASE_WORKER_CORE_URL",
        "svc_worker_market": "DATABASE_WORKER_MARKET_URL",
        "svc_monolith": "DATABASE_URL",
        "cp_customer": "DATABASE_CUSTOMER_URL",
        "cp_public": "DATABASE_PUBLIC_URL",
        "cp_system": "DATABASE_SYSTEM_URL",
        "cp_migrator": "DATABASE_ADMIN_URL",
    }
    
    env_var = role_env_map.get(role)
    if env_var and os.getenv(env_var):
        return os.getenv(env_var)

    # Fallback between core and storeops if needed
    if role == "svc_core" and os.getenv("DATABASE_STOREOPS_URL"):
        return os.getenv("DATABASE_STOREOPS_URL")
    if role == "svc_storeops" and os.getenv("DATABASE_CORE_URL"):
        return os.getenv("DATABASE_CORE_URL")

    # If specific service login URL not set, check if we can swap credentials in base URL
    # Or fall back to base URL
    return base_url


def get_pool_for_role(role: str, cluster: str = "main") -> psycopg2.pool.ThreadedConnectionPool:
    """Returns or initializes the ThreadedConnectionPool for a given role and cluster."""
    key = (role, cluster)
    pool = _pools.get(key)
    if pool is None or pool.closed:
        if cluster == "main":
            dsn = get_db_url_for_role(role)
        else:
            env_var = f"DATABASE_URL_{cluster.upper()}"
            dsn = os.getenv(env_var, get_db_url_for_role(role))

        maxconn = int(os.getenv("DB_POOL_MAX", "20"))
        pool = psycopg2.pool.ThreadedConnectionPool(
            minconn=1,
            maxconn=maxconn,
            dsn=dsn,
            cursor_factory=psycopg2.extras.RealDictCursor,
        )
        _pools[key] = pool
    return pool


def _get_default_service_role() -> str:
    svc = os.getenv("CP_SERVICE")
    if svc == "storeops":
        return "svc_storeops"
    elif svc == "core":
        return "svc_storeops" if os.getenv("DATABASE_STOREOPS_URL") else "svc_core"
    elif svc == "inventory":
        return "svc_inventory"
    elif svc == "catalog":
        return "svc_catalog"
    elif svc == "procurement":
        return "svc_procurement"
    elif svc == "orders":
        return "svc_orders"
    elif svc == "pos":
        return "svc_pos"
    elif svc == "identity":
        return "svc_identity"
    elif svc == "market":
        return "svc_market"
    elif svc == "copilot":
        return "svc_copilot"
    return "svc_monolith"


def get_pool(database_url: Optional[str] = None) -> psycopg2.pool.ThreadedConnectionPool:
    """Legacy get_pool for backwards compatibility."""
    active_role = os.getenv("CP_SERVICE_ROLE", _get_default_service_role())
    return get_pool_for_role(active_role, "main")


def get_tenant_pool(tenant_id: Optional[str] = None, role: Optional[str] = None) -> psycopg2.pool.ThreadedConnectionPool:
    """Returns connection pool routed to tenant's cluster with appropriate service role."""
    cluster = get_tenant_cluster(tenant_id) if tenant_id else "main"
    active_role = role or os.getenv("CP_SERVICE_ROLE", _get_default_service_role())
    return get_pool_for_role(active_role, cluster)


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
    service_role: Optional[str] = None,
    bypass_rls: bool = False,
    database_url: Optional[str] = None,
    retries: int = 3,
) -> Generator[psycopg2.extensions.connection, None, None]:
    """
    Standard application transaction under fail-closed RLS (Spec 16 §3.1).
    Sets signed app.ctx, verifying tenant and store scope.
    """
    if bypass_rls:
        raise RuntimeError(
            "bypass_rls is permanently removed (Spec 15 §A4). "
            "Use system_transaction(), customer_transaction(), or public_transaction()."
        )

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

    pool = get_tenant_pool(tenant_id, role=service_role)
    conn = pool.getconn()
    try:
        conn.autocommit = False
        with conn.cursor() as cur:
            if tenant_id:
                ctx_str = sign_context(
                    tenant_id=tenant_id,
                    store_id=store_id,
                    user_id=user_id,
                    role=role,
                )
                cur.execute("SELECT set_config('app.ctx', %s, true);", (ctx_str,))
                cur.execute("SET LOCAL app.tenant_id = %s;", (tenant_id,))
                if store_id:
                    cur.execute("SET LOCAL app.store_id = %s;", (store_id,))
            else:
                cur.execute("SELECT set_config('app.ctx', '', true);")

        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        pool.putconn(conn)


# Legacy DB compatibility export
from cartpilot_common.legacy_db import get_db, is_postgres



@contextmanager
def customer_transaction(customer_id: str) -> Generator[psycopg2.extensions.connection, None, None]:
    """Shopper/Customer transaction under customer RLS."""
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


# Legacy DB compatibility export
from cartpilot_common.legacy_db import get_db, is_postgres



@contextmanager
def public_transaction() -> Generator[psycopg2.extensions.connection, None, None]:
    """Public read-only transaction using cp_public or active service role."""
    active_role = os.getenv("CP_SERVICE_ROLE")
    role_to_use = "svc_market" if active_role == "svc_market" else "cp_public"
    pool = get_pool_for_role(role_to_use, "main")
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


# Legacy DB compatibility export
from cartpilot_common.legacy_db import get_db, is_postgres



@contextmanager
def system_transaction(
    tenant_id: Optional[str] = None,
    store_id: Optional[str] = None,
) -> Generator[psycopg2.extensions.connection, None, None]:
    """System transaction for background workers, reconcilers, and outbox processors."""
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


# Legacy DB compatibility export
from cartpilot_common.legacy_db import get_db, is_postgres


def init_db():
    from cartpilot_common.legacy_db import init_db as _legacy_init_db
    return _legacy_init_db()


# Legacy DB compatibility export
from cartpilot_common.legacy_db import get_db, is_postgres

