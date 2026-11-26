"""
CartPilot Point of Sale (POS) Microservice (Spec 17 §2.1, §4.3, §4.5, §5, Track C5)
Port: 8007
Role: svc_pos
Owns counter billing, live pricing quotes, cashier sales, staff discount approvals,
bill returns/voids, held bills, and emits pos.sale_recorded / pos.return_recorded
into pos.outbox for decoupled stock deduction by Inventory.
"""

from contextlib import asynccontextmanager
import logging
import os
from pathlib import Path
import sys
import time
import uuid

# Ensure root and service directories in sys.path
_SERVICE_ROOT = str(Path(__file__).resolve().parent.parent)
if _SERVICE_ROOT not in sys.path:
    sys.path.insert(0, _SERVICE_ROOT)

_PROJECT_ROOT = str(Path(__file__).resolve().parent.parent.parent.parent)
if _PROJECT_ROOT not in sys.path:
    sys.path.insert(0, _PROJECT_ROOT)

# Configure service identity for DB connection pooling
os.environ["CP_SERVICE"] = "pos"
os.environ["CP_SERVICE_ROLE"] = "svc_pos"

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from cartpilot_common.errors import PlatformError, platform_error_handler
from cartpilot_common.logging import get_logger, format_access_log
from cartpilot_common.context import (
    set_current_request_id,
    get_current_request_id,
    set_current_tenant_id,
    get_current_tenant_id,
    set_current_store_id,
    get_current_store_id,
    set_current_user_id,
    get_current_user_id,
    clear_request_context,
)
from cartpilot_common.tracing import init_tracing
from cartpilot_common.db import system_transaction
from cartpilot_common.idempotency import UniversalIdempotencyMiddleware

from services.pos.app.config import get_settings
from services.pos.app.routes_pos import router as pos_router
from services.pos.app.routes_approvals import router as approvals_router
from services.pos.app.routes_vision import router as vision_router
from services.pos.app.internal_api import router as internal_router

settings = get_settings()
init_tracing("pos")
logger = get_logger("cartpilot.pos")


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("CartPilot POS service started on port 8007 (Role: svc_pos)")
    try:
        yield
    finally:
        logger.info("CartPilot POS service stopped")


app = FastAPI(
    title="CartPilot POS Service",
    description="Point of Sale Counter Billing, Offline Sync, Approvals & Returns (Spec 17 §2.1, Track C5)",
    version="0.1.0",
    lifespan=lifespan,
)

# Exception handlers
app.add_exception_handler(PlatformError, platform_error_handler)

# Universal Idempotency Guard (Redis Distributed Cache & In-Flight Lock)
app.add_middleware(UniversalIdempotencyMiddleware)


@app.middleware("http")
async def context_and_logging_middleware(request: Request, call_next):
    clear_request_context()
    req_id = request.headers.get("x-request-id") or f"req_{uuid.uuid4().hex[:16]}"
    set_current_request_id(req_id)

    start_time = time.time()
    response = await call_next(request)
    duration_ms = (time.time() - start_time) * 1000.0

    response.headers["x-request-id"] = req_id

    # Emit access log (Spec 16 §8)
    json_log = format_access_log(
        service="pos",
        request_id=req_id,
        route=request.url.path,
        method=request.method,
        status=response.status_code,
        ms=duration_ms,
        tenant_id=get_current_tenant_id(),
        store_id=get_current_store_id(),
        user_id=get_current_user_id(),
    )
    logger.info(json_log)

    return response


# Health and readiness probes
@app.get("/healthz", tags=["System Probes"])
def healthz():
    return {"status": "ok", "service": "pos", "port": 8007}


@app.get("/readyz", tags=["System Probes"])
def readyz():
    try:
        with system_transaction() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT count(*) FROM pos.v_sales;")
                count = cur.fetchone()["count"]
                return {
                    "status": "ready",
                    "service": "pos",
                    "port": 8007,
                    "db": "connected",
                    "role": settings.cp_service_role,
                    "sales_view_count": count,
                }
    except Exception as e:
        logger.error(f"Readiness probe failed: {e}")
        return JSONResponse(
            status_code=503,
            content={"status": "unavailable", "service": "pos", "error": str(e)},
        )


# Include domain routers
app.include_router(pos_router)
app.include_router(approvals_router)
app.include_router(vision_router)
app.include_router(internal_router)
