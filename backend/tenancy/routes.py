import json
import secrets
import string
import re
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel, EmailStr, Field, field_validator

from backend.core.auth import (
    StaffContext,
    StoreContext,
    current_staff,
    hash_password,
    require_platform_admin,
    require_store_access,
)
from backend.core.activity import log_activity
from backend.core.db import system_transaction, transaction
from backend.core.errors import ConflictError, ForbiddenError, NotFoundError, PlatformError
from backend.core.ids import new_id
from backend.core.outbox import emit

router = APIRouter(tags=["Stores & Tenancy"])


class UpdateMemberRoleRequest(BaseModel):
    role: str = Field(..., pattern=r"^(owner|manager|staff)$")


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class CreateStoreRequest(BaseModel):
    tenant_id: Optional[str] = None
    name: str = Field(..., min_length=2)
    phone: str = Field(..., pattern=r"^\+?[0-9]{10,14}$")
    address_line: str
    city: str
    state: str
    pincode: str
    lat: Optional[float] = None
    lng: Optional[float] = None
    fulfillment_modes: List[str] = Field(default=["pickup"])
    delivery_radius_km: Optional[float] = None
    delivery_fee_paise: Optional[int] = None
    min_order_paise: Optional[int] = 0
    opening_hours: Dict[str, Any] = Field(default_factory=dict)
    settings: Dict[str, Any] = Field(default_factory=dict)

    @field_validator("phone", mode="before")
    @classmethod
    def clean_phone(cls, v):
        if isinstance(v, str):
            return re.sub(r"[\s\-\(\)]", "", v.strip())
        return v


class UpdateStoreRequest(BaseModel):
    name: Optional[str] = None
    phone: Optional[str] = None
    address_line: Optional[str] = None
    city: Optional[str] = None
    state: Optional[str] = None
    pincode: Optional[str] = None
    lat: Optional[float] = None
    lng: Optional[float] = None
    opening_hours: Optional[Dict[str, Any]] = None
    fulfillment_modes: Optional[List[str]] = None
    delivery_radius_km: Optional[float] = None
    delivery_fee_paise: Optional[int] = None
    min_order_paise: Optional[int] = None
    settings: Optional[Dict[str, Any]] = None


class AddMemberRequest(BaseModel):
    email: EmailStr
    name: str
    phone: Optional[str] = None
    role: str = Field(..., pattern=r"^(manager|staff)$")
    temporary_password: Optional[str] = Field(None, min_length=8)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def slugify(text: str) -> str:
    text = text.lower().strip()
    text = re.sub(r"[^\w\s-]", "", text)
    text = re.sub(r"[\s_-]+", "-", text)
    return text.strip("-")


def generate_unique_slug(conn, base_slug: str) -> str:
    slug = base_slug
    counter = 1
    with conn.cursor() as cur:
        while True:
            cur.execute("SELECT id FROM stores WHERE slug = %s;", (slug,))
            if not cur.fetchone():
                return slug
            counter += 1
            slug = f"{base_slug}-{counter}"


# ---------------------------------------------------------------------------
# Store Endpoints
# ---------------------------------------------------------------------------

@router.post("/api/stores")
def create_store(req: CreateStoreRequest, staff: StaffContext = Depends(current_staff)):
    """
    Creates a new draft store.
    Staff must be an owner of the specified tenant (or user's active tenant if not specified).
    Slug is automatically generated from name + city and made unique.
    """
    # Identify tenant
    target_tenant_id = req.tenant_id
    if not target_tenant_id:
        # Default to first tenant where user is owner
        owner_tenants = [m["tenant_id"] for m in staff.memberships if m["role"] == "owner"]
        if not owner_tenants and not staff.is_platform_admin:
            raise ForbiddenError("User is not an owner of any business tenant", code="NOT_AN_OWNER")
        target_tenant_id = owner_tenants[0] if owner_tenants else None

    # Verify ownership
    is_owner = any(
        m["tenant_id"] == target_tenant_id and m["role"] == "owner" for m in staff.memberships
    ) or staff.is_platform_admin
    if not is_owner:
        raise ForbiddenError("Only tenant owners can create stores", code="OWNER_REQUIRED")

    store_id = new_id("sto")
    base_slug = slugify(f"{req.name}-{req.city}")

    default_settings = {
        "ask_ai_enabled": True,
        "default_online_buffer": 1,
        "few_left_threshold": 5,
        "hide_out_of_stock_online": False,
        "auto_list_on_import": True,
        "payment_ttl_minutes": 15,
        "reserve_hold_minutes": 120,
        "allow_restricted_categories": False,
    }
    merged_settings = {**default_settings, **req.settings}

    with transaction(tenant_id=target_tenant_id) as conn:
        slug = generate_unique_slug(conn, base_slug)
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO stores (
                    id, tenant_id, slug, name, phone, address_line, city, state, pincode,
                    lat, lng, opening_hours, fulfillment_modes, delivery_radius_km,
                    delivery_fee_paise, min_order_paise, status, settings
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'draft', %s)
                RETURNING *;
                """,
                (
                    store_id,
                    target_tenant_id,
                    slug,
                    req.name,
                    req.phone,
                    req.address_line,
                    req.city,
                    req.state,
                    req.pincode,
                    req.lat,
                    req.lng,
                    json.dumps(dict(req.opening_hours)),
                    json.dumps(list(req.fulfillment_modes)),
                    req.delivery_radius_km,
                    req.delivery_fee_paise,
                    req.min_order_paise,
                    json.dumps(merged_settings),
                ),
            )
            store = cur.fetchone()

            # Initialize chain head for store movements
            cur.execute(
                """
                INSERT INTO store_chain_heads (store_id, tenant_id, last_hash, last_movement_id)
                VALUES (%s, %s, %s, NULL)
                ON CONFLICT (store_id) DO NOTHING;
                """,
                (store_id, target_tenant_id, "0" * 64),
            )

    return {"message": "Store created successfully", "store": dict(store)}


@router.get("/api/stores/{store_id}")
def get_store(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Get store details. Accessible by staff, manager, or owner.
    """
    return {"store": store_ctx.store}


@router.patch("/api/stores/{store_id}")
def update_store(
    req: UpdateStoreRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Updates store configuration, address, hours, fulfillment modes, or settings.
    Requires manager or owner role.
    """
    fields = []
    values = []

    for key, val in req.dict(exclude_unset=True).items():
        if key == "settings":
            _validate_store_settings(val)
            current_settings = store_ctx.store.get("settings") or {}
            merged = {**current_settings, **val}
            fields.append("settings = %s")
            values.append(merged)
        elif key in ("opening_hours", "fulfillment_modes"):
            fields.append(f"{key} = %s")
            values.append(val)
        else:
            fields.append(f"{key} = %s")
            values.append(val)

    if not fields:
        return {"store": store_ctx.store}

    fields.append("updated_at = now()")
    values.append(store_id)

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            set_clause = ", ".join(fields)
            query = f"UPDATE stores SET {set_clause} WHERE id = %s RETURNING *;"
            # Format JSON types properly
            formatted_vals = []
            for v in values[:-1]:
                if isinstance(v, (dict, list)):
                    formatted_vals.append(json.dumps(v))
                else:
                    formatted_vals.append(v)
            formatted_vals.append(values[-1])

            cur.execute(query, tuple(formatted_vals))
            updated = cur.fetchone()

        emit(conn, "store", store_id, "store.changed", {"store_id": store_id, "tenant_id": store_ctx.tenant_id})

    return {"message": "Store updated successfully", "store": dict(updated)}


@router.post("/api/stores/{store_id}/go-live")
def store_go_live(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner"})),
):
    """
    Validates readiness checklist and marks store live:
    - Coordinates (lat/lng) configured
    - Opening hours configured
    - At least one fulfillment mode configured
    - At least one product listed online
    Emits store.changed outbox event.
    """
    store = store_ctx.store

    # 1. Coordinates check
    if store.get("lat") is None or store.get("lng") is None:
        raise PlatformError("Store latitude and longitude must be pinned before going live", code="MISSING_LOCATION")

    # 2. Opening hours check
    hours = store.get("opening_hours")
    if not hours or not isinstance(hours, dict) or len(hours) == 0:
        raise PlatformError("Opening hours must be configured before going live", code="MISSING_HOURS")

    # 3. Fulfillment mode check
    modes = store.get("fulfillment_modes")
    if not modes or not isinstance(modes, list) or len(modes) == 0:
        raise PlatformError("At least one fulfillment mode must be enabled", code="MISSING_FULFILLMENT")

    # 4. Listed products check
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT COUNT(*) FROM store_products
                WHERE store_id = %s AND listed = true AND active = true;
                """,
                (store_id,),
            )
            listed_count = cur.fetchone()["count"]
            if listed_count == 0:
                raise PlatformError("At least one product must be listed before going live", code="NO_LISTED_PRODUCTS")

            cur.execute(
                """
                UPDATE stores
                SET status = 'live', updated_at = now()
                WHERE id = %s
                RETURNING *;
                """,
                (store_id,),
            )
            updated_store = cur.fetchone()

        emit(conn, "store", store_id, "store.changed", {"store_id": store_id, "status": "live"})

    return {"message": "Store is now live!", "store": dict(updated_store)}


@router.post("/api/stores/{store_id}/pause")
def pause_store(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner"})),
):
    """Pauses store marketplace listings."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute("UPDATE stores SET status = 'paused', updated_at = now() WHERE id = %s RETURNING *;", (store_id,))
            updated = cur.fetchone()
        emit(conn, "store", store_id, "store.changed", {"store_id": store_id, "status": "paused"})
    return {"message": "Store paused", "store": dict(updated)}


@router.post("/api/stores/{store_id}/resume")
def resume_store(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner"})),
):
    """Resumes paused store back to live."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute("UPDATE stores SET status = 'live', updated_at = now() WHERE id = %s RETURNING *;", (store_id,))
            updated = cur.fetchone()
        emit(conn, "store", store_id, "store.changed", {"store_id": store_id, "status": "live"})
    return {"message": "Store resumed", "store": dict(updated)}


_UPI_VPA_RE = re.compile(r"^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$")


def _validate_store_settings(settings: Dict[str, Any]) -> None:
    """Rejects settings that would break the counter or online stock rules."""
    vpa = settings.get("upi_vpa")
    if vpa not in (None, ""):
        if not isinstance(vpa, str) or not _UPI_VPA_RE.match(vpa.strip()):
            raise PlatformError(code="INVALID_UPI_ID", message="That doesn't look like a UPI ID. It should look like name@bank.")
        settings["upi_vpa"] = vpa.strip()
    for k in ("max_staff_discount_paise", "default_loose_buffer_g", "few_left_loose_g"):
        if k in settings and settings[k] is not None:
            if not isinstance(settings[k], int) or settings[k] < 0:
                raise PlatformError(code="INVALID_SETTING", message=f"{k} must be a whole number of 0 or more")

    if "online_paused" in settings and settings["online_paused"] is not None:
        if not isinstance(settings["online_paused"], bool):
            raise PlatformError(code="INVALID_SETTING", message="online_paused must be a boolean")
    if "online_paused_note" in settings and settings["online_paused_note"] is not None:
        if not isinstance(settings["online_paused_note"], str):
            raise PlatformError(code="INVALID_SETTING", message="online_paused_note must be text")

    whatsapp = settings.get("owner_whatsapp")
    if whatsapp not in (None, ""):
        clean = re.sub(r"[\s\-\+\(\)]", "", str(whatsapp))
        if len(clean) == 12 and clean.startswith("91"):
            clean = clean[2:]
        if not (len(clean) == 10 and clean.isdigit()):
            raise PlatformError(code="INVALID_WHATSAPP_NUMBER", message="Owner WhatsApp must be a 10-digit Indian mobile number.")
        settings["owner_whatsapp"] = clean

    if "evening_summary_hour" in settings and settings["evening_summary_hour"] is not None:
        h = settings["evening_summary_hour"]
        if not isinstance(h, int) or h < 0 or h > 23:
            raise PlatformError(code="INVALID_SETTING", message="evening_summary_hour must be between 0 and 23")

    if "void_alert_per_hour" in settings and settings["void_alert_per_hour"] is not None:
        v = settings["void_alert_per_hour"]
        if not isinstance(v, int) or v < 1:
            raise PlatformError(code="INVALID_SETTING", message="void_alert_per_hour must be at least 1")

    for bk in ("staff_can_see_money", "staff_can_return", "close_day_reminder"):
        if bk in settings and settings[bk] is not None:
            if not isinstance(settings[bk], bool):
                raise PlatformError(code="INVALID_SETTING", message=f"{bk} must be true or false")


@router.post("/api/stores/{store_id}/members")
def add_store_member(
    req: AddMemberRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner"})),
):
    """
    Invites a staff or manager to the store.
    If the user does not exist, creates the user account with a temporary password.
    Adds a store-scoped membership row.
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            # Check if user exists
            cur.execute("SELECT id FROM users WHERE email = %s;", (req.email.lower(),))
            user_row = cur.fetchone()
            temp_password_out = None
            if not user_row:
                user_id = new_id("usr")
                # Never a shared default password: use the owner's choice or a random one shown once.
                temp_password_out = req.temporary_password or secrets.token_urlsafe(9)
                pw_hash = hash_password(temp_password_out)
                cur.execute(
                    """
                    INSERT INTO users (id, email, phone, password_hash, name, is_platform_admin)
                    VALUES (%s, %s, %s, %s, %s, false)
                    RETURNING id;
                    """,
                    (user_id, req.email.lower(), req.phone, pw_hash, req.name),
                )
                user_id = cur.fetchone()["id"]
            else:
                user_id = user_row["id"]

            membership_id = new_id("mem")
            cur.execute(
                """
                INSERT INTO memberships (id, user_id, tenant_id, store_id, role)
                VALUES (%s, %s, %s, %s, %s)
                ON CONFLICT (user_id, tenant_id, store_id)
                DO UPDATE SET role = EXCLUDED.role, updated_at = now()
                RETURNING *;
                """,
                (membership_id, user_id, store_ctx.tenant_id, store_id, req.role),
            )
            membership = cur.fetchone()

    out = {"message": f"Member added as {req.role}", "membership": dict(membership)}
    if temp_password_out:
        out["temporary_password"] = temp_password_out  # shown once; share it privately with the new member
    return out


@router.get("/api/stores/{store_id}/members")
def list_store_members(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner"})),
):
    """People who can access this store: store-scoped members plus the business's tenant-wide owners."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT m.id, m.role, m.store_id, u.id AS user_id, u.name, u.email, u.phone
                FROM memberships m
                JOIN users u ON u.id = m.user_id
                WHERE m.tenant_id = %s AND (m.store_id = %s OR m.store_id IS NULL)
                ORDER BY (m.store_id IS NULL) DESC, m.role, u.name;
                """,
                (store_ctx.tenant_id, store_id),
            )
            rows = [dict(r) for r in cur.fetchall()]
    for r in rows:
        r["scope"] = "all_stores" if r["store_id"] is None else "this_store"
    return {"members": rows}


@router.patch("/api/stores/{store_id}/members/{membership_id}")
def update_store_member_role(
    req: UpdateMemberRoleRequest,
    store_id: str = Path(...),
    membership_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner"})),
):
    """
    Changes a member's role (owner only).
    Cannot change own role, and cannot demote the last owner.
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT m.id, m.user_id, m.role, u.name as user_name
                FROM memberships m
                JOIN users u ON u.id = m.user_id
                WHERE m.id = %s AND m.tenant_id = %s AND (m.store_id = %s OR m.store_id IS NULL);
                """,
                (membership_id, store_ctx.tenant_id, store_id),
            )
            member = cur.fetchone()
            if not member:
                raise NotFoundError("Member not found")

            target_user_id = member["user_id"]
            current_role = member["role"]
            user_name = member["user_name"]

            # Can't change own role
            if target_user_id == store_ctx.staff.user_id:
                raise PlatformError("You cannot change your own role", code="SELF_ROLE_CHANGE_FORBIDDEN")

            # Can't remove/demote last owner
            if current_role == "owner" and req.role != "owner":
                cur.execute(
                    "SELECT COUNT(*) FROM memberships WHERE tenant_id = %s AND role = 'owner';",
                    (store_ctx.tenant_id,),
                )
                owner_cnt = cur.fetchone()["count"]
                if owner_cnt <= 1:
                    raise PlatformError("Cannot demote the last owner of the business", code="LAST_OWNER_REQUIRED")

            cur.execute(
                """
                UPDATE memberships
                SET role = %s, updated_at = now()
                WHERE id = %s
                RETURNING *;
                """,
                (req.role, membership_id),
            )
            updated = cur.fetchone()

            log_activity(
                conn,
                store_ctx.staff,
                action="team_change",
                summary=f"{store_ctx.staff.user_name} changed {user_name}'s role to {req.role}",
                entity_type="membership",
                entity_id=membership_id,
            )

    return {"message": "Role updated successfully", "membership": dict(updated)}


@router.post("/api/stores/{store_id}/members/{membership_id}/reset-password")
def reset_member_password(
    store_id: str = Path(...),
    membership_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner"})),
):
    """
    Generates an 8-character temporary password, forces must_change_password=True,
    increments token_version (invalidating active sessions), and returns the temp password once.
    """
    chars = string.ascii_letters + string.digits
    temp_password = "".join(secrets.choice(chars) for _ in range(8))
    pw_hash = hash_password(temp_password)

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT m.id, m.user_id, u.name as user_name
                FROM memberships m
                JOIN users u ON u.id = m.user_id
                WHERE m.id = %s AND m.tenant_id = %s AND (m.store_id = %s OR m.store_id IS NULL);
                """,
                (membership_id, store_ctx.tenant_id, store_id),
            )
            member = cur.fetchone()
            if not member:
                raise NotFoundError("Member not found")

            target_user_id = member["user_id"]
            user_name = member["user_name"]

            cur.execute(
                """
                UPDATE users
                SET password_hash = %s,
                    must_change_password = true,
                    token_version = token_version + 1,
                    updated_at = now()
                WHERE id = %s;
                """,
                (pw_hash, target_user_id),
            )

            log_activity(
                conn,
                store_ctx.staff,
                action="staff_reset_password",
                summary=f"{store_ctx.staff.user_name} reset password for {user_name}",
                entity_type="user",
                entity_id=target_user_id,
            )

    return {
        "message": "Temporary password generated successfully",
        "temporary_password": temp_password,
    }


@router.post("/api/stores/{store_id}/members/{membership_id}/logout-all")
def logout_member_devices(
    store_id: str = Path(...),
    membership_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner"})),
):
    """
    Logs out all active sessions for a staff member by incrementing token_version.
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT m.id, m.user_id, u.name as user_name
                FROM memberships m
                JOIN users u ON u.id = m.user_id
                WHERE m.id = %s AND m.tenant_id = %s AND (m.store_id = %s OR m.store_id IS NULL);
                """,
                (membership_id, store_ctx.tenant_id, store_id),
            )
            member = cur.fetchone()
            if not member:
                raise NotFoundError("Member not found")

            cur.execute(
                "UPDATE users SET token_version = token_version + 1, updated_at = now() WHERE id = %s;",
                (member["user_id"],),
            )

            log_activity(
                conn,
                store_ctx.staff,
                action="team_change",
                summary=f"{store_ctx.staff.user_name} logged out all devices for {member['user_name']}",
                entity_type="user",
                entity_id=member["user_id"],
            )

    return {"message": "All devices logged out successfully"}


@router.delete("/api/stores/{store_id}/members/{membership_id}")
def remove_store_member(
    store_id: str = Path(...),
    membership_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner"})),
):
    """Removes a store-scoped manager/staff membership. Business-wide owners can't be removed here."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT m.id, m.user_id, u.name as user_name
                FROM memberships m
                JOIN users u ON u.id = m.user_id
                WHERE m.id = %s AND m.tenant_id = %s AND m.store_id = %s AND m.role <> 'owner';
                """,
                (membership_id, store_ctx.tenant_id, store_id),
            )
            member = cur.fetchone()
            if not member:
                raise NotFoundError("Member not found for this store")

            cur.execute(
                "DELETE FROM memberships WHERE id = %s;",
                (membership_id,),
            )
            # Invalidate tokens for removed user
            cur.execute(
                "UPDATE users SET token_version = token_version + 1, updated_at = now() WHERE id = %s;",
                (member["user_id"],),
            )

            log_activity(
                conn,
                store_ctx.staff,
                action="team_change",
                summary=f"{store_ctx.staff.user_name} removed {member['user_name']} from store",
                entity_type="membership",
                entity_id=membership_id,
            )

    return {"message": "Member removed"}


# ---------------------------------------------------------------------------
# Platform Admin Endpoints
# ---------------------------------------------------------------------------

@router.get("/api/platform/tenants")
def list_tenants_for_approval(
    status: Optional[str] = Query("pending"),
    admin: StaffContext = Depends(require_platform_admin),
):
    """Lists pending tenants awaiting platform verification (platform admin only)."""
    with system_transaction() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM tenants WHERE status = %s ORDER BY created_at DESC;", (status,))
            tenants = [dict(r) for r in cur.fetchall()]
    return {"tenants": tenants}


@router.post("/api/platform/tenants/{tenant_id}/approve")
def approve_tenant(
    tenant_id: str = Path(...),
    admin: StaffContext = Depends(require_platform_admin),
):
    """Approves a business tenant, transitioning status from pending to active."""
    with system_transaction() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE tenants SET status = 'active', updated_at = now() WHERE id = %s RETURNING *;",
                (tenant_id,),
            )
            tenant = cur.fetchone()
            if not tenant:
                raise NotFoundError("Tenant not found", code="TENANT_NOT_FOUND")

            cur.execute(
                """
                INSERT INTO sec.admin_audit (actor_id, action, tenant_id, details)
                VALUES (%s, 'approve_tenant', %s, %s::jsonb);
                """,
                (admin.user_id, tenant_id, json.dumps({"tenant_name": tenant.get("name")})),
            )
    return {"message": "Tenant approved", "tenant": dict(tenant)}
