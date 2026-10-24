from abc import ABC, abstractmethod
from datetime import datetime, timedelta, timezone
import logging
from typing import Any, Dict, List, Optional, Set
import bcrypt
import jwt
from fastapi import Depends, Header, HTTPException, Path, Security
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel

from backend.core.config import get_settings
from backend.core.db import transaction
from backend.core.errors import ForbiddenError, NotFoundError, UnauthorizedError

logger = logging.getLogger("cartpilot.auth")
security_bearer = HTTPBearer(auto_error=False)


# ---------------------------------------------------------------------------
# Models & Contexts
# ---------------------------------------------------------------------------

class StaffContext(BaseModel):
    user_id: str
    email: Optional[str] = None
    phone: Optional[str] = None
    name: str
    is_platform_admin: bool = False
    memberships: List[Dict[str, Any]] = []
    token_version: int = 0
    must_change_password: bool = False


class CustomerContext(BaseModel):
    customer_id: str
    phone: str
    name: Optional[str] = None
    email: Optional[str] = None
    default_address: Optional[Dict[str, Any]] = None


class StoreContext(BaseModel):
    store_id: str
    tenant_id: str
    store: Dict[str, Any]
    user_id: str
    role: str  # 'owner' | 'manager' | 'staff'
    user_name: Optional[str] = None


# ---------------------------------------------------------------------------
# Password Hashing
# ---------------------------------------------------------------------------

def hash_password(password: str) -> str:
    """Hashes a plaintext password using bcrypt."""
    salt = bcrypt.gensalt(rounds=12)
    return bcrypt.hashpw(password.encode("utf-8"), salt).decode("utf-8")


def verify_password(plain_password: str, hashed_password: str) -> bool:
    """Verifies a plaintext password against a bcrypt hash."""
    if not hashed_password:
        return False
    try:
        return bcrypt.checkpw(plain_password.encode("utf-8"), hashed_password.encode("utf-8"))
    except Exception:
        return False


# ---------------------------------------------------------------------------
# JWT Tokens
# ---------------------------------------------------------------------------

def create_access_token(
    subject: str,
    kind: str,
    expires_delta_hours: Optional[int] = None,
    token_version: Optional[int] = None,
) -> str:
    """
    Issues a signed JWT access token.
    kind is 'staff' or 'customer'.
    """
    settings = get_settings()
    ttl = expires_delta_hours if expires_delta_hours is not None else settings.jwt_ttl_hours
    expire = datetime.now(timezone.utc) + timedelta(hours=ttl)
    payload: Dict[str, Any] = {
        "sub": subject,
        "kind": kind,
        "iat": datetime.now(timezone.utc),
        "exp": expire,
    }
    if token_version is not None:
        payload["tv"] = token_version
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def decode_access_token(token: str) -> Dict[str, Any]:
    """Decodes and validates a JWT access token."""
    settings = get_settings()
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
        return payload
    except jwt.ExpiredSignatureError:
        raise UnauthorizedError("Token has expired", code="TOKEN_EXPIRED")
    except jwt.InvalidTokenError:
        raise UnauthorizedError("Invalid token signature or format", code="INVALID_TOKEN")


# ---------------------------------------------------------------------------
# SMS Sender Interface
# ---------------------------------------------------------------------------

class SmsSender(ABC):
    @abstractmethod
    def send_otp(self, phone: str, code: str) -> bool:
        pass


class LogSmsSender(SmsSender):
    def send_otp(self, phone: str, code: str) -> bool:
        logger.info(f"📱 [DEV SMS] Sent OTP code {code} to phone {phone}")
        print(f"📱 [DEV SMS] Sent OTP code {code} to phone {phone}")
        return True


_sms_sender: SmsSender = LogSmsSender()


def get_sms_sender() -> SmsSender:
    return _sms_sender


def set_sms_sender(sender: SmsSender) -> None:
    global _sms_sender
    _sms_sender = sender


# ---------------------------------------------------------------------------
# FastAPI Auth Dependencies
# ---------------------------------------------------------------------------

def get_token_from_credentials(
    credentials: Optional[HTTPAuthorizationCredentials] = Security(security_bearer),
) -> str:
    if not credentials or not credentials.credentials:
        raise UnauthorizedError("Missing authorization bearer token", code="MISSING_TOKEN")
    return credentials.credentials


def current_staff(token: str = Depends(get_token_from_credentials)) -> StaffContext:
    """
    FastAPI dependency: authenticates staff/owner users.
    Loads active memberships per request for instant revocation check.
    """
    payload = decode_access_token(token)
    if payload.get("kind") != "staff":
        raise UnauthorizedError("Invalid token type for staff endpoint", code="INVALID_TOKEN_TYPE")

    user_id = payload.get("sub")
    if not user_id:
        raise UnauthorizedError("Token missing subject identifier", code="INVALID_TOKEN")

    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, email, phone, name, is_platform_admin,
                       COALESCE(token_version, 0) AS token_version,
                       COALESCE(must_change_password, false) AS must_change_password
                FROM users WHERE id = %s;
                """,
                (user_id,),
            )
            user_row = cur.fetchone()
            if not user_row:
                raise UnauthorizedError("User does not exist or has been deleted", code="USER_NOT_FOUND")

            # Invalidate session if token_version has been incremented
            token_tv = payload.get("tv")
            db_tv = user_row["token_version"]
            if token_tv is not None and token_tv != db_tv:
                raise UnauthorizedError("Session has expired. Please log in again.", code="SESSION_REVOKED")

            cur.execute(
                """
                SELECT tenant_id, store_id, role
                FROM memberships WHERE user_id = %s;
                """,
                (user_id,),
            )
            memberships = [dict(r) for r in cur.fetchall()]

    return StaffContext(
        user_id=user_row["id"],
        email=user_row["email"],
        phone=user_row["phone"],
        name=user_row["name"],
        is_platform_admin=bool(user_row["is_platform_admin"]),
        memberships=memberships,
        token_version=user_row["token_version"],
        must_change_password=bool(user_row["must_change_password"]),
    )


def current_customer(token: str = Depends(get_token_from_credentials)) -> CustomerContext:
    """
    FastAPI dependency: authenticates customer users via phone OTP JWT.
    """
    payload = decode_access_token(token)
    if payload.get("kind") != "customer":
        raise UnauthorizedError("Invalid token type for customer endpoint", code="INVALID_TOKEN_TYPE")

    customer_id = payload.get("sub")
    if not customer_id:
        raise UnauthorizedError("Token missing customer identifier", code="INVALID_TOKEN")

    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, phone, name, email, default_address
                FROM customers WHERE id = %s;
                """,
                (customer_id,),
            )
            cust_row = cur.fetchone()
            if not cust_row:
                raise UnauthorizedError("Customer profile not found", code="CUSTOMER_NOT_FOUND")

    return CustomerContext(
        customer_id=cust_row["id"],
        phone=cust_row["phone"],
        name=cust_row["name"],
        email=cust_row["email"],
        default_address=cust_row["default_address"],
    )


def require_platform_admin(staff: StaffContext = Depends(current_staff)) -> StaffContext:
    """
    FastAPI dependency: requires platform admin privileges.
    """
    if not staff.is_platform_admin:
        raise ForbiddenError("Platform administrator privilege required", code="PLATFORM_ADMIN_REQUIRED")
    return staff


def require_store_access(roles: Optional[Set[str]] = None):
    """
    FastAPI dependency factory: verifies staff has required role for the store in the path.
    404 (not 403) if user has no membership for that store's tenant (never leak store existence).
    """
    allowed_roles = roles if roles is not None else {"owner", "manager", "staff"}

    def dependency(
        store_id: str = Path(...),
        staff: StaffContext = Depends(current_staff),
    ) -> StoreContext:
        if staff.must_change_password:
            raise HTTPException(
                status_code=403,
                detail={"code": "PASSWORD_CHANGE_REQUIRED", "message": "Password change required before accessing the system."},
            )

        with transaction(bypass_rls=True) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT id, tenant_id, slug, name, status, settings
                    FROM stores WHERE id = %s;
                    """,
                    (store_id,),
                )
                store = cur.fetchone()

        if not store:
            raise NotFoundError("Store not found", code="STORE_NOT_FOUND")

        tenant_id = store["tenant_id"]

        # Check staff memberships
        # An applicable membership matches tenant_id, and store_id is either NULL (all stores) or matches store_id
        matched_roles = [
            m["role"]
            for m in staff.memberships
            if m["tenant_id"] == tenant_id and (m["store_id"] is None or m["store_id"] == store_id)
        ]

        if not matched_roles and not staff.is_platform_admin:
            # Must return 404 to avoid leaking existence (Invariant I6)
            raise NotFoundError("Store not found", code="STORE_NOT_FOUND")

        # Determine effective role
        role_priority = {"owner": 3, "manager": 2, "staff": 1}
        effective_role = "staff"
        if staff.is_platform_admin:
            effective_role = "owner"
        elif matched_roles:
            effective_role = max(matched_roles, key=lambda r: role_priority.get(r, 0))

        if effective_role not in allowed_roles:
            raise ForbiddenError(
                f"Insufficient role '{effective_role}' for this operation. Required: {allowed_roles}",
                code="INSUFFICIENT_ROLE",
            )

        return StoreContext(
            store_id=store["id"],
            tenant_id=tenant_id,
            store=dict(store),
            user_id=staff.user_id,
            role=effective_role,
            user_name=staff.name,
        )

    return dependency
