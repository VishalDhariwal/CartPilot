"""
CartPilot Procurement Microservice (Spec 17 §2.1, §5, Track C3)
Port: 8009
Role: svc_procurement
Owns suppliers, supplier products, purchase orders, goods receipts, dues, and supplier payments.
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
os.environ["CP_SERVICE"] = "procurement"
os.environ["CP_SERVICE_ROLE"] = "svc_procurement"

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

from services.procurement.app.config import get_settings
from services.procurement.app.internal_api import router as internal_router
from services.procurement.app.routes_procurement import router as procurement_router
from services.procurement.app.routes_buying import router as buying_router
from services.procurement.app.routes_supplier_dues import router as supplier_dues_router

settings = get_settings()
init_tracing("procurement")
logger = get_logger("cartpilot.procurement")


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("CartPilot Procurement service started on port 8009 (Role: svc_procurement)")
    try:
        yield
    finally:
        logger.info("CartPilot Procurement service stopped")


app = FastAPI(
    title="CartPilot Procurement Service",
    description="Suppliers, purchase orders, goods receipts, dues, payments, and supplier returns (Spec 17 §2.1, Track C3)",
    version="0.1.0",
    lifespan=lifespan,
)

# Exception handlers
app.add_exception_handler(PlatformError, platform_error_handler)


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
        service="procurement",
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
    return {"status": "ok", "service": "procurement", "port": 8009}


@app.get("/readyz", tags=["System Probes"])
def readyz():
    try:
        with system_transaction() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT count(*) FROM procurement.v_receipts;")
                count = cur.fetchone()["count"]
        return {
            "status": "ready",
            "service": "procurement",
            "port": 8009,
            "role": "svc_procurement",
            "receipts_view_count": count,
        }
    except Exception as e:
        logger.error(f"Readiness check failed: {e}")
        return JSONResponse(
            status_code=503,
            content={"status": "not_ready", "error": str(e)},
        )


# Mount routers
app.include_router(internal_router)
app.include_router(procurement_router)
app.include_router(buying_router)
app.include_router(supplier_dues_router)
