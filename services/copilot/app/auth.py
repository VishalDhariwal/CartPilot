from dataclasses import dataclass
import hashlib
import hmac
import os
import time
from typing import Any, Dict, Optional, Set
from fastapi import Header, HTTPException, Path, Request, status
import jwt
import psycopg2.extras

from cartpilot_common.context import parse_signed_ctx_string
from cartpilot_common.db import get_hmac_key, system_transaction
from cartpilot_common.errors import ForbiddenError, NotFoundError, UnauthorizedError
from .config import get_settings


@dataclass
class StoreContext:
    store_id: str
    tenant_id: str
    user_id: str
    role: str
    store: Dict[str, Any]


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


def get_db_connection():
    settings = get_settings()
    return psycopg2.connect(settings.database_url, cursor_factory=psycopg2.extras.RealDictCursor)


def require_store_access(allowed_roles: Set[str] = {"owner", "manager", "staff"}):
    """
    FastAPI dependency that extracts and validates store context.
    Checks X-CP-Ctx header (forwardAuth) or decodes Bearer token.
    """
    def _dependency(
        request: Request,
        store_id: str = Path(...),
        x_cp_ctx: Optional[str] = Header(None),
        authorization: Optional[str] = Header(None),
    ) -> StoreContext:
        settings = get_settings()
        tenant_id = None
        user_id = None
        role = "staff"

        # 1. Try X-CP-Ctx header minted by Gateway
        if x_cp_ctx:
            parsed = verify_hmac_ctx(x_cp_ctx)
            user_id = parsed.get("user")
            role = parsed.get("role", "staff")
            tenant_id = parsed.get("tenant")
            ctx_store = parsed.get("store")

            if ctx_store and ctx_store != store_id:
                raise ForbiddenError("Access denied to requested store")

        # 2. Fallback to direct Bearer token (for dev/direct calls)
        elif authorization and authorization.startswith("Bearer "):
            raw_token = authorization.split(" ", 1)[1].strip()
            try:
                payload = jwt.decode(raw_token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
                user_id = payload.get("sub")
            except Exception:
                raise UnauthorizedError("Invalid bearer token")
        else:
            raise UnauthorizedError("Missing authorization context")

        # 3. Lookup store details from identity.v_store_profile (or fallback)
        store_data = {}
        with system_transaction() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT id, tenant_id, name, slug, settings, status
                    FROM identity.v_store_profile
                    WHERE id = %s;
                    """,
                    (store_id,),
                )
                store_row = cur.fetchone()
                if not store_row:
                    raise NotFoundError("Store not found")

                store_data = dict(store_row)
                store_data["timezone"] = (store_data.get("settings") or {}).get("timezone") or "Asia/Kolkata"
                store_data["is_active"] = store_data.get("status") in ("live", "active")
                tenant_id = tenant_id or store_data.get("tenant_id")

                # If role was not established via forwardAuth, lookup membership
                if not x_cp_ctx and user_id:
                    cur.execute(
                        """
                        SELECT role FROM identity.memberships
                        WHERE user_id = %s AND (store_id = %s OR (store_id IS NULL AND tenant_id = %s));
                        """,
                        (user_id, store_id, tenant_id),
                    )
                    m = cur.fetchone()
                    if m:
                        role = m["role"]
                    else:
                        cur.execute("SELECT is_platform_admin FROM identity.users WHERE id = %s;", (user_id,))
                        u = cur.fetchone()
                        if u and u.get("is_platform_admin"):
                            role = "owner"
                        else:
                            raise ForbiddenError("No membership for this store")

        if allowed_roles and role not in allowed_roles:
            raise ForbiddenError(f"Insufficient permissions. Required one of: {allowed_roles}")

        return StoreContext(
            store_id=store_id,
            tenant_id=tenant_id,
            user_id=user_id,
            role=role,
            store=store_data,
        )

    return _dependency
