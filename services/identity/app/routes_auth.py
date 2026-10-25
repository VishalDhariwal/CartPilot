from datetime import datetime, timedelta, timezone
import hashlib
import random
import secrets
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, EmailStr, Field

from cartpilot_common.errors import ConflictError, ForbiddenError, NotFoundError, PlatformError, UnauthorizedError
from cartpilot_common.ids import new_id
from cartpilot_common.outbox import emit
from app.auth import (
    CustomerContext,
    StaffContext,
    create_access_token,
    current_customer,
    current_staff,
    decode_access_token,
    get_db_connection,
    hash_password,
    verify_password,
)
from app.config import get_settings

router = APIRouter(prefix="/api/auth", tags=["Platform Authentication"])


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


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str = Field(..., min_length=8)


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

                # Emit tenant.created event to identity.outbox
                emit(
                    conn,
                    aggregate_type="tenant",
                    aggregate_id=tenant_id,
                    event_type="tenant.created",
                    payload={
                        "event_id": new_id("evt"),
                        "event_type": "tenant.created",
                        "event_version": 1,
                        "occurred_at": datetime.utcnow().isoformat() + "Z",
                        "tenant_id": tenant_id,
                        "key": tenant_id,
                        "business_name": biz_name,
                        "owner_user_id": user_id,
                    },
                    schema="identity",
                )
            except Exception as e:
                if "already exists" in str(e):
                    raise ConflictError("An account with this email already exists", code="EMAIL_ALREADY_EXISTS")
                raise
        conn.commit()

    token = create_access_token(subject=user_id, kind="staff")
    return AuthTokenResponse(
        token=token,
        user=dict(user_row),
        tenant=dict(tenant_row),
    )


@router.post("/login", response_model=AuthTokenResponse)
def staff_login(req: StaffLoginRequest):
    """
    Staff / Owner login with email and password.
    Returns staff JWT token.
    """
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, email, phone, password_hash, name, is_platform_admin,
                       token_version, must_change_password
                FROM auth.find_staff_by_email(%s);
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
def change_password(req: ChangePasswordRequest, staff: StaffContext = Depends(current_staff)):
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
    return {"message": "Password changed successfully", "token": token}


@router.post("/logout-all")
def logout_all_sessions(staff: StaffContext = Depends(current_staff)):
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
def request_otp(req: OtpRequest):
    """
    Generates and records phone OTP code for shopper login.
    """
    settings = get_settings()
    code = "123456" if settings.dev_otp_mode else f"{secrets.randbelow(900000) + 100000}"
    code_hash = hashlib.sha256(code.encode("utf-8")).hexdigest()
    expires_at = datetime.now(timezone.utc) + timedelta(minutes=10)

    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT auth.request_otp(%s, %s, %s) AS ok;",
                (req.phone, code_hash, expires_at),
            )
            res = cur.fetchone()
            if not res or not res["ok"]:
                raise HTTPException(status_code=429, detail={"code": "TOO_MANY_REQUESTS", "message": "Too many OTP requests. Try again later."})
        conn.commit()

    return {"message": "OTP sent successfully", "dev_code": code if settings.dev_otp_mode else None}


@router.post("/otp/verify", response_model=AuthTokenResponse)
def verify_otp(req: OtpVerifyRequest):
    """
    Verifies phone OTP and returns customer JWT token.
    """
    settings = get_settings()
    cust_id = new_id("cst")

    with get_db_connection() as conn:
        with conn.cursor() as cur:
            try:
                cur.execute(
                    """
                    SELECT id, phone, name, email, default_address
                    FROM auth.verify_otp(%s, %s, %s, %s);
                    """,
                    (req.phone, req.code, settings.dev_otp_mode, cust_id),
                )
                customer = cur.fetchone()
            except Exception as e:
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
    return AuthTokenResponse(token=token, customer=dict(customer))


@router.get("/me")
def get_me(staff: StaffContext = Depends(current_staff)):
    """
    Returns authenticated user profile, tenancy details, and store memberships.
    """
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT id, email, phone, name, is_platform_admin, must_change_password FROM identity.users WHERE id = %s;", (staff.user_id,))
            user_data = cur.fetchone()

            # Active memberships with store profiles
            cur.execute(
                """
                SELECT m.id AS membership_id, m.tenant_id, m.store_id, m.role,
                       s.name AS store_name, s.slug AS store_slug, s.status AS store_status,
                       t.name AS tenant_name, t.status AS tenant_status
                FROM identity.memberships m
                JOIN identity.tenants t ON t.id = m.tenant_id
                LEFT JOIN identity.stores s ON s.id = m.store_id
                WHERE m.user_id = %s;
                """,
                (staff.user_id,),
            )
            memberships = [dict(r) for r in cur.fetchall()]

    return {
        "user": dict(user_data),
        "memberships": memberships,
    }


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
