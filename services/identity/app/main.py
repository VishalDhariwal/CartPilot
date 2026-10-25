import os
import sys
import time
import uuid
from pathlib import Path
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse

# Ensure project root and service root are in sys.path
_SERVICE_ROOT = str(Path(__file__).resolve().parent.parent)
if _SERVICE_ROOT not in sys.path:
    sys.path.insert(0, _SERVICE_ROOT)

_PROJECT_ROOT = str(Path(__file__).resolve().parent.parent.parent.parent)
if _PROJECT_ROOT not in sys.path:
    sys.path.insert(0, _PROJECT_ROOT)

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

from app.config import get_settings
from app.auth import get_db_connection
from app.routes_auth import router as auth_router
from app.routes_tenancy import router as tenancy_router
from app.routes_customers import router as customers_router, customer_me_router
from app.routes_internal import router as internal_router

settings = get_settings()
init_tracing("identity")
logger = get_logger("cartpilot.identity")

app = FastAPI(
    title="CartPilot Identity Service",
    description="Identity, Authentication, Tenancy & Store lifecycle service (Spec 16 §2.1)",
    version="0.1.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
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

    start_time = time.time()
    response = await call_next(request)
    duration_ms = (time.time() - start_time) * 1000.0

    response.headers["x-request-id"] = req_id

    # Emit single-line JSON log (Zero PII - Spec 16 §8)
    json_log = format_access_log(
        service="identity",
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
app.include_router(auth_router)
app.include_router(tenancy_router)
app.include_router(customers_router)
app.include_router(customer_me_router)
app.include_router(internal_router)


@app.get("/healthz", tags=["Health"])
def healthz():
    return {"status": "ok", "service": "identity"}


@app.get("/readyz", tags=["Health"])
def readyz():
    failures = []
    try:
        with get_db_connection() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT current_user, current_database();")
                row = cur.fetchone()
                if not row:
                    failures.append("db_empty_result")
                # Self-test sec functions
                cur.execute("SELECT sec.ctx_tenant();")
    except Exception as e:
        failures.append(f"db_connection_error: {e}")

    if failures:
        return JSONResponse(status_code=503, content={"ok": False, "failures": failures})
    return {"ok": True, "service": "identity"}


@app.get("/metrics", tags=["Observability"])
def metrics():
    # Basic Prometheus-style metrics endpoint (Spec 16 §8)
    lines = [
        "# HELP identity_up Service operational status",
        "# TYPE identity_up gauge",
        "identity_up 1",
    ]
    return PlainTextResponse("\n".join(lines) + "\n")
