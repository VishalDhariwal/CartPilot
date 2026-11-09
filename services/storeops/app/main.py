"""
CartPilot Store Ops Microservice (Spec 17 §2.1, §4.4, §4.5, §4.6, Track C6)
Port: 8002
Role: svc_storeops
Schema: storeops
Outbox Schema: storeops

Hosts store-side operational workflows:
- Today dashboard (reads cross-service contract views)
- Cash drawer & Day closings, Expenses
- Staff Activity & Store audit timeline
- Approvals bell aggregator (cross-service)
- Ops Agent (anomalies, markdowns, automated PO drafts via internal APIs)
- Push subscriptions
- CSV Exports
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
os.environ["CP_SERVICE"] = "storeops"
os.environ["CP_SERVICE_ROLE"] = "svc_storeops"

from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse

from services.storeops.app.storeapp.today import router as storeapp_today_router
from services.storeops.app.storeapp.money import router as storeapp_money_router
from services.storeops.app.storeapp.approvals import router as storeapp_approvals_router
from services.storeops.app.storeapp.staff import router as storeapp_staff_router
from services.storeops.app.storeapp.export import router as storeapp_export_router
from services.storeops.app.storeapp.push import router as storeapp_push_router
from services.storeops.app.storeapp.issues_ratings import router as storeapp_issues_ratings_router
from services.storeops.app.ops.routes import router as storeapp_ops_agent_router

from cartpilot_common.errors import PlatformError, platform_error_handler
from cartpilot_common.ratelimit import RateLimitMiddleware
from cartpilot_common.tenancy_ctx import (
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
    title="CartPilot Store Ops API",
    description="Store Ops Microservice: Today Dashboard, Money, Cash Drawer, Staff, Approvals, Ops Agent & Exports",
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
        service="storeops",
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
# Health & Readiness Probes (Spec 17 §4.4, §6)
# ---------------------------------------------------------------------------
@app.get("/healthz", tags=["Health"])
def healthz():
    """Fast liveness probe: 200 OK without DB call."""
    return {"status": "ok", "service": "storeops"}


@app.get("/readyz", tags=["Health"])
def readyz():
    """Readiness probe: validates DB connection, storeops schema tables and contract view reads."""
    from cartpilot_common.db import get_pool_for_role
    try:
        pool = get_pool_for_role("svc_storeops")
        conn = pool.getconn()
        try:
            with conn.cursor() as cur:
                # 1. Base table in storeops
                cur.execute("SELECT count(*) as activity_count FROM storeops.store_activity;")
                act_row = cur.fetchone()
                activity_count = act_row["activity_count"] if isinstance(act_row, dict) else act_row[0]

                # 2. Base table in storeops
                cur.execute("SELECT count(*) as closing_count FROM storeops.day_closings;")
                dc_row = cur.fetchone()
                closing_count = dc_row["closing_count"] if isinstance(dc_row, dict) else dc_row[0]

                # 3. Read cross-schema published contract view
                cur.execute("SELECT count(*) as product_count FROM catalog.v_items;")
                p_row = cur.fetchone()
                product_count = p_row["product_count"] if isinstance(p_row, dict) else p_row[0]

                return {
                    "ok": True,
                    "service": "storeops",
                    "role": "svc_storeops",
                    "schema": "storeops",
                    "activity_count": activity_count,
                    "closing_count": closing_count,
                    "product_count": product_count,
                }
        finally:
            pool.putconn(conn)
    except Exception as e:
        return JSONResponse(
            status_code=503,
            content={"ok": False, "service": "storeops", "error": str(e)},
        )


# ---------------------------------------------------------------------------
# Mount Store Ops Routers (Spec 17 §4.4, Track C6)
# ---------------------------------------------------------------------------
app.include_router(storeapp_today_router)
app.include_router(storeapp_money_router)
app.include_router(storeapp_approvals_router)
app.include_router(storeapp_staff_router)
app.include_router(storeapp_export_router)
app.include_router(storeapp_push_router)
app.include_router(storeapp_issues_ratings_router)
app.include_router(storeapp_ops_agent_router)
