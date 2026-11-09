"""
Marketplace Authentication & Context Extraction (Spec 16 §3.1 & §3.2).
"""

from dataclasses import dataclass
import hashlib
import hmac
import time
from typing import Any, Dict, Optional
from fastapi import Header, HTTPException, Request, status
import jwt

from cartpilot_common.context import parse_signed_ctx_string
from cartpilot_common.db import get_hmac_key
from cartpilot_common.errors import UnauthorizedError
from .config import get_settings


@dataclass
class CustomerContext:
    customer_id: str
    tenant_id: Optional[str] = None


def verify_hmac_ctx(ctx_str: str) -> Dict[str, str]:
    """Verifies HMAC signature of X-CP-Ctx header."""
    if not ctx_str or "|sig=" not in ctx_str:
        raise UnauthorizedError("Missing or malformed X-CP-Ctx header")

    payload, sig = ctx_str.rsplit("|sig=", 1)
    secret_key = get_hmac_key().encode("utf-8")
    expected_sig = hmac.new(secret_key, payload.encode("utf-8"), hashlib.sha256).hexdigest()

    if not hmac.compare_digest(sig, expected_sig):
        raise UnauthorizedError("Invalid X-CP-Ctx signature")

    parsed = parse_signed_ctx_string(ctx_str)
    exp = int(parsed.get("exp", 0))
    if time.time() > exp:
        raise UnauthorizedError("X-CP-Ctx has expired")

    return parsed


def require_customer_access(
    x_cp_ctx: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
) -> CustomerContext:
    """
    FastAPI dependency extracting authenticated Customer Context.
    Checks X-CP-Ctx (from Gateway ForwardAuth) or direct Bearer token.
    """
    settings = get_settings()

    # 1. ForwardAuth X-CP-Ctx
    if x_cp_ctx:
        parsed = verify_hmac_ctx(x_cp_ctx)
        cust_id = parsed.get("cust") or parsed.get("user")
        if not cust_id or cust_id == "-":
            raise UnauthorizedError("Customer context missing from token")
        return CustomerContext(customer_id=cust_id, tenant_id=parsed.get("tenant"))

    # 2. Direct Bearer token fallback
    if authorization and authorization.startswith("Bearer "):
        raw_token = authorization.split(" ", 1)[1].strip()
        try:
            payload = jwt.decode(raw_token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
            cust_id = payload.get("sub") or payload.get("customer_id")
            if not cust_id:
                raise UnauthorizedError("Customer ID missing from token payload")
            return CustomerContext(customer_id=cust_id, tenant_id=payload.get("tenant_id"))
        except Exception:
            raise UnauthorizedError("Invalid or expired bearer token")

    raise UnauthorizedError("Missing authorization context")
