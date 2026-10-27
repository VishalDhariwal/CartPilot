"""
CartPilot Catalog Microservice (Spec 17 §2.1, §5, Track C2)
Port: 8005
Role: svc_catalog
Owns master catalog, store products, pricing, SKUs, and CSV imports.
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
os.environ["CP_SERVICE"] = "catalog"
os.environ["CP_SERVICE_ROLE"] = "svc_catalog"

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

from services.catalog.app.config import get_settings
from services.catalog.app.internal_api import router as internal_router
from services.catalog.app.routes_products import router as products_router
from services.catalog.app.routes_sku import router as sku_router
from services.catalog.app.routes_import import router as import_router
from services.catalog.app.routes_bulk_price import router as bulk_price_router

settings = get_settings()
init_tracing("catalog")
logger = get_logger("cartpilot.catalog")


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("CartPilot Catalog service started on port 8005 (Role: svc_catalog)")
    try:
        yield
    finally:
        logger.info("CartPilot Catalog service stopped")


app = FastAPI(
    title="CartPilot Catalog Service",
    description="Master products, store products, pricing, canonical SKUs, and CSV imports (Spec 17 §2.1, Track C2)",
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
        service="catalog",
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
app.include_router(products_router)
app.include_router(sku_router)
app.include_router(import_router)
app.include_router(bulk_price_router)


# Health & Readiness Endpoints
@app.get("/healthz", tags=["Health"])
def healthz():
    return {"status": "ok", "service": "catalog"}


@app.get("/readyz", tags=["Health"])
def readyz():
    try:
        with system_transaction() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1 FROM products LIMIT 1;")
        return {"status": "ready", "service": "catalog"}
    except Exception as e:
        logger.error(f"Readiness probe failed: {e}")
        return JSONResponse(status_code=503, content={"status": "not_ready", "error": str(e)})


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("services.catalog.app.main:app", host="0.0.0.0", port=settings.port, reload=True)
