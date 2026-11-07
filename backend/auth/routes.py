from datetime import datetime, timedelta, timezone
import hashlib
import random
import secrets
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, EmailStr, Field

from backend.core.auth import (
    StaffContext,
    CustomerContext,
    current_staff,
    current_customer,
    create_access_token,
    decode_access_token,
    get_sms_sender,
    get_token_from_credentials,
    hash_password,
    verify_password,
)
from backend.core.config import get_settings
from backend.core.db import customer_transaction, system_transaction, transaction
from backend.core.errors import ConflictError, ForbiddenError, NotFoundError, PlatformError, UnauthorizedError
from backend.core.ids import new_id

router = APIRouter(prefix="/api/auth", tags=["Platform Authentication"])


# ---------------------------------------------------------------------------
# Request & Response Schemas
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


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@router.post("/signup", response_model=AuthTokenResponse)
def staff_signup(req: StaffSignupRequest):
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

    with transaction() as conn:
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

    token = create_access_token(subject=user_id, kind="staff")
    return AuthTokenResponse(
        token=token,
        user=dict(user_row),
        tenant=dict(tenant_row),
    )


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str = Field(..., min_length=8)


@router.post("/login", response_model=AuthTokenResponse)
def staff_login(req: StaffLoginRequest):
    """
    Staff / Owner login with email and password.
    Returns staff JWT token.
    """
    clean_email = req.email.strip().lower()
    clean_pw = req.password.strip()
    with transaction() as conn:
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
def change_password(
    req: ChangePasswordRequest,
    staff: StaffContext = Depends(current_staff),
):
    """
    User changes their own password. Clears must_change_password flag and updates token_version (Spec 13 §8).
    """
    with transaction(user_id=staff.user_id) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT password_hash, token_version FROM users WHERE id = %s;", (staff.user_id,))
            user = cur.fetchone()
            if not user or not verify_password(req.current_password, user["password_hash"]):
                raise UnauthorizedError("Current password is incorrect", code="INVALID_CREDENTIALS")

            new_hash = hash_password(req.new_password)
            new_tv = user["token_version"] + 1
            cur.execute(
                """
                UPDATE users
                SET password_hash = %s, must_change_password = false, token_version = %s, updated_at = now()
                WHERE id = %s;
                """,
                (new_hash, new_tv, staff.user_id),
            )

    new_token = create_access_token(subject=staff.user_id, kind="staff", token_version=new_tv)
    return {"message": "Password changed successfully", "token": new_token}


@router.post("/logout-all")
def logout_all_sessions(staff: StaffContext = Depends(current_staff)):
    """
    Invalidates all currently active JWT tokens for this staff member (Spec 13 §8).
    """
    with transaction(user_id=staff.user_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE users SET token_version = token_version + 1, updated_at = now() WHERE id = %s;",
                (staff.user_id,),
            )
    return {"message": "Logged out of all devices successfully"}


@router.post("/otp/request")
def request_customer_otp(req: OtpRequest):
    """
    Customer phone OTP generation.
    Enforces rate-limiting: max 5 requests per phone per hour.
    When bypass_customer_otp or otp_dev_mode is enabled, also verifies and issues
    the customer token immediately, bypassing manual OTP verification.
    """
    settings = get_settings()
    phone = req.phone.strip()
    code = "123456" if (settings.otp_dev_mode or settings.bypass_customer_otp) else f"{secrets.randbelow(900000) + 100000}"
    code_hash = hashlib.sha256(code.encode("utf-8")).hexdigest()
    expires_at = datetime.now(timezone.utc) + timedelta(minutes=10)

    token = None
    customer_row = None

    with transaction() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT auth.request_otp(%s, %s, %s) AS ok;", (phone, code_hash, expires_at))
            if not cur.fetchone()["ok"]:
                raise PlatformError(
                    code="RATE_LIMIT_EXCEEDED",
                    message="Too many OTP requests for this phone number. Please wait an hour.",
                    status_code=429,
                )

            if settings.bypass_customer_otp or settings.otp_dev_mode:
                customer_id = new_id("cus")
                cur.execute(
                    "SELECT * FROM auth.verify_otp(%s, %s, %s, %s);",
                    (phone, code, True, customer_id),
                )
                row = cur.fetchone()
                if row:
                    customer_row = dict(row)

    if customer_row:
        token = create_access_token(subject=customer_row["id"], kind="customer")

    get_sms_sender().send_otp(phone, code)
    return {
        "message": "OTP verified automatically (bypass active)" if (settings.bypass_customer_otp or settings.otp_dev_mode) else "OTP sent successfully",
        "phone": phone,
        "token": token,
        "customer": customer_row,
    }


@router.post("/otp/verify", response_model=AuthTokenResponse)
def verify_customer_otp(req: OtpVerifyRequest):
    """
    Verify customer OTP and issue customer JWT.
    Creates or retrieves the customer profile.
    If bypass_customer_otp or otp_dev_mode is enabled, accepts any code.
    """
    settings = get_settings()
    phone = req.phone.strip()
    code = req.code.strip() if req.code else "123456"
    bypass = settings.bypass_customer_otp or settings.otp_dev_mode

    customer_id = new_id("cus")

    with transaction() as conn:
        with conn.cursor() as cur:
            try:
                cur.execute(
                    "SELECT * FROM auth.verify_otp(%s, %s, %s, %s);",
                    (phone, code, bypass, customer_id),
                )
                customer_row = cur.fetchone()
            except Exception as e:
                if bypass:
                    cur.execute(
                        """
                        INSERT INTO identity.customers (id, phone)
                        VALUES (%s, %s)
                        ON CONFLICT (phone) DO UPDATE SET updated_at = now()
                        RETURNING id, phone, name, email, default_address;
                        """,
                        (customer_id, phone),
                    )
                    customer_row = cur.fetchone()
                else:
                    err_msg = str(e)
                    if "OTP_NOT_FOUND" in err_msg:
                        raise UnauthorizedError("No active OTP found. Please request a new code.", code="OTP_NOT_FOUND")
                    elif "MAX_ATTEMPTS_EXCEEDED" in err_msg:
                        raise UnauthorizedError("Maximum OTP attempts exceeded. Please request a new code.", code="MAX_ATTEMPTS_EXCEEDED")
                    elif "INVALID_OTP" in err_msg:
                        raise UnauthorizedError("Incorrect verification code", code="INVALID_OTP")
                    raise

    token = create_access_token(subject=customer_row["id"], kind="customer")
    return AuthTokenResponse(token=token, customer=dict(customer_row))


@router.post("/customer/login", response_model=AuthTokenResponse)
def customer_login(req: CustomerLoginRequest):
    """
    Direct buyer login with Mobile Number (ID) and Password.
    """
    phone = req.phone.strip()
    if not phone.startswith("+"):
        digits = "".join(filter(str.isdigit, phone))
        phone = f"+91{digits}" if len(digits) == 10 else f"+{digits}"

    cust_id = new_id("cst")
    pw_hash = hash_password(req.password)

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

            if customer:
                existing_hash = customer.get("password_hash")
                if existing_hash:
                    if not verify_password(req.password, existing_hash):
                        raise UnauthorizedError("Incorrect password. Please try again.", code="INVALID_CREDENTIALS")
                else:
                    cur.execute(
                        "UPDATE identity.customers SET password_hash = %s, updated_at = now() WHERE id = %s;",
                        (pw_hash, customer["id"]),
                    )

                if req.name and not customer.get("name"):
                    cur.execute(
                        "UPDATE identity.customers SET name = %s, updated_at = now() WHERE id = %s RETURNING id, phone, name, email, default_address;",
                        (req.name.strip(), customer["id"]),
                    )
                    customer = cur.fetchone() or customer
            else:
                cust_name = req.name.strip() if req.name else ""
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

    customer_info = {
        "id": customer["id"],
        "phone": customer["phone"],
        "name": customer.get("name") or "",
        "email": customer.get("email") or "",
        "default_address": customer.get("default_address"),
    }
    token = create_access_token(subject=customer["id"], kind="customer")
    return AuthTokenResponse(token=token, customer=customer_info)


@router.get("/me")
def get_current_user_profile(token: str = Depends(get_token_from_credentials)):
    """
    Returns current authenticated profile:
    - Staff: user info, memberships, and tenant/store list
    - Customer: customer profile and default address
    """
    payload = decode_access_token(token)
    kind = payload.get("kind")
    subject_id = payload.get("sub")

    if kind == "staff":
        with system_transaction() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT id, email, phone, name, is_platform_admin, must_change_password, created_at
                    FROM users WHERE id = %s;
                    """,
                    (subject_id,),
                )
                user = cur.fetchone()
                if not user:
                    raise NotFoundError("User not found")

                cur.execute(
                    """
                    SELECT m.id, m.tenant_id, m.store_id, m.role, t.name as tenant_name, s.name as store_name
                    FROM memberships m
                    JOIN tenants t ON t.id = m.tenant_id
                    LEFT JOIN stores s ON s.id = m.store_id
                    WHERE m.user_id = %s;
                    """,
                    (subject_id,),
                )
                memberships = [dict(r) for r in cur.fetchall()]

                # Stores this person can open, with their effective role in each
                # (a business-wide membership has store_id NULL and covers every store of that business).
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
                        FROM stores s JOIN tenants t ON t.id = s.tenant_id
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

                user_dict = dict(user)
                user_dict["must_change_password"] = bool(user.get("must_change_password", False))
                return {
                    "kind": "staff",
                    "user": user_dict,
                    "memberships": memberships,
                    "stores": stores,
                }

    elif kind == "customer":
        with customer_transaction(subject_id) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT id, phone, name, email, default_address, created_at
                    FROM customers WHERE id = %s;
                    """,
                    (subject_id,),
                )
                customer = cur.fetchone()
                if not customer:
                    raise NotFoundError("Customer not found")

                return {
                    "kind": "customer",
                    "customer": dict(customer),
                }

    else:
        raise UnauthorizedError("Unknown token kind")


@router.delete("/me")
def delete_customer_account(token: str = Depends(get_token_from_credentials)):
    """
    Anonymises customer profile after verifying no open orders exist (Spec 13 §10.4).
    """
    payload = decode_access_token(token)
    if payload.get("kind") != "customer":
        raise ForbiddenError("Only customer accounts can be deleted here")
    customer_id = payload.get("sub")
    if not customer_id:
        raise UnauthorizedError("Invalid token")

    with customer_transaction(customer_id) as conn:
        with conn.cursor() as cur:
            # Check for open orders
            cur.execute(
                """
                SELECT count(*) as open_count FROM orders
                WHERE customer_id = %s AND status NOT IN ('COMPLETED', 'CANCELLED', 'EXPIRED', 'VOIDED');
                """,
                (customer_id,),
            )
            row = cur.fetchone()
            if row and row["open_count"] > 0:
                raise PlatformError(
                    "Cannot delete account while you have active orders in progress",
                    code="ACTIVE_ORDERS_EXIST",
                )

            # Anonymise customer
            cur.execute(
                """
                UPDATE customers
                SET phone = CONCAT('deleted:', id), name = NULL, email = NULL, default_address = NULL, updated_at = now()
                WHERE id = %s;
                """,
                (customer_id,),
            )
            # Delete saved addresses
            cur.execute("DELETE FROM customer_addresses WHERE customer_id = %s;", (customer_id,))

    return {"message": "Account deleted successfully"}
