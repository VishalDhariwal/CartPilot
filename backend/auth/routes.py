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
from backend.core.db import transaction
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


class OtpRequest(BaseModel):
    phone: str = Field(..., pattern=r"^\+?[0-9]{10,14}$")


class OtpVerifyRequest(BaseModel):
    phone: str = Field(..., pattern=r"^\+?[0-9]{10,14}$")
    code: str = Field(..., min_length=4, max_length=6)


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

    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            # Check for existing email
            cur.execute("SELECT id FROM users WHERE email = %s;", (req.email.lower(),))
            if cur.fetchone():
                raise ConflictError("An account with this email already exists", code="EMAIL_ALREADY_EXISTS")

            # Insert tenant
            cur.execute(
                """
                INSERT INTO tenants (id, name, legal_name, gstin, status)
                VALUES (%s, %s, %s, %s, %s)
                RETURNING id, name, legal_name, status, created_at;
                """,
                (tenant_id, biz_name, leg_name, req.gstin, tenant_status),
            )
            tenant_row = cur.fetchone()

            # Insert user
            cur.execute(
                """
                INSERT INTO users (id, email, phone, password_hash, name, is_platform_admin)
                VALUES (%s, %s, %s, %s, %s, %s)
                RETURNING id, email, phone, name, is_platform_admin, created_at;
                """,
                (user_id, req.email.lower(), req.phone, pw_hash, req.name, False),
            )
            user_row = cur.fetchone()

            # Insert owner membership (store_id NULL applies to all stores of the tenant)
            cur.execute(
                """
                INSERT INTO memberships (id, user_id, tenant_id, store_id, role)
                VALUES (%s, %s, %s, NULL, 'owner');
                """,
                (membership_id, user_id, tenant_id),
            )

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
    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, email, phone, password_hash, name, is_platform_admin,
                       COALESCE(token_version, 0) AS token_version,
                       COALESCE(must_change_password, false) AS must_change_password
                FROM users WHERE email = %s;
                """,
                (req.email.lower(),),
            )
            user = cur.fetchone()

    if not user or not verify_password(req.password, user["password_hash"]):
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
    with transaction(bypass_rls=True) as conn:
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
    with transaction(bypass_rls=True) as conn:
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
    In OTP_DEV_MODE=true, generates '123456' and logs it.
    """
    settings = get_settings()
    phone = req.phone.strip()

    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            # Check rate limit (last 1 hour)
            cur.execute(
                """
                SELECT COUNT(*) FROM otp_codes
                WHERE phone = %s AND created_at > (now() - INTERVAL '1 hour');
                """,
                (phone,),
            )
            count = cur.fetchone()["count"]
            if count >= 5:
                raise PlatformError(
                    code="RATE_LIMIT_EXCEEDED",
                    message="Too many OTP requests for this phone number. Please wait an hour.",
                    status_code=429,
                )

            # Generate OTP code
            if settings.otp_dev_mode:
                code = "123456"
            else:
                code = f"{secrets.randbelow(900000) + 100000}"

            code_hash = hashlib.sha256(code.encode("utf-8")).hexdigest()
            expires_at = datetime.now(timezone.utc) + timedelta(minutes=10)

            cur.execute(
                """
                INSERT INTO otp_codes (phone, code_hash, expires_at, attempts)
                VALUES (%s, %s, %s, 0);
                """,
                (phone, code_hash, expires_at),
            )

    get_sms_sender().send_otp(phone, code)
    return {"message": "OTP sent successfully", "phone": phone}


@router.post("/otp/verify", response_model=AuthTokenResponse)
def verify_customer_otp(req: OtpVerifyRequest):
    """
    Verify customer OTP and issue customer JWT.
    Creates or retrieves the customer profile.
    Allows at most 5 verify attempts per code.
    """
    settings = get_settings()
    phone = req.phone.strip()
    code = req.code.strip()

    customer_id = new_id("cus")

    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            # In dev mode, '123456' is unconditionally accepted
            is_valid = False
            if settings.otp_dev_mode and code == "123456":
                is_valid = True
            else:
                # Find latest active unexpired OTP for this phone
                cur.execute(
                    """
                    SELECT phone, code_hash, expires_at, attempts, created_at
                    FROM otp_codes
                    WHERE phone = %s AND expires_at > now()
                    ORDER BY created_at DESC
                    LIMIT 1
                    FOR UPDATE;
                    """,
                    (phone,),
                )
                otp_row = cur.fetchone()
                if not otp_row:
                    raise UnauthorizedError("No active OTP found. Please request a new code.", code="OTP_NOT_FOUND")

                if otp_row["attempts"] >= 5:
                    raise UnauthorizedError("Maximum OTP attempts exceeded. Please request a new code.", code="MAX_ATTEMPTS_EXCEEDED")

                submitted_hash = hashlib.sha256(code.encode("utf-8")).hexdigest()
                if submitted_hash == otp_row["code_hash"]:
                    is_valid = True
                else:
                    cur.execute(
                        """
                        UPDATE otp_codes
                        SET attempts = attempts + 1
                        WHERE phone = %s AND created_at = %s;
                        """,
                        (phone, otp_row["created_at"]),
                    )

            if not is_valid:
                raise UnauthorizedError("Incorrect verification code", code="INVALID_OTP")

            # Upsert customer record
            cur.execute(
                """
                INSERT INTO customers (id, phone)
                VALUES (%s, %s)
                ON CONFLICT (phone) DO UPDATE SET updated_at = now()
                RETURNING id, phone, name, email, default_address;
                """,
                (customer_id, phone),
            )
            customer_row = cur.fetchone()

    token = create_access_token(subject=customer_row["id"], kind="customer")
    return AuthTokenResponse(token=token, customer=dict(customer_row))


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

    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            if kind == "staff":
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

    with transaction(bypass_rls=True) as conn:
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
