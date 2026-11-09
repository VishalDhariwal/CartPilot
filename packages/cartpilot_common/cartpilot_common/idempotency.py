"""
CartPilot Universal Idempotency Guard (Redis Distributed Cache & In-Flight Lock).

Ensures that mutating operations (billing, online checkout, payment webhooks, stock adjustments)
execute exactly once even in the event of:
  - Network timeouts & automatic retries
  - Double taps by cashiers or customers
  - Mobile network reconnections

Key lifecycle (idemp:{tenant_id}:{key}):
  1. IN_PROGRESS: Atomic Redis SET with 30s TTL. Concurrent duplicate calls receive 409 Conflict.
  2. COMPLETED: Caches {status_code, body, content_type} for 24 hours (86,400s).
  3. REPLAY: Repeated requests with identical key return the cached response with
     header 'X-Idempotency-Replay: true'.
"""

import os
import json
import logging
import time
from typing import Optional, Callable
from fastapi import Request, Response, HTTPException
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import Response as StarletteResponse

logger = logging.getLogger("cartpilot.idempotency")

REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379/0")
DEFAULT_IDEMPOTENCY_TTL_SECONDS = 86400  # 24 hours
IN_PROGRESS_LOCK_TTL_SECONDS = 30


def get_redis_connection():
    try:
        import redis
        return redis.Redis.from_url(REDIS_URL, decode_responses=True)
    except Exception as e:
        logger.warning(f"Idempotency guard Redis connection failed: {e}")
        return None


class UniversalIdempotencyMiddleware(BaseHTTPMiddleware):
    """
    FastAPI / Starlette middleware that intercepts requests with 'Idempotency-Key'
    or 'X-Idempotency-Key' header on mutating methods (POST, PUT, PATCH, DELETE).
    """

    async def dispatch(self, request: Request, call_next: Callable):
        if request.method not in ("POST", "PUT", "PATCH", "DELETE"):
            return await call_next(request)

        idemp_key = (
            request.headers.get("Idempotency-Key")
            or request.headers.get("X-Idempotency-Key")
            or ""
        ).strip()

        if not idemp_key:
            return await call_next(request)

        # Ignore health checks or internal telemetry
        if request.url.path in ("/healthz", "/metrics", "/readyz"):
            return await call_next(request)

        r = get_redis_connection()
        if not r:
            # If Redis is unavailable, allow request through normally
            return await call_next(request)

        # Scope key by store/tenant if present in path/headers or fallback
        store_match = ""
        parts = request.url.path.strip("/").split("/")
        if len(parts) >= 3 and parts[0] == "api" and parts[1] == "stores":
            store_match = parts[2]
        scope_prefix = store_match or request.headers.get("X-Tenant-ID") or "global"
        redis_key = f"idemp:{scope_prefix}:{idemp_key}"

        # 1. Check if key already completed or in-progress
        try:
            cached_val = r.get(redis_key)
            if cached_val:
                if cached_val == "IN_PROGRESS":
                    # Another concurrent request is actively executing this exact mutation
                    logger.warning(f"[IDEMPOTENCY CONFLICT] Key {redis_key} is currently IN_PROGRESS.")
                    return StarletteResponse(
                        content=json.dumps({
                            "detail": "A request with this Idempotency-Key is currently in progress. Please wait.",
                            "code": "IDEMPOTENCY_IN_PROGRESS",
                        }),
                        status_code=409,
                        media_type="application/json",
                        headers={"Retry-After": "2"},
                    )

                # Return cached replay response
                cached_data = json.loads(cached_val)
                logger.info(f"⚡ [IDEMPOTENCY REPLAY] Replaying cached response for key: {redis_key}")
                resp_headers = dict(cached_data.get("headers", {}))
                resp_headers["X-Idempotency-Replay"] = "true"
                resp_headers["X-Idempotency-Key"] = idemp_key
                return StarletteResponse(
                    content=cached_data.get("body", ""),
                    status_code=cached_data.get("status_code", 200),
                    media_type=cached_data.get("media_type", "application/json"),
                    headers=resp_headers,
                )

            # 2. Acquire in-flight lock atomically
            acquired = r.set(redis_key, "IN_PROGRESS", nx=True, ex=IN_PROGRESS_LOCK_TTL_SECONDS)
            if not acquired:
                return StarletteResponse(
                    content=json.dumps({
                        "detail": "A concurrent request with this Idempotency-Key is currently being processed.",
                        "code": "IDEMPOTENCY_LOCKED",
                    }),
                    status_code=409,
                    media_type="application/json",
                    headers={"Retry-After": "2"},
                )
        except Exception as lock_err:
            logger.warning(f"Idempotency lock check failed: {lock_err}")
            return await call_next(request)

        # 3. Execute downstream handler
        try:
            response = await call_next(request)

            # Consume response body for caching
            body_chunks = [chunk async for chunk in response.body_iterator]
            response_body = b"".join(body_chunks).decode("utf-8", errors="replace")

            # Only cache successful responses or client validation errors (2xx, 4xx). Do not cache 5xx server bugs.
            if response.status_code < 500:
                record = {
                    "status_code": response.status_code,
                    "body": response_body,
                    "media_type": response.media_type or "application/json",
                    "headers": {
                        k: v for k, v in response.headers.items()
                        if k.lower() not in ("content-length", "date", "server")
                    },
                    "cached_at": time.time(),
                }
                try:
                    r.set(redis_key, json.dumps(record), ex=DEFAULT_IDEMPOTENCY_TTL_SECONDS)
                except Exception as save_err:
                    logger.warning(f"Failed to cache idempotency response: {save_err}")
            else:
                # 5xx failure: release lock immediately so retry can proceed
                try:
                    r.delete(redis_key)
                except Exception:
                    pass

            headers = dict(response.headers)
            headers["X-Idempotency-Key"] = idemp_key

            return StarletteResponse(
                content=response_body,
                status_code=response.status_code,
                headers=headers,
                media_type=response.media_type,
            )
        except Exception as exc:
            # On unhandled error, remove lock so caller can retry
            try:
                r.delete(redis_key)
            except Exception:
                pass
            raise exc

