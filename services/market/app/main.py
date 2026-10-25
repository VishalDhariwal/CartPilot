"""
CartPilot Marketplace Microservice FastAPI Application.
Spec 16 §2.2, §4.3 & Track 3:
Runs on port 8003.
"""

from contextlib import asynccontextmanager
import logging
from pathlib import Path
import sys
import time
import uuid
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
import psycopg2

# Ensure service root and project root are in sys.path
_SERVICE_ROOT = str(Path(__file__).resolve().parent.parent)
_PROJECT_ROOT = str(Path(__file__).resolve().parent.parent.parent.parent)
if _SERVICE_ROOT not in sys.path:
    sys.path.insert(0, _SERVICE_ROOT)
if _PROJECT_ROOT not in sys.path:
    sys.path.insert(0, _PROJECT_ROOT)

from cartpilot_common.context import (
    clear_request_context,
    get_current_tenant_id,
    get_current_store_id,
    get_current_user_id,
    set_current_request_id,
)
from cartpilot_common.errors import PlatformError, platform_error_handler
from cartpilot_common.logging import format_access_log
from .config import get_settings
from .routes import router as market_router
from .routes_ratings import router as ratings_router
from .mcp import buyer_mcp, get_ucp_profile, get_llms_txt

logger = logging.getLogger("cartpilot.market")


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    logger.info(f"🚀 CartPilot Marketplace Service started on port {settings.port}")
    yield
    logger.info("🛑 CartPilot Marketplace Service shutting down")


app = FastAPI(
    title="CartPilot Marketplace Service",
    description="Public Store Discovery, Catalog Search, AI Shopping Assistant, MCP & Ratings API",
    version="0.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.add_exception_handler(PlatformError, platform_error_handler)


@app.middleware("http")
async def context_and_logging_middleware(request: Request, call_next):
    clear_request_context()

    req_id = request.headers.get("x-request-id") or f"req_{uuid.uuid4().hex[:16]}"
    set_current_request_id(req_id)
    request.state.request_id = req_id

    start = time.perf_counter()
    response = await call_next(request)
    duration_ms = (time.perf_counter() - start) * 1000.0

    response.headers["X-Request-Id"] = req_id

    # Structured single-line JSON access log (Zero PII - Spec 16 §11)
    json_log = format_access_log(
        service="market",
        request_id=req_id,
        route=request.url.path,
        method=request.method,
        status=response.status_code,
        ms=duration_ms,
        tenant_id=get_current_tenant_id(),
        store_id=get_current_store_id(),
        user_id=get_current_user_id(),
    )
    print(json_log, flush=True)
    return response


# Include API Routers
app.include_router(market_router)
app.include_router(ratings_router)

# Mount Public MCP Buyer Server
app.mount("/mcp", buyer_mcp.http_app(transport="streamable-http"))

# Agent Discovery & Universal Commerce Protocol (UCP)
app.add_api_route("/.well-known/ucp", get_ucp_profile, methods=["GET"], tags=["Universal Commerce Protocol"])
app.add_api_route("/llms.txt", get_llms_txt, methods=["GET"], tags=["Agent Discovery"])


@app.get("/healthz", tags=["Health"])
def healthz():
    """Liveness probe: fast 200 if process is up (Spec 16 §8)."""
    return {"status": "ok", "service": "market"}


@app.get("/readyz", tags=["Health"])
def readyz():
    """Readiness probe: validates DB connectivity and listing search read model."""
    settings = get_settings()
    failures = []
    listing_count = 0

    try:
        conn = psycopg2.connect(settings.database_url, connect_timeout=3)
        with conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM listing_search;")
            row = cur.fetchone()
            listing_count = row[0] if row else 0
        conn.close()
    except Exception as e:
        failures.append(f"db_unreachable: {str(e)[:50]}")

    if failures:
        return JSONResponse(status_code=503, content={"ok": False, "service": "market", "failures": failures})

    return {"ok": True, "service": "market", "listing_count": listing_count}


@app.get("/metrics", tags=["Observability"])
def metrics():
    """Prometheus metrics endpoint."""
    return {"service": "market", "status": "healthy"}
