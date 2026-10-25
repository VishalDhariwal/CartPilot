"""
CartPilot Internal Authorization & Context Endpoints (Spec 16 §3.1, §4.4)
Used by Traefik API Gateway forwardAuth and background workers.
"""

import hashlib
import os
import re
import time
from typing import Dict, Optional, Tuple
from fastapi import APIRouter, Header, HTTPException, Request, Response
from pydantic import BaseModel

from backend.core.auth import decode_access_token
from backend.core.config import get_settings
from backend.core.db import sign_context, system_transaction

router = APIRouter(prefix="/internal", tags=["Internal Authz"])

# In-process authz cache: (token_hash, method, path_prefix) -> (ctx_header, expiry_monotonic)
# Cached for 15 seconds (Spec 16 §3.1)
_AUTHZ_CACHE: Dict[Tuple[str, str, str], Tuple[str, float]] = {}
_AUTHZ_CACHE_TTL = 15.0  # seconds

# Regex to extract store_id from path
_STORE_PATH_REGEX = re.compile(r"^/api/stores/([^/]+)")


class SystemCtxRequest(BaseModel):
    tenant_id: str
    store_id: Optional[str] = None
    aud: str = "core"
    kind: str = "system"


def _determine_target_audience(path: str) -> str:
    """Determines target service audience from the request path."""
    if path.startswith("/api/stores/") and "/ask" in path:
        return "copilot"
    if path.startswith(("/api/auth", "/api/customers", "/api/tenants", "/api/platform")):
        return "identity"
    if path.startswith(("/api/market", "/mcp")):
        return "market"
    return "core"


@router.get("/authz")
def gateway_forward_auth(
    request: Request,
    authorization: Optional[str] = Header(None),
    x_forwarded_uri: Optional[str] = Header(None),
    x_forwarded_method: Optional[str] = Header(None),
):
    """
    Traefik API Gateway forwardAuth handler (Spec 16 §3.1).
    Validates client credentials, verifies store tenancy access, and returns
    X-CP-Ctx response header for downstream services.
    """
    path = x_forwarded_uri or request.url.path
    method = (x_forwarded_method or request.method).upper()

    # Public paths bypass authentication
    if path.startswith(("/api/market", "/mcp", "/api/auth/login", "/api/auth/otp", "/healthz", "/readyz")):
        return Response(status_code=200)

    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing or malformed Authorization header")

    token = authorization[7:].strip()
    tok_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()

    # Check store_id from path if present
    store_match = _STORE_PATH_REGEX.match(path)
    store_id = store_match.group(1) if store_match else None
    cache_path_key = f"store:{store_id}" if store_id else path.split("?")[0][:30]
    cache_key = (tok_hash, method, cache_path_key)

    now = time.monotonic()
    if cache_key in _AUTHZ_CACHE:
        cached_ctx, exp = _AUTHZ_CACHE[cache_key]
        if now < exp:
            return Response(status_code=200, headers={"X-CP-Ctx": cached_ctx})
        else:
            del _AUTHZ_CACHE[cache_key]

    # Decode and verify JWT
    try:
        payload = decode_access_token(token)
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid access token")

    token_kind = payload.get("kind", "staff")
    target_aud = _determine_target_audience(path)

    if token_kind == "customer":
        customer_id = payload.get("sub")
        if not customer_id:
            raise HTTPException(status_code=401, detail="Invalid customer token")

        # Customer context
        signed_ctx = sign_context(
            customer_id=customer_id,
            kind="customer",
            aud=target_aud,
            exp_seconds=60,
        )
        _AUTHZ_CACHE[cache_key] = (signed_ctx, now + _AUTHZ_CACHE_TTL)
        return Response(status_code=200, headers={"X-CP-Ctx": signed_ctx})

    # Staff user validation
    user_id = payload.get("sub")
    if not user_id:
        raise HTTPException(status_code=401, detail="Invalid staff token")

    with system_transaction() as conn:
        with conn.cursor() as cur:
            # Check user token version
            cur.execute(
                "SELECT id, is_platform_admin, token_version FROM identity.users WHERE id = %s;",
                (user_id,),
            )
            u_row = cur.fetchone()
            if not u_row:
                raise HTTPException(status_code=401, detail="User not found")

            token_tv = payload.get("tv")
            if token_tv is not None and token_tv != u_row["token_version"]:
                raise HTTPException(status_code=401, detail="Session expired")

            is_admin = bool(u_row["is_platform_admin"])
            effective_role = "staff"
            tenant_id = None

            # If request is store-scoped, verify store existence and membership
            if store_id:
                cur.execute(
                    "SELECT id, tenant_id, status FROM identity.stores WHERE id = %s;",
                    (store_id,),
                )
                store = cur.fetchone()
                if not store:
                    # Invariant I6: 404 never leaks store existence
                    raise HTTPException(status_code=404, detail="Store not found")

                tenant_id = store["tenant_id"]

                # Check staff memberships
                cur.execute(
                    """
                    SELECT role FROM identity.memberships
                    WHERE user_id = %s AND tenant_id = %s
                      AND (store_id IS NULL OR store_id = %s);
                    """,
                    (user_id, tenant_id, store_id),
                )
                m_rows = cur.fetchall()
                if not m_rows and not is_admin:
                    raise HTTPException(status_code=404, detail="Store not found")

                if is_admin:
                    effective_role = "owner"
                elif m_rows:
                    role_priority = {"owner": 3, "manager": 2, "staff": 1}
                    effective_role = max((r["role"] for r in m_rows), key=lambda r: role_priority.get(r, 0))
            else:
                # Top-level request: take tenant from primary membership
                cur.execute(
                    "SELECT tenant_id, role FROM identity.memberships WHERE user_id = %s LIMIT 1;",
                    (user_id,),
                )
                m = cur.fetchone()
                if m:
                    tenant_id = m["tenant_id"]
                    effective_role = m["role"]

    signed_ctx = sign_context(
        tenant_id=tenant_id,
        store_id=store_id,
        user_id=user_id,
        role=effective_role,
        kind="staff",
        aud=target_aud,
        exp_seconds=60,
    )

    _AUTHZ_CACHE[cache_key] = (signed_ctx, now + _AUTHZ_CACHE_TTL)
    return Response(status_code=200, headers={"X-CP-Ctx": signed_ctx})


@router.post("/system-ctx")
def create_system_context(
    req: SystemCtxRequest,
    x_cp_service_token: Optional[str] = Header(None),
):
    """
    Internal service-to-service system context minter for workers (Spec 16 §3.1).
    Requires X-CP-Service-Token.
    """
    expected_token = os.getenv("CP_SERVICE_TOKEN")
    if expected_token and x_cp_service_token != expected_token:
        raise HTTPException(status_code=403, detail="Invalid service token")

    signed = sign_context(
        tenant_id=req.tenant_id,
        store_id=req.store_id,
        kind=req.kind,
        aud=req.aud,
        exp_seconds=120,
    )
    return {"ctx": signed}
