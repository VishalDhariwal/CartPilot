"""
CartPilot Inventory Microservice (Spec 17 §2.1, §4.1, Track C1)
Port: 8006
Role: svc_inventory
The sovereign & sole writer of stock (record_movement) and availability computation.
"""

import asyncio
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
os.environ["CP_SERVICE"] = "inventory"
os.environ["CP_SERVICE_ROLE"] = "svc_inventory"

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

from services.inventory.app.config import get_settings
from services.inventory.app.internal_api import router as internal_router
from services.inventory.app.routes_stock import router as stock_router
from services.inventory.app.routes_ledger import router as ledger_router
from services.inventory.app.routes_inventory import router as inventory_router, counts_router
from services.inventory.app.sweeper import run_sweeper_loop

settings = get_settings()
init_tracing("inventory")
logger = get_logger("cartpilot.inventory")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Start background reservation sweeper loop
    sweeper_task = asyncio.create_task(run_sweeper_loop(interval_seconds=settings.sweeper_interval_seconds))
    logger.info("CartPilot Inventory service started on port 8006 (Role: svc_inventory)")
    try:
        yield
    finally:
        sweeper_task.cancel()
        try:
            await sweeper_task
        except asyncio.CancelledError:
            pass
        logger.info("CartPilot Inventory service stopped")


app = FastAPI(
    title="CartPilot Inventory Service",
    description="Stock levels, movements, ledger, counts, reservations, and availability (Spec 17 §2.1, Track C1)",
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
        service="inventory",
        request_id=req_id,
        route=request.url.path,
        method=request.method,
        status=response.status_code,
        ms=duration_ms,
        tenant_id=get_current_tenant_id(),
        store_id=get_current_store_id(),
        user_id=get_current_user_id(),
    )
    if response.status_code >= 500:
        logger.error(json_log)
    elif response.status_code >= 400 or duration_ms > 1000.0:
        logger.warning(json_log)
    else:
        logger.info(json_log)

    return response


# Mount Routers
app.include_router(internal_router)
app.include_router(stock_router)
app.include_router(ledger_router)
app.include_router(inventory_router)
app.include_router(counts_router)


# Health & Readiness Endpoints
@app.get("/healthz", tags=["Health"])
def healthz():
    return {"status": "ok", "service": "inventory"}


@app.get("/readyz", tags=["Health"])
def readyz():
    try:
        with system_transaction() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1 FROM stock_levels LIMIT 1;")
        return {"status": "ready", "service": "inventory"}
    except Exception as e:
        logger.error(f"Readiness probe failed: {e}")
        return JSONResponse(status_code=503, content={"status": "not_ready", "error": str(e)})


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("services.inventory.app.main:app", host="0.0.0.0", port=settings.port, reload=True)
