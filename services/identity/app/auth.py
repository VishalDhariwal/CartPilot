from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Set
import bcrypt
import jwt
import psycopg2
import psycopg2.extras
from fastapi import Depends, Header, HTTPException, Path, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from cartpilot_common.errors import ForbiddenError, NotFoundError, UnauthorizedError
from cartpilot_common.context import set_current_user_id, set_current_tenant_id, set_current_store_id
from .config import get_settings

security_scheme = HTTPBearer(auto_error=False)


@dataclass
class StaffContext:
    user_id: str
    email: str
    phone: Optional[str]
    name: str
    is_platform_admin: bool
    memberships: List[Dict[str, Any]]
    token_version: int
    must_change_password: bool = False


@dataclass
class CustomerContext:
    customer_id: str
    phone: str
    name: Optional[str]
    email: Optional[str]
    default_address: Optional[Dict[str, Any]]


def hash_password(password: str) -> str:
    salt = bcrypt.gensalt(rounds=12)
    return bcrypt.hashpw(password.encode("utf-8"), salt).decode("utf-8")


def verify_password(plain_password: str, hashed_password: str) -> bool:
    try:
        return bcrypt.checkpw(plain_password.encode("utf-8"), hashed_password.encode("utf-8"))
    except Exception:
        return False


def create_access_token(
    subject: str,
    kind: str = "staff",
    token_version: int = 0,
    expires_delta: Optional[timedelta] = None,
) -> str:
    settings = get_settings()
    now = datetime.now(timezone.utc)
    delta = expires_delta or timedelta(minutes=settings.access_token_expire_minutes)
    expire = now + delta

    payload = {
        "sub": str(subject),
        "kind": kind,
        "tv": int(token_version),
        "iat": int(now.timestamp()),
        "exp": int(expire.timestamp()),
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def decode_access_token(token: str) -> Dict[str, Any]:
    settings = get_settings()
    try:
        return jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
    except jwt.ExpiredSignatureError:
        raise UnauthorizedError("Token has expired", code="TOKEN_EXPIRED")
    except jwt.InvalidTokenError:
        raise UnauthorizedError("Invalid authentication token", code="INVALID_TOKEN")


COOKIE_STAFF_TOKEN = "cp_staff_token"
COOKIE_CUSTOMER_TOKEN = "cp_customer_token"


def get_staff_token(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(security_scheme),
) -> str:
    cookie_token = request.cookies.get(COOKIE_STAFF_TOKEN)
    if cookie_token:
        return cookie_token
    if credentials and credentials.credentials:
        return credentials.credentials
    raise UnauthorizedError("Missing staff authorization token", code="MISSING_TOKEN")


def get_customer_token(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(security_scheme),
) -> str:
    cookie_token = request.cookies.get(COOKIE_CUSTOMER_TOKEN)
    if cookie_token:
        return cookie_token
    if credentials and credentials.credentials:
        return credentials.credentials
    raise UnauthorizedError("Missing customer authorization token", code="MISSING_TOKEN")


def get_token_from_credentials(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(security_scheme),
) -> str:
    cookie_token = request.cookies.get(COOKIE_STAFF_TOKEN) or request.cookies.get(COOKIE_CUSTOMER_TOKEN)
    if cookie_token:
        return cookie_token
    if credentials and credentials.credentials:
        return credentials.credentials
    raise UnauthorizedError("Authorization header missing or invalid", code="MISSING_TOKEN")


def get_db_connection():
    settings = get_settings()
    return psycopg2.connect(settings.database_url, cursor_factory=psycopg2.extras.RealDictCursor)


def current_staff(token: str = Depends(get_staff_token)) -> StaffContext:
    payload = decode_access_token(token)
    if payload.get("kind") != "staff":
        raise UnauthorizedError("Invalid token type for staff endpoint", code="INVALID_TOKEN_TYPE")

    user_id = payload.get("sub")
    if not user_id:
        raise UnauthorizedError("Token missing user identifier", code="INVALID_TOKEN")

    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, email, phone, name, is_platform_admin,
                       COALESCE(token_version, 0) AS token_version,
                       COALESCE(must_change_password, false) AS must_change_password
                FROM identity.users WHERE id = %s;
                """,
                (user_id,),
            )
            user_row = cur.fetchone()
            if not user_row:
                raise UnauthorizedError("User not found or revoked", code="USER_NOT_FOUND")

            token_tv = payload.get("tv")
            db_tv = user_row["token_version"]
            if token_tv is not None and token_tv != db_tv:
                raise UnauthorizedError("Session has expired. Please log in again.", code="SESSION_REVOKED")

            cur.execute(
                """
                SELECT tenant_id, store_id, role
                FROM identity.memberships WHERE user_id = %s;
                """,
                (user_id,),
            )
            memberships = [dict(r) for r in cur.fetchall()]

    user_id_val = user_row["id"]
    set_current_user_id(user_id_val)
    return StaffContext(
        user_id=user_id_val,
        email=user_row["email"],
        phone=user_row["phone"],
        name=user_row["name"],
        is_platform_admin=bool(user_row["is_platform_admin"]),
        memberships=memberships,
        token_version=user_row["token_version"],
        must_change_password=bool(user_row["must_change_password"]),
    )


def current_customer(token: str = Depends(get_customer_token)) -> CustomerContext:
    payload = decode_access_token(token)
    if payload.get("kind") != "customer":
        raise UnauthorizedError("Invalid token type for customer endpoint", code="INVALID_TOKEN_TYPE")

    customer_id = payload.get("sub")
    if not customer_id:
        raise UnauthorizedError("Token missing customer identifier", code="INVALID_TOKEN")

    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, phone, name, email, default_address
                FROM identity.customers WHERE id = %s;
                """,
                (customer_id,),
            )
            cust_row = cur.fetchone()
            if not cust_row:
                raise UnauthorizedError("Customer profile not found", code="CUSTOMER_NOT_FOUND")

    customer_id_val = cust_row["id"]
    set_current_user_id(customer_id_val)
    return CustomerContext(
        customer_id=customer_id_val,
        phone=cust_row["phone"],
        name=cust_row["name"],
        email=cust_row["email"],
        default_address=cust_row["default_address"],
    )


def require_platform_admin(staff: StaffContext = Depends(current_staff)) -> StaffContext:
    if not staff.is_platform_admin:
        raise ForbiddenError("Platform administrator privilege required", code="PLATFORM_ADMIN_REQUIRED")
    return staff
