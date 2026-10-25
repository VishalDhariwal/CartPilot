"""
CartPilot Store Core Microservice (Spec 16 §2.1, Track 5)
Port: 8002
Role: svc_core
Schema: core

Hosts all store-side and customer-side retail operations:
catalog, inventory, pos, orders, procurement, money, approvals, ops, ledger.
"""

import logging
import os
import sys
import time
import uuid
from pathlib import Path
from typing import Any, Dict, Optional

# Ensure project root is in sys.path
_PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent.parent
if str(_PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(_PROJECT_ROOT))

# Set service environment
os.environ["CP_SERVICE"] = "core"
os.environ["CP_SERVICE_ROLE"] = "svc_core"

from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse

from services.core.app.catalog.routes import router as platform_catalog_router
from services.core.app.inventory.routes import router as platform_inventory_router
from services.core.app.pos.routes import router as platform_pos_router
from services.core.app.orders.routes_store import router as platform_store_orders_router
from services.core.app.orders.routes_customer import router as platform_customer_orders_router
from services.core.app.procurement.routes import router as platform_procurement_router
from services.core.app.ops.routes import router as platform_ops_agent_router
from services.core.app.storeapp.today import router as storeapp_today_router
from services.core.app.storeapp.money import router as storeapp_money_router
from services.core.app.storeapp.stock import router as storeapp_stock_router
from services.core.app.storeapp.buying import router as storeapp_buying_router
from services.core.app.storeapp.approvals import router as storeapp_approvals_router
from services.core.app.storeapp.staff import router as storeapp_staff_router
from services.core.app.storeapp.issues_ratings import router as storeapp_issues_ratings_router
from services.core.app.storeapp.push import router as storeapp_push_router
from services.core.app.storeapp.export import router as storeapp_export_router
from services.core.app.storeapp.ledger import router as storeapp_ledger_router
from backend.api import routes_webhook

from backend.core.errors import PlatformError, platform_error_handler
from backend.core.ratelimit import RateLimitMiddleware
from backend.core.tenancy_ctx import (
    clear_request_context,
    get_current_request_id,
    get_current_store_id,
    get_current_tenant_id,
    get_current_user_id,
    set_current_request_id,
    set_current_store_id,
)
from cartpilot_common.logging import format_access_log

access_logger = logging.getLogger("cartpilot.access")

app = FastAPI(
    title="CartPilot Store Core API",
    description="Store Catalog, Inventory, POS, Orders, Procurement, Money & Ops Microservice",
    version="1.0.0",
)

# Middleware
app.add_middleware(RateLimitMiddleware)


@app.middleware("http")
async def structured_access_logging(request, call_next):
    clear_request_context()

    req_id = request.headers.get("x-request-id") or str(uuid.uuid4())
    set_current_request_id(req_id)
    request.state.request_id = req_id

    # Pre-extract store_id if present in URL or header
    path = request.url.path
    parts = path.strip("/").split("/")
    if len(parts) >= 3 and parts[0] == "api" and parts[1] == "stores":
        set_current_store_id(parts[2])
    elif request.headers.get("x-active-store-id"):
        set_current_store_id(request.headers.get("x-active-store-id"))

    start = time.perf_counter()
    response = await call_next(request)
    duration_ms = (time.perf_counter() - start) * 1000.0

    response.headers["X-Request-Id"] = req_id

    tenant_id = get_current_tenant_id() or getattr(request.state, "tenant_id", None)
    store_id = get_current_store_id() or getattr(request.state, "store_id", None)
    user_id = get_current_user_id() or getattr(request.state, "user_id", None)

    level = "INFO"
    if response.status_code >= 500:
        level = "ERROR"
    elif response.status_code >= 400 or duration_ms > 1000.0:
        level = "WARNING"

    json_log = format_access_log(
        service="core",
        request_id=req_id,
        route=path,
        method=request.method,
        status=response.status_code,
        ms=duration_ms,
        tenant_id=tenant_id,
        store_id=store_id,
        user_id=user_id,
    )
    if level == "ERROR":
        access_logger.error(json_log)
    elif level == "WARNING":
        access_logger.warning(json_log)
    else:
        access_logger.info(json_log)

    return response


app.add_exception_handler(PlatformError, platform_error_handler)


# ---------------------------------------------------------------------------
# Health & Readiness Probes (Spec 16 §11 Phase 3)
# ---------------------------------------------------------------------------
@app.get("/healthz", tags=["Health"])
def healthz():
    """Fast liveness probe: 200 OK without DB call."""
    return {"status": "ok", "service": "core"}


@app.get("/readyz", tags=["Health"])
def readyz():
    """Readiness probe: validates DB connection, core catalog, and view contracts."""
    from backend.core.db import get_pool
    try:
        pool = get_pool()
        conn = pool.getconn()
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT count(*) as product_count FROM catalog.v_items;")
                p_row = cur.fetchone()
                product_count = p_row["product_count"] if isinstance(p_row, dict) else p_row[0]

                cur.execute("SELECT count(*) as store_count FROM identity.v_store_profile;")
                s_row = cur.fetchone()
                store_count = s_row["store_count"] if isinstance(s_row, dict) else s_row[0]

                return {
                    "ok": True,
                    "service": "core",
                    "role": "svc_core",
                    "product_count": product_count,
                    "store_count": store_count,
                }
        finally:
            pool.putconn(conn)
    except Exception as e:
        return JSONResponse(
            status_code=503,
            content={"ok": False, "service": "core", "error": str(e)},
        )


# ---------------------------------------------------------------------------
# Mount Store Core Routers (Spec 16 §2.1, Track 5)
# ---------------------------------------------------------------------------
# Catalog routes migrated to services.catalog.app (:8005, Track C2)
# Inventory routes migrated to services.inventory.app (:8006, Track C1)
# Procurement & Buying routes migrated to services.procurement.app (:8009, Track C3)
app.include_router(platform_pos_router)
app.include_router(platform_store_orders_router)
app.include_router(platform_customer_orders_router)
# app.include_router(platform_procurement_router)
app.include_router(platform_ops_agent_router)
app.include_router(storeapp_today_router)
app.include_router(storeapp_money_router)
# Catalog bulk price migrated to services.catalog.app (:8005, Track C2)
# app.include_router(storeapp_buying_router)
app.include_router(storeapp_approvals_router)
app.include_router(storeapp_staff_router)
app.include_router(storeapp_issues_ratings_router)
app.include_router(storeapp_push_router)
app.include_router(storeapp_export_router)
# Stock ledger routes migrated to services.inventory.app (:8006, Track C1)
app.include_router(routes_webhook.router, prefix="/webhook", tags=["Webhook"])
app.include_router(routes_webhook.router, prefix="/api/payments/webhook", tags=["Webhook"])
