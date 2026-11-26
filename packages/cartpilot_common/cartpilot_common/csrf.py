"""
CartPilot CSRF & Origin Validation Middleware.
Validates Origin and Referer on all mutating HTTP methods (POST, PUT, DELETE, PATCH).
"""

from urllib.parse import urlparse
from typing import Optional, Set
from fastapi import Request
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse
from cartpilot_common.config import get_settings

SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
DEFAULT_ALLOWED_ORIGINS = {
    "http://localhost:5173",
    "http://localhost:3000",
    "http://127.0.0.1:5173",
    "http://127.0.0.1:3000",
    "http://localhost:8000",
    "http://127.0.0.1:8000"
}


class CSRFOriginValidationMiddleware(BaseHTTPMiddleware):
    def __init__(self, app, allowed_origins: Optional[Set[str]] = None):
        super().__init__(app)
        settings = get_settings()
        cors_raw = getattr(settings, "cors_origins", None)
        if cors_raw:
            self.allowed_origins = {o.rstrip("/") for o in cors_raw if o and o != "*"}
        else:
            self.allowed_origins = set(DEFAULT_ALLOWED_ORIGINS)

        if allowed_origins:
            self.allowed_origins.update({o.rstrip("/") for o in allowed_origins if o})

    async def dispatch(self, request: Request, call_next):
        # 1. Skip safe read-only methods
        if request.method in SAFE_METHODS:
            return await call_next(request)

        # 2. Extract Origin or Referer if sent by a browser
        origin = request.headers.get("origin")
        referer = request.headers.get("referer")

        source_origin: Optional[str] = None
        if origin:
            source_origin = origin.rstrip("/")
        elif referer:
            parsed = urlparse(referer)
            if parsed.scheme and parsed.netloc:
                source_origin = f"{parsed.scheme}://{parsed.netloc}".rstrip("/")

        # 3. If an Origin or Referer was provided by a browser, verify it is allowed
        # (Blocks cross-site browser requests like evil-site.com submitting forms or requests)
        if source_origin:
            if source_origin not in self.allowed_origins:
                return JSONResponse(
                    status_code=403,
                    content={
                        "code": "CSRF_ORIGIN_DENIED",
                        "detail": f"Cross-origin request from '{source_origin}' forbidden",
                    },
                )

        return await call_next(request)
