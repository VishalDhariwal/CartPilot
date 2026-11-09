import json
import logging
import os
import re
import time
from collections import defaultdict, deque
from typing import Optional, Tuple
from fastapi import Request
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse
import jwt

from cartpilot_common.config import get_settings

logger = logging.getLogger("cartpilot.ratelimit")

# In-memory sliding window rate limiter
# Note: In-process per instance. For multiple instances in production,
# replace with a shared Redis sliding-window implementation.


class SlidingWindowLimiter:
    def __init__(self, max_keys: int = 10000):
        self._windows = defaultdict(deque)
        self._lock_until = {}
        self._max_keys = max_keys
        self._last_clean = time.time()

    def check_and_record(
        self, key: str, limit: int, window_seconds: int, lock_seconds: int = 0
    ) -> Tuple[bool, int]:
        now = time.time()

        # Check if temporarily locked
        if key in self._lock_until:
            if now < self._lock_until[key]:
                return False, int(self._lock_until[key] - now) + 1
            else:
                del self._lock_until[key]

        # Periodic cleanup of empty keys if memory grows
        if now - self._last_clean > 300:
            self._cleanup(now)

        window = self._windows[key]
        cutoff = now - window_seconds
        while window and window[0] <= cutoff:
            window.popleft()

        if len(window) >= limit:
            retry_after = max(1, int(window[0] + window_seconds - now))
            if lock_seconds > 0:
                self._lock_until[key] = now + lock_seconds
                retry_after = lock_seconds
            return False, retry_after

        window.append(now)
        return True, 0

    def _cleanup(self, now: float):
        self._last_clean = now
        stale_keys = [k for k, q in self._windows.items() if not q or q[-1] < (now - 3600)]
        for k in stale_keys:
            del self._windows[k]
        stale_locks = [k for k, until in self._lock_until.items() if until < now]
        for k in stale_locks:
            del self._lock_until[k]


_limiter = SlidingWindowLimiter()


def get_client_ip(request: Request) -> str:
    trust_proxy = os.environ.get("TRUST_PROXY", "false").strip().lower() == "true"
    if trust_proxy:
        forwarded = request.headers.get("x-forwarded-for")
        if forwarded:
            return forwarded.split(",")[0].strip()
    if request.client:
        return request.client.host
    return "127.0.0.1"


def get_token_sub(request: Request) -> Optional[str]:
    auth = request.headers.get("authorization", "")
    if auth.startswith("Bearer "):
        token = auth[7:].strip()
        try:
            settings = get_settings()
            payload = jwt.decode(
                token,
                settings.jwt_secret,
                algorithms=[settings.jwt_algorithm],
                options={"verify_exp": False},
            )
            return payload.get("sub")
        except Exception:
            return None
    return None


class RateLimitMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        path = request.url.path
        method = request.method.upper()

        # Check rate limits based on Spec 13 §9:
        # 1. POST /api/auth/otp/request -> IP, 20 / hour
        if method == "POST" and path == "/api/auth/otp/request":
            ip = get_client_ip(request)
            allowed, retry_after = _limiter.check_and_record(f"otp_req:{ip}", limit=20, window_seconds=3600)
            if not allowed:
                return self._rate_limit_response(retry_after)

        # 2. POST /api/auth/otp/verify -> phone, 10 / 15 min, then lock 15 min
        elif method == "POST" and path == "/api/auth/otp/verify":
            phone = "unknown"
            try:
                body_bytes = await request.body()
                if body_bytes:
                    data = json.loads(body_bytes)
                    phone = str(data.get("phone", "unknown")).strip()
            except Exception:
                pass
            allowed, retry_after = _limiter.check_and_record(
                f"otp_verify:{phone}", limit=10, window_seconds=900, lock_seconds=900
            )
            if not allowed:
                return self._rate_limit_response(retry_after)

        # 3. POST /api/auth/login -> IP + email, 10 / 15 min
        elif method == "POST" and path == "/api/auth/login":
            ip = get_client_ip(request)
            email = "unknown"
            try:
                body_bytes = await request.body()
                if body_bytes:
                    data = json.loads(body_bytes)
                    email = str(data.get("email", "unknown")).strip().lower()
            except Exception:
                pass
            allowed, retry_after = _limiter.check_and_record(
                f"login:{ip}:{email}", limit=10, window_seconds=900
            )
            if not allowed:
                return self._rate_limit_response(retry_after)

        # 4. /api/market/search, /suggest, /stores -> IP, 120 / min
        elif path in (
            "/api/market/search",
            "/api/market/suggest",
            "/api/market/stores",
        ) or path.startswith("/api/market/stores"):
            # Avoid limiting specific store detail excessively, but general marketplace stores list:
            if path in ("/api/market/search", "/api/market/suggest", "/api/market/stores"):
                ip = get_client_ip(request)
                allowed, retry_after = _limiter.check_and_record(f"market:{ip}", limit=120, window_seconds=60)
                if not allowed:
                    return self._rate_limit_response(retry_after)

        # 5. /api/market/assistant/chat -> IP, 20 / min
        elif path.startswith("/api/market/assistant/chat"):
            ip = get_client_ip(request)
            allowed, retry_after = _limiter.check_and_record(f"ai_chat:{ip}", limit=20, window_seconds=60)
            if not allowed:
                return self._rate_limit_response(retry_after)

        # 6. POST /api/orders -> customer, 10 / 10 min
        elif method == "POST" and path == "/api/orders":
            customer_id = get_token_sub(request) or get_client_ip(request)
            allowed, retry_after = _limiter.check_and_record(
                f"order_create:{customer_id}", limit=10, window_seconds=600
            )
            if not allowed:
                return self._rate_limit_response(retry_after)

        # 7. POST /api/orders/{id}/issues, /rating -> customer, 10 / hour
        elif method == "POST" and (re.match(r"^/api/orders/[^/]+/(issues|rating)$", path)):
            customer_id = get_token_sub(request) or get_client_ip(request)
            allowed, retry_after = _limiter.check_and_record(
                f"order_feedback:{customer_id}", limit=10, window_seconds=3600
            )
            if not allowed:
                return self._rate_limit_response(retry_after)

        # 8. Store app routes -> user, 600 / min sanity cap
        elif path.startswith("/api/stores/"):
            user_id = get_token_sub(request) or get_client_ip(request)
            allowed, retry_after = _limiter.check_and_record(
                f"store_app:{user_id}", limit=600, window_seconds=60
            )
            if not allowed:
                return self._rate_limit_response(retry_after)

        return await call_next(request)

    def _rate_limit_response(self, retry_after: int) -> JSONResponse:
        return JSONResponse(
            status_code=429,
            headers={"Retry-After": str(retry_after)},
            content={
                "error": {
                    "code": "RATE_LIMIT_EXCEEDED",
                    "message": "Too many tries, please wait a minute.",
                    "retry_after": retry_after,
                }
            },
        )
