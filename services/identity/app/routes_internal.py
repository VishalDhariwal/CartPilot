"""
Internal Authorization & Context Minting Endpoints (Spec 16 §3.1).
Exclusively for Gateway forwardAuth and inter-service system context generation.
Protected from external traffic by Gateway priority-1000 block-internal rule.
"""

import hashlib
import re
import time
from typing import Dict, Optional, Tuple
from fastapi import APIRouter, Header, HTTPException, Request, Response
from pydantic import BaseModel

from cartpilot_common.db import sign_context
from .auth import (
    COOKIE_CUSTOMER_TOKEN,
    COOKIE_STAFF_TOKEN,
    decode_access_token,
    get_db_connection,
)
from .config import get_settings

router = APIRouter(prefix="/internal", tags=["Internal"])

# In-memory authz cache: (token_hash, method, path_prefix) -> (status_code, headers, expire_at)
_AUTHZ_CACHE: Dict[Tuple[str, str, str], Tuple[int, Dict[str, str], float]] = {}
CACHE_TTL_SECONDS = 15.0

# Path regex to extract store_id if path is /api/stores/{store_id}/...
_STORE_PATH_RE = re.compile(r"^/api/stores/([^/]+)")

_PUBLIC_AUTHZ_PATHS = {
    "/api/auth/login",
    "/api/auth/customer/login",
    "/api/auth/customer/signup",
    "/api/auth/signup",
    "/api/auth/otp/request",
    "/api/auth/otp/verify",
    "/api/auth/logout",
    "/api/auth/customer/logout",
    "/api/push/vapid-public-key",
    "/healthz",
    "/readyz",
    "/metrics",
}


def _extract_forward_auth_token(
    request: Request,
    authorization: Optional[str],
    clean_path: str,
) -> str:
    """Resolve JWT from Bearer header (mobile/API) or scoped HttpOnly session cookie (web)."""
    if authorization:
        if not authorization.startswith("Bearer "):
            raise HTTPException(status_code=401, detail="Missing or malformed Authorization header")
        raw_token = authorization.split(" ", 1)[1].strip()
        if not raw_token:
            raise HTTPException(status_code=401, detail="Missing or malformed Authorization header")
        return raw_token

    if clean_path.startswith("/api/customers") or clean_path.startswith("/api/orders") or clean_path.startswith("/api/market/assistant"):
        cookie_token = request.cookies.get(COOKIE_CUSTOMER_TOKEN)
    elif clean_path.startswith("/api/stores") or clean_path.startswith("/api/platform"):
        cookie_token = request.cookies.get(COOKIE_STAFF_TOKEN)
    else:
        cookie_token = request.cookies.get(COOKIE_STAFF_TOKEN) or request.cookies.get(COOKIE_CUSTOMER_TOKEN)

    if cookie_token and cookie_token.strip():
        return cookie_token.strip()

    raise HTTPException(status_code=401, detail="Missing or malformed Authorization header")


class SystemCtxRequest(BaseModel):
    tenant_id: str
    store_id: Optional[str] = None
    role: str = "system"
    aud: str = "core"
    exp_seconds: int = 300


@router.get("/authz")
def gateway_forward_auth(
    request: Request,
    response: Response,
    authorization: Optional[str] = Header(None),
    x_forwarded_uri: Optional[str] = Header(None),
    x_forwarded_method: Optional[str] = Header(None),
):
    """
    Gateway forwardAuth endpoint (Spec 16 §3.1).
    1. Verifies JWT (staff or customer, token_version check)
    2. Checks store membership & role for /api/stores/{id}/... paths
    3. Returns 200 with X-CP-Ctx header containing HMAC-signed context
    4. Caches response for 15s
    """
    settings = get_settings()
    path = x_forwarded_uri or request.url.path
    clean_path = path.split("?", 1)[0]
    method = (x_forwarded_method or request.method).upper()

    # Preflight & public paths bypass forwardAuth
    if (
        method == "OPTIONS"
        or (clean_path.startswith("/api/market") and not clean_path.startswith("/api/market/assistant"))
        or clean_path.startswith("/mcp")
        or clean_path in _PUBLIC_AUTHZ_PATHS
    ):
        return Response(status_code=200)

    raw_token = _extract_forward_auth_token(request, authorization, clean_path)
    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()

    # Extract store_id from path prefix if present
    store_match = _STORE_PATH_RE.match(clean_path)
    store_id_in_path = store_match.group(1) if store_match else None
    cache_path_key = f"/api/stores/{store_id_in_path}" if store_id_in_path else clean_path

    cache_key = (token_hash, method, cache_path_key)
    now = time.time()
    if cache_key in _AUTHZ_CACHE:
        status, headers, expire_at = _AUTHZ_CACHE[cache_key]
        if now < expire_at:
            if status == 200:
                for k, v in headers.items():
                    response.headers[k] = v
                return Response(status_code=200, headers=headers)
            else:
                raise HTTPException(status_code=status)

    # Decode and validate JWT
    try:
        payload = decode_access_token(raw_token)
    except Exception:
        _AUTHZ_CACHE[cache_key] = (401, {}, now + CACHE_TTL_SECONDS)
        raise HTTPException(status_code=401, detail="Invalid or expired token")

    sub = payload.get("sub")
    kind = payload.get("kind", "staff")
    tv = payload.get("tv")

    # Determine target audience service
    if clean_path.startswith("/api/auth") or clean_path.startswith("/api/customers") or clean_path.startswith("/api/platform") or clean_path == "/api/stores":
        target_aud = "identity"
    elif clean_path.startswith("/api/stores/") and "/ask" in clean_path:
        target_aud = "copilot"
    elif clean_path.startswith("/api/market"):
        target_aud = "market"
    else:
        target_aud = "core"

    with get_db_connection() as conn:
        with conn.cursor() as cur:
            if clean_path.startswith("/api/market/assistant") and kind != "customer":
                _AUTHZ_CACHE[cache_key] = (403, {}, now + CACHE_TTL_SECONDS)
                raise HTTPException(status_code=403, detail="Shopper login required for Shopping Assistant")

            if kind == "customer":
                # Customer context
                cur.execute("SELECT id FROM identity.customers WHERE id = %s;", (sub,))
                cust_row = cur.fetchone()
                if not cust_row:
                    _AUTHZ_CACHE[cache_key] = (401, {}, now + CACHE_TTL_SECONDS)
                    raise HTTPException(status_code=401, detail="Customer not found")

                signed_ctx = sign_context(
                    customer_id=sub,
                    kind="customer",
                    aud=target_aud,
                    exp_seconds=60,
                )
                headers = {"X-CP-Ctx": signed_ctx}
                _AUTHZ_CACHE[cache_key] = (200, headers, now + CACHE_TTL_SECONDS)
                response.headers["X-CP-Ctx"] = signed_ctx
                return Response(status_code=200, headers=headers)

            # Staff context
            cur.execute(
                "SELECT id, is_platform_admin, COALESCE(token_version, 0) AS token_version FROM identity.users WHERE id = %s;",
                (sub,),
            )
            user_row = cur.fetchone()
            if not user_row or (tv is not None and int(tv) != int(user_row["token_version"])):
                _AUTHZ_CACHE[cache_key] = (401, {}, now + CACHE_TTL_SECONDS)
                raise HTTPException(status_code=401, detail="Session expired")

            is_admin = bool(user_row["is_platform_admin"])

            tenant_id = None
            effective_role = "staff"

            if store_id_in_path:
                # Query identity.v_store_profile
                cur.execute(
                    "SELECT id, tenant_id FROM identity.v_store_profile WHERE id = %s;",
                    (store_id_in_path,),
                )
                store_row = cur.fetchone()
                if not store_row:
                    # Invariant I6: 404 to avoid confirming existence
                    _AUTHZ_CACHE[cache_key] = (404, {}, now + CACHE_TTL_SECONDS)
                    raise HTTPException(status_code=404, detail="Store not found")

                tenant_id = store_row["tenant_id"]

                if is_admin:
                    effective_role = "owner"
                else:
                    cur.execute(
                        """
                        SELECT role FROM identity.memberships
                        WHERE user_id = %s AND tenant_id = %s AND (store_id = %s OR store_id IS NULL);
                        """,
                        (sub, tenant_id, store_id_in_path),
                    )
                    roles = [r["role"] for r in cur.fetchall()]
                    if not roles:
                        _AUTHZ_CACHE[cache_key] = (404, {}, now + CACHE_TTL_SECONDS)
                        raise HTTPException(status_code=404, detail="Store not found")

                    priority = {"owner": 3, "manager": 2, "staff": 1}
                    effective_role = max(roles, key=lambda r: priority.get(r, 0))
            else:
                # Top-level request (e.g. create store, platform admin)
                cur.execute("SELECT tenant_id, role FROM identity.memberships WHERE user_id = %s;", (sub,))
                m_row = cur.fetchone()
                if m_row:
                    tenant_id = m_row["tenant_id"]
                    effective_role = m_row["role"]
                elif is_admin:
                    effective_role = "owner"

            signed_ctx = sign_context(
                tenant_id=tenant_id,
                store_id=store_id_in_path,
                user_id=sub,
                role=effective_role,
                kind="staff",
                aud=target_aud,
                exp_seconds=60,
            )

            headers = {"X-CP-Ctx": signed_ctx}
            _AUTHZ_CACHE[cache_key] = (200, headers, now + CACHE_TTL_SECONDS)
            response.headers["X-CP-Ctx"] = signed_ctx
            return Response(status_code=200, headers=headers)


@router.post("/system-ctx")
def mint_system_context(
    req: SystemCtxRequest,
    x_cp_service_token: Optional[str] = Header(None),
):
    """
    Internal service-to-service endpoint for workers to mint signed system context (Spec 16 §3.1).
    Protected by X-CP-Service-Token.
    """
    settings = get_settings()
    if not x_cp_service_token or x_cp_service_token != settings.service_token:
        raise HTTPException(status_code=403, detail="Invalid service token")

    ctx_str = sign_context(
        tenant_id=req.tenant_id,
        store_id=req.store_id,
        role=req.role,
        kind="system",
        aud=req.aud,
        exp_seconds=req.exp_seconds,
    )
    return {"ctx": ctx_str}


class StoreConsentRequest(BaseModel):
    enabled: bool


@router.put("/stores/{store_id}/ai-consent")
def set_store_ai_consent(
    store_id: str,
    req: StoreConsentRequest,
    x_cp_service_token: Optional[str] = Header(None),
):
    """
    Internal endpoint to toggle store ask_ai_enabled setting (Spec 14 & Spec 16 §2.4).
    """
    settings = get_settings()
    if not x_cp_service_token or x_cp_service_token != settings.service_token:
        raise HTTPException(status_code=403, detail="Invalid service token")

    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE identity.stores
                SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{ask_ai_enabled}', to_jsonb(%s::boolean), true),
                    updated_at = now()
                WHERE id = %s
                RETURNING id;
                """,
                (req.enabled, store_id),
            )
            if not cur.fetchone():
                raise NotFoundError("Store not found")
        conn.commit()

    return {"ok": True, "ask_ai_enabled": req.enabled}

