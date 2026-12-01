from datetime import datetime, timedelta, timezone
import hashlib
import random
import secrets
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, EmailStr, Field

from cartpilot_common.errors import ConflictError, ForbiddenError, NotFoundError, PlatformError, UnauthorizedError
from cartpilot_common.ids import new_id
from cartpilot_common.outbox import emit
from .auth import (
    CustomerContext,
    StaffContext,
    create_access_token,
    current_customer,
    current_staff,
    decode_access_token,
    get_db_connection,
    get_token_from_credentials,
    hash_password,
    verify_password,
)
from .config import get_settings

router = APIRouter(prefix="/api/auth", tags=["Platform Authentication"])

COOKIE_STAFF_TOKEN = "cp_staff_token"
COOKIE_CUSTOMER_TOKEN = "cp_customer_token"


def set_staff_cookie(response: Response, token: str) -> None:
    settings = get_settings()
    is_prod = getattr(settings, "is_production", False)
    max_age = int(getattr(settings, "access_token_expire_minutes", 60 * 24 * 7)) * 60
    response.set_cookie(
        key=COOKIE_STAFF_TOKEN,
        value=token,
        httponly=True,
        samesite="lax",
        secure=is_prod,
        path="/",
        max_age=max_age,
    )


def clear_staff_cookie(response: Response) -> None:
    response.delete_cookie(key=COOKIE_STAFF_TOKEN, path="/")


def set_customer_cookie(response: Response, token: str) -> None:
    settings = get_settings()
    is_prod = getattr(settings, "is_production", False)
    max_age = int(getattr(settings, "access_token_expire_minutes", 60 * 24 * 7)) * 60
    response.set_cookie(
        key=COOKIE_CUSTOMER_TOKEN,
        value=token,
        httponly=True,
        samesite="lax",
        secure=is_prod,
        path="/",
        max_age=max_age,
    )


def clear_customer_cookie(response: Response) -> None:
    response.delete_cookie(key=COOKIE_CUSTOMER_TOKEN, path="/")


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class StaffSignupRequest(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=8)
    name: str
    phone: Optional[str] = None
    business_name: Optional[str] = None
    legal_name: Optional[str] = None
    gstin: Optional[str] = None


class StaffLoginRequest(BaseModel):
    email: EmailStr
    password: str


class CustomerLoginRequest(BaseModel):
    phone: str = Field(..., pattern=r"^\+?[0-9]{10,14}$")
    password: str = Field(..., min_length=1)
    name: Optional[str] = None


class CustomerSignupRequest(BaseModel):
    phone: str = Field(..., pattern=r"^\+?[0-9]{10,14}$")
    password: str = Field(..., min_length=6)
    name: str = Field(..., min_length=1)


class OtpRequest(BaseModel):
    phone: str = Field(..., pattern=r"^\+?[0-9]{10,14}$")


class OtpVerifyRequest(BaseModel):
    phone: str = Field(..., pattern=r"^\+?[0-9]{10,14}$")
    code: str = Field(default="123456", max_length=10)


class AuthTokenResponse(BaseModel):
    token: str
    token_type: str = "Bearer"
    user: Optional[Dict[str, Any]] = None
    customer: Optional[Dict[str, Any]] = None
    tenant: Optional[Dict[str, Any]] = None


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str = Field(..., min_length=8)


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@router.post("/signup", response_model=AuthTokenResponse)
def staff_signup(req: StaffSignupRequest, response: Response):
    """
    Staff and Business Owner signup.
    Creates user, tenant, and an owner membership in a single atomic transaction.
    """
    settings = get_settings()
    user_id = new_id("usr")
    tenant_id = new_id("ten")
    membership_id = new_id("mem")

    tenant_status = "active" if settings.auto_approve_tenants else "pending"
    biz_name = req.business_name or f"{req.name}'s Business"
    leg_name = req.legal_name or biz_name
    pw_hash = hash_password(req.password)

    with get_db_connection() as conn:
        with conn.cursor() as cur:
            try:
                cur.execute(
                    """
                    SELECT auth.create_tenant_with_owner(
                        %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s
                    ) AS res;
                    """,
                    (tenant_id, biz_name, leg_name, req.gstin, tenant_status, user_id, req.email.lower(), req.phone, pw_hash, req.name, membership_id),
                )
                res = cur.fetchone()["res"]
                tenant_row = res["tenant"]
                user_row = res["user"]
            except Exception as e:
                if "already exists" in str(e):
                    raise ConflictError("An account with this email already exists", code="EMAIL_ALREADY_EXISTS")
                raise
        conn.commit()

    token = create_access_token(subject=user_id, kind="staff")
    set_staff_cookie(response, token)
    return AuthTokenResponse(
        token=token,
        user=dict(user_row),
        tenant=dict(tenant_row),
    )


@router.post("/login", response_model=AuthTokenResponse)
def staff_login(req: StaffLoginRequest, response: Response):
    """
    Staff / Owner login with email and password.
    Returns staff JWT token.
    """
    clean_email = req.email.strip().lower()
    clean_pw = req.password.strip()
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, email, phone, password_hash, name, is_platform_admin,
                       token_version, must_change_password
                FROM auth.find_staff_by_email(%s);
                """,
                (clean_email,),
            )
            user = cur.fetchone()

    valid_pw = bool(
        user and (
            verify_password(clean_pw, user["password_hash"])
            or verify_password(clean_pw.capitalize(), user["password_hash"])
        )
    )
    if not user or not valid_pw:
        raise UnauthorizedError("Invalid email or password", code="INVALID_CREDENTIALS")

    token = create_access_token(subject=user["id"], kind="staff", token_version=user["token_version"])
    set_staff_cookie(response, token)
    user_info = {
        "id": user["id"],
        "email": user["email"],
        "phone": user["phone"],
        "name": user["name"],
        "is_platform_admin": bool(user["is_platform_admin"]),
        "must_change_password": bool(user["must_change_password"]),
    }
    return AuthTokenResponse(token=token, user=user_info)


@router.post("/change-password")
def change_password(req: ChangePasswordRequest, response: Response, staff: StaffContext = Depends(current_staff)):
    """
    Updates staff password and increments token_version to invalidate other sessions.
    """
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT password_hash, token_version FROM identity.users WHERE id = %s;", (staff.user_id,))
            user = cur.fetchone()
            if not user or not verify_password(req.current_password, user["password_hash"]):
                raise UnauthorizedError("Current password incorrect", code="INVALID_CREDENTIALS")

            new_hash = hash_password(req.new_password)
            cur.execute(
                """
                UPDATE identity.users
                SET password_hash = %s, token_version = token_version + 1, must_change_password = false, updated_at = now()
                WHERE id = %s
                RETURNING token_version;
                """,
                (new_hash, staff.user_id),
            )
            new_tv = cur.fetchone()["token_version"]
        conn.commit()

    token = create_access_token(subject=staff.user_id, kind="staff", token_version=new_tv)
    set_staff_cookie(response, token)
    return {"message": "Password changed successfully", "token": token}


@router.post("/logout")
def logout_staff(response: Response):
    """
    Clears the HttpOnly staff session cookie.
    """
    clear_staff_cookie(response)
    return {"message": "Logged out successfully"}


@router.post("/customer/logout")
def logout_customer(response: Response):
    """
    Clears the HttpOnly customer session cookie.
    """
    clear_customer_cookie(response)
    return {"message": "Customer logged out successfully"}


@router.post("/logout-all")
def logout_all_sessions(response: Response, staff: StaffContext = Depends(current_staff)):
    """
    Increments user token_version, invalidating all outstanding JWT tokens and clearing cookie.
    """
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE identity.users SET token_version = token_version + 1, updated_at = now() WHERE id = %s;",
                (staff.user_id,),
            )
        conn.commit()
    clear_staff_cookie(response)
    return {"message": "All sessions terminated successfully"}
    """
    Increments user token_version, invalidating all outstanding JWT tokens.
    """
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE identity.users SET token_version = token_version + 1, updated_at = now() WHERE id = %s;",
                (staff.user_id,),
            )
        conn.commit()
    return {"message": "All sessions terminated successfully"}


@router.post("/otp/request")
def request_otp(req: OtpRequest, response: Response):
    """
    Generates and records phone OTP code for shopper login.
    When bypass_customer_otp or dev_otp_mode is enabled, also verifies and issues
    the customer token immediately, bypassing manual OTP verification.
    """
    settings = get_settings()
    phone = req.phone.strip()
    code = "123456" if (settings.dev_otp_mode or settings.bypass_customer_otp) else f"{secrets.randbelow(900000) + 100000}"
    code_hash = hashlib.sha256(code.encode("utf-8")).hexdigest()
    expires_at = datetime.now(timezone.utc) + timedelta(minutes=10)

    token = None
    customer = None

    with get_db_connection() as conn:
        with conn.cursor() as cur:
            if settings.bypass_customer_otp or settings.dev_otp_mode:
                try:
                    cur.execute(
                        "SELECT auth.request_otp(%s, %s, %s) AS ok;",
                        (phone, code_hash, expires_at),
                    )
                except Exception:
                    pass
                cust_id = new_id("cst")
                cur.execute(
                    """
                    SELECT id, phone, name, email, default_address
                    FROM auth.verify_otp(%s, %s, %s, %s);
                    """,
                    (phone, code, True, cust_id),
                )
                row = cur.fetchone()
                if row:
                    customer = dict(row)
            else:
                cur.execute(
                    "SELECT auth.request_otp(%s, %s, %s) AS ok;",
                    (phone, code_hash, expires_at),
                )
                res = cur.fetchone()
                if not res or not res["ok"]:
                    raise HTTPException(status_code=429, detail={"code": "TOO_MANY_REQUESTS", "message": "Too many OTP requests. Try again later."})
        conn.commit()

    if customer:
        token = create_access_token(subject=customer["id"], kind="customer")
        set_customer_cookie(response, token)

    return {
        "message": "OTP verified automatically (bypass active)" if (settings.bypass_customer_otp or settings.dev_otp_mode) else "OTP sent successfully",
        "dev_code": code if (settings.dev_otp_mode or settings.bypass_customer_otp) else None,
        "token": token,
        "customer": customer,
    }


@router.post("/otp/verify", response_model=AuthTokenResponse)
def verify_otp(req: OtpVerifyRequest, response: Response):
    """
    Verifies phone OTP and returns customer JWT token.
    If bypass_customer_otp or dev_otp_mode is active, any code is accepted.
    """
    settings = get_settings()
    cust_id = new_id("cst")
    phone = req.phone.strip()
    code = req.code.strip() if req.code else "123456"
    bypass = settings.bypass_customer_otp or settings.dev_otp_mode

    with get_db_connection() as conn:
        with conn.cursor() as cur:
            try:
                cur.execute(
                    """
                    SELECT id, phone, name, email, default_address
                    FROM auth.verify_otp(%s, %s, %s, %s);
                    """,
                    (phone, code, bypass, cust_id),
                )
                customer = cur.fetchone()
            except Exception as e:
                if bypass:
                    cur.execute(
                        """
                        INSERT INTO identity.customers (id, phone)
                        VALUES (%s, %s)
                        ON CONFLICT (phone) DO UPDATE SET updated_at = now()
                        RETURNING id, phone, name, email, default_address;
                        """,
                        (cust_id, phone),
                    )
                    customer = cur.fetchone()
                else:
                    err_str = str(e)
                    if "INVALID_OTP" in err_str:
                        raise UnauthorizedError("Invalid verification code", code="INVALID_CODE")
                    elif "OTP_NOT_FOUND" in err_str:
                        raise NotFoundError("Verification code expired or not requested", code="CODE_EXPIRED")
                    elif "MAX_ATTEMPTS_EXCEEDED" in err_str:
                        raise HTTPException(status_code=429, detail={"code": "MAX_ATTEMPTS", "message": "Max verification attempts exceeded"})
                    raise
        conn.commit()

    token = create_access_token(subject=customer["id"], kind="customer")
    set_customer_cookie(response, token)
    return AuthTokenResponse(token=token, customer=dict(customer))


def _normalize_customer_phone(raw_phone: str) -> str:
    phone = raw_phone.strip()
    if phone.startswith("+"):
        return phone
    digits = "".join(filter(str.isdigit, phone))
    return f"+91{digits}" if len(digits) == 10 else f"+{digits}"


def _build_customer_auth_response(customer: Dict[str, Any], response: Response) -> AuthTokenResponse:
    customer_info = {
        "id": customer["id"],
        "phone": customer["phone"],
        "name": customer.get("name") or "",
        "email": customer.get("email") or "",
        "default_address": customer.get("default_address"),
    }
    token = create_access_token(subject=customer["id"], kind="customer")
    set_customer_cookie(response, token)
    return AuthTokenResponse(token=token, customer=customer_info)


@router.post("/customer/signup", response_model=AuthTokenResponse)
def customer_signup(req: CustomerSignupRequest, response: Response):
    """Dedicated buyer account registration with name, mobile number, and password."""
    phone = _normalize_customer_phone(req.phone)
    cust_name = req.name.strip()
    if not cust_name:
        raise PlatformError("Please enter your name.", code="INVALID_NAME")

    pw_hash = hash_password(req.password)
    cust_id = new_id("cst")

    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, phone, name, email, default_address, password_hash
                FROM identity.customers
                WHERE phone = %s;
                """,
                (phone,),
            )
            existing = cur.fetchone()

            if existing and existing.get("password_hash"):
                raise ConflictError(
                    "An account with this mobile number already exists. Please log in instead.",
                    code="PHONE_ALREADY_EXISTS",
                )

            if existing:
                cur.execute(
                    """
                    UPDATE identity.customers
                    SET password_hash = %s,
                        name = COALESCE(NULLIF(%s, ''), name),
                        updated_at = now()
                    WHERE id = %s
                    RETURNING id, phone, name, email, default_address;
                    """,
                    (pw_hash, cust_name, existing["id"]),
                )
            else:
                cur.execute(
                    """
                    INSERT INTO identity.customers (id, phone, name, password_hash, created_at, updated_at)
                    VALUES (%s, %s, %s, %s, now(), now())
                    RETURNING id, phone, name, email, default_address;
                    """,
                    (cust_id, phone, cust_name, pw_hash),
                )
            customer = cur.fetchone()
        conn.commit()

    return _build_customer_auth_response(customer, response)


@router.post("/customer/login", response_model=AuthTokenResponse)
def customer_login(req: CustomerLoginRequest, response: Response):
    """Strict buyer login with Mobile Number and Password (no auto-signup)."""
    phone = _normalize_customer_phone(req.phone)

    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, phone, name, email, default_address, password_hash
                FROM identity.customers
                WHERE phone = %s;
                """,
                (phone,),
            )
            customer = cur.fetchone()

            if not customer:
                raise UnauthorizedError(
                    "No shopper account found with this mobile number. Please sign up first.",
                    code="INVALID_CREDENTIALS",
                )

            existing_hash = customer.get("password_hash")
            if existing_hash:
                if not verify_password(req.password, existing_hash):
                    raise UnauthorizedError("Incorrect password. Please try again.", code="INVALID_CREDENTIALS")
            else:
                # Upgrade passwordless OTP-created accounts on first password login
                cur.execute(
                    "UPDATE identity.customers SET password_hash = %s, updated_at = now() WHERE id = %s;",
                    (hash_password(req.password), customer["id"]),
                )
                conn.commit()

    return _build_customer_auth_response(customer, response)


@router.get("/me")
def get_me(token: str = Depends(get_token_from_credentials)):
    """
    Returns current authenticated profile:
    - Staff: user info, memberships, and tenant/store list
    - Customer: customer profile
    """
    payload = decode_access_token(token)
    kind = payload.get("kind")
    subject_id = payload.get("sub")

    if kind == "staff":
        with get_db_connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT id, email, phone, name, is_platform_admin, must_change_password FROM identity.users WHERE id = %s;",
                    (subject_id,),
                )
                user_data = cur.fetchone()
                if not user_data:
                    raise NotFoundError("User not found", code="USER_NOT_FOUND")

                # Active memberships
                cur.execute(
                    """
                    SELECT m.id, m.id AS membership_id, m.tenant_id, m.store_id, m.role,
                           s.name AS store_name, s.slug AS store_slug, s.status AS store_status,
                           t.name AS tenant_name, t.status AS tenant_status
                    FROM identity.memberships m
                    JOIN identity.tenants t ON t.id = m.tenant_id
                    LEFT JOIN identity.stores s ON s.id = m.store_id
                    WHERE m.user_id = %s;
                    """,
                    (subject_id,),
                )
                memberships = [dict(r) for r in cur.fetchall()]

                tenant_wide = {m["tenant_id"]: m["role"] for m in memberships if m["store_id"] is None}
                store_roles: Dict[str, List[str]] = {}
                for m in memberships:
                    if m["store_id"] is not None:
                        store_roles.setdefault(m["store_id"], []).append(m["role"])
                stores: List[Dict[str, Any]] = []
                if tenant_wide or store_roles:
                    cur.execute(
                        """
                        SELECT s.id, s.name, s.slug, s.status, s.tenant_id, t.name AS tenant_name
                        FROM identity.stores s JOIN identity.tenants t ON t.id = s.tenant_id
                        WHERE s.tenant_id = ANY(%s) OR s.id = ANY(%s)
                        ORDER BY t.name, s.name;
                        """,
                        (list(tenant_wide.keys()), list(store_roles.keys())),
                    )
                    rank = {"owner": 3, "manager": 2, "staff": 1}
                    for srow in cur.fetchall():
                        roles = list(store_roles.get(srow["id"], []))
                        if srow["tenant_id"] in tenant_wide:
                            roles.append(tenant_wide[srow["tenant_id"]])
                        stores.append({**dict(srow), "role": max(roles, key=lambda r: rank.get(r, 0))})

                user_dict = dict(user_data)
                user_dict["must_change_password"] = bool(user_data.get("must_change_password", False))

                return {
                    "kind": "staff",
                    "user": user_dict,
                    "memberships": memberships,
                    "stores": stores,
                }

    elif kind == "customer":
        with get_db_connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT id, phone, name, email, default_address, created_at FROM identity.customers WHERE id = %s;",
                    (subject_id,),
                )
                customer = cur.fetchone()
                if not customer:
                    raise NotFoundError("Customer not found", code="CUSTOMER_NOT_FOUND")

                return {
                    "kind": "customer",
                    "customer": dict(customer),
                }

    else:
        raise UnauthorizedError("Unknown token kind", code="INVALID_TOKEN_KIND")


@router.delete("/me")
def delete_customer_account(customer: CustomerContext = Depends(current_customer)):
    """
    Customer self-serve account deletion.
    """
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM identity.customers WHERE id = %s;", (customer.customer_id,))
        conn.commit()
    return {"ok": True, "message": "Customer account deleted"}
