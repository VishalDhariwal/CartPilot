"""
CartPilot Orders Microservice (Spec 17 §2.1, §5, Track C4)
Port: 8008
Role: svc_orders
Owns customer orders, store orders lifecycle, order issues, and payment webhooks.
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
os.environ["CP_SERVICE"] = "orders"
os.environ["CP_SERVICE_ROLE"] = "svc_orders"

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

from services.orders.app.config import get_settings
from services.orders.app.routes_customer import router as customer_router
from services.orders.app.routes_store import router as store_router
from services.orders.app.routes_issues import router as issues_router
from services.orders.app.routes_webhook import router as webhook_router

settings = get_settings()
init_tracing("orders")
logger = get_logger("cartpilot.orders")


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("CartPilot Orders service started on port 8008 (Role: svc_orders)")
    try:
        yield
    finally:
        logger.info("CartPilot Orders service stopped")


app = FastAPI(
    title="CartPilot Orders Service",
    description="Customer Orders, Store Order Lifecycle, Problem Reports & Payment Webhooks (Spec 17 §2.1, Track C4)",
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
        service="orders",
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
    return {"status": "ok", "service": "orders", "port": 8008}


@app.get("/readyz", tags=["System Probes"])
def readyz():
    try:
        with system_transaction() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT count(*) FROM orders.v_orders;")
                count = cur.fetchone()["count"]
                return {
                    "status": "ready",
                    "service": "orders",
                    "port": 8008,
                    "db": "connected",
                    "role": settings.cp_service_role,
                    "orders_view_count": count,
                }
    except Exception as e:
        logger.error(f"Readiness probe failed: {e}")
        return JSONResponse(
            status_code=503,
            content={"status": "unavailable", "service": "orders", "error": str(e)},
        )


# Include domain routers
app.include_router(customer_router)
app.include_router(store_router)
app.include_router(issues_router)
app.include_router(webhook_router)
