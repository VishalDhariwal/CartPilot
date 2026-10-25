"""
CartPilot Copilot Microservice FastAPI Application.
Spec 14 & Spec 16 §2.4:
Runs on port 8004.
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
    set_current_store_id,
)
from cartpilot_common.errors import PlatformError, platform_error_handler
from cartpilot_common.logging import format_access_log
from .config import get_settings
from .routes import router as copilot_ask_router
from .executor import run_copilot_self_test, is_copilot_configured, get_copilot_db_url
import psycopg2

logger = logging.getLogger("cartpilot.copilot")


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    logger.info(f"🚀 CartPilot Copilot Service started on port {settings.port}")
    yield
    logger.info("🛑 CartPilot Copilot Service shutting down")


app = FastAPI(
    title="CartPilot Copilot Service",
    description="Ask CartPilot Natural-Language & Text-to-SQL Analytics API",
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

    # Pre-extract store_id from path /api/stores/{store_id}/...
    path = request.url.path
    parts = path.strip("/").split("/")
    if len(parts) >= 3 and parts[0] == "api" and parts[1] == "stores":
        set_current_store_id(parts[2])

    start = time.perf_counter()
    response = await call_next(request)
    duration_ms = (time.perf_counter() - start) * 1000.0

    response.headers["X-Request-Id"] = req_id

    # Structured single-line JSON log (Zero PII - Spec 16 §11)
    json_log = format_access_log(
        service="copilot",
        request_id=req_id,
        route=path,
        method=request.method,
        status=response.status_code,
        ms=duration_ms,
        tenant_id=get_current_tenant_id(),
        store_id=get_current_store_id(),
        user_id=get_current_user_id(),
    )
    print(json_log, flush=True)
    return response


# Mount Ask Copilot Router
app.include_router(copilot_ask_router)


@app.get("/healthz", tags=["Health"])
def healthz():
    """Liveness probe: fast 200 if process is up (Spec 16 §8)."""
    return {"status": "ok", "service": "copilot"}


@app.get("/readyz", tags=["Health"])
def readyz():
    """Readiness probe: validates DB connectivity and self-test health."""
    settings = get_settings()
    failures = []

    # 1. DB ping (<1s)
    try:
        conn = psycopg2.connect(settings.database_url, connect_timeout=3)
        with conn.cursor() as cur:
            cur.execute("SELECT 1;")
            cur.fetchone()
        conn.close()
    except Exception as e:
        failures.append(f"db_unreachable: {str(e)[:50]}")

    # 2. Copilot self-test check
    try:
        self_test = run_copilot_self_test()
        if self_test.get("status") == "FAIL":
            failures.append(f"copilot_self_test_fail: {self_test.get('reason')}")
    except Exception as e:
        failures.append(f"self_test_error: {str(e)[:50]}")

    if failures:
        return JSONResponse(status_code=503, content={"ok": False, "service": "copilot", "failures": failures})

    return {"ok": True, "service": "copilot"}


@app.get("/metrics", tags=["Observability"])
def metrics():
    """Prometheus metrics endpoint."""
    return {"service": "copilot", "status": "healthy"}
