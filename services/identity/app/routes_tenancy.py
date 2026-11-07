import json
import re
import secrets
import string
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel, EmailStr, Field, field_validator

from cartpilot_common.errors import ConflictError, ForbiddenError, NotFoundError, PlatformError
from cartpilot_common.ids import new_id
from cartpilot_common.outbox import emit
from .auth import (
    StaffContext,
    current_staff,
    get_db_connection,
    hash_password,
    require_platform_admin,
)

router = APIRouter(tags=["Stores & Tenancy"])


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


class UpdateMemberRoleRequest(BaseModel):
    role: str = Field(..., pattern=r"^(owner|manager|staff)$")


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
            cur.execute("SELECT id FROM identity.stores WHERE slug = %s;", (slug,))
            if not cur.fetchone():
                return slug
            slug = f"{base_slug}-{counter}"
            counter += 1


_UPI_VPA_RE = re.compile(r"^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$")


def _validate_store_settings(settings: Dict[str, Any]) -> None:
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


def check_store_access(conn, user_id: str, store_id: str, is_admin: bool, allowed_roles: set) -> Dict[str, Any]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id, tenant_id, slug, name, status, settings, lat, lng, opening_hours, fulfillment_modes
            FROM identity.stores WHERE id = %s;
            """,
            (store_id,),
        )
        store = cur.fetchone()
        if not store:
            raise NotFoundError("Store not found", code="STORE_NOT_FOUND")

        if is_admin:
            return {"store": dict(store), "role": "owner"}

        cur.execute(
            """
            SELECT role FROM identity.memberships
            WHERE user_id = %s AND tenant_id = %s AND (store_id = %s OR store_id IS NULL);
            """,
            (user_id, store["tenant_id"], store_id),
        )
        roles = [r["role"] for r in cur.fetchall()]
        if not roles:
            raise NotFoundError("Store not found", code="STORE_NOT_FOUND")

        priority = {"owner": 3, "manager": 2, "staff": 1}
        effective_role = max(roles, key=lambda r: priority.get(r, 0))
        if effective_role not in allowed_roles:
            raise ForbiddenError(f"Insufficient permissions. Required: {allowed_roles}", code="INSUFFICIENT_ROLE")

        return {"store": dict(store), "role": effective_role}


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@router.post("/api/stores")
def create_store(req: CreateStoreRequest, staff: StaffContext = Depends(current_staff)):
    target_tenant_id = req.tenant_id
    if not target_tenant_id:
        owner_tenants = [m["tenant_id"] for m in staff.memberships if m["role"] == "owner"]
        if not owner_tenants and not staff.is_platform_admin:
            raise ForbiddenError("User is not an owner of any business tenant", code="NOT_AN_OWNER")
        target_tenant_id = owner_tenants[0] if owner_tenants else None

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

    with get_db_connection() as conn:
        slug = generate_unique_slug(conn, base_slug)
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO identity.stores (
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

            # Emit store.updated event to identity.outbox
            emit(
                conn,
                aggregate_type="store",
                aggregate_id=store_id,
                event_type="store.updated",
                payload={
                    "event_id": new_id("evt"),
                    "event_type": "store.updated",
                    "event_version": 1,
                    "occurred_at": store["created_at"].isoformat() if hasattr(store["created_at"], "isoformat") else str(store["created_at"]),
                    "tenant_id": target_tenant_id,
                    "store_id": store_id,
                    "key": store_id,
                    "name": req.name,
                    "slug": slug,
                    "status": "draft",
                },
                schema="identity",
            )
        conn.commit()

    return {"message": "Store created successfully", "store": dict(store)}


@router.get("/api/stores/{store_id}")
def get_store(store_id: str = Path(...), staff: StaffContext = Depends(current_staff)):
    with get_db_connection() as conn:
        access = check_store_access(conn, staff.user_id, store_id, staff.is_platform_admin, {"owner", "manager", "staff"})
        return {"store": access["store"]}


@router.patch("/api/stores/{store_id}")
def update_store(req: UpdateStoreRequest, store_id: str = Path(...), staff: StaffContext = Depends(current_staff)):
    fields = []
    values = []

    with get_db_connection() as conn:
        access = check_store_access(conn, staff.user_id, store_id, staff.is_platform_admin, {"owner", "manager"})
        current_store = access["store"]

        for key, val in req.dict(exclude_unset=True).items():
            if key == "settings":
                _validate_store_settings(val)
                current_settings = current_store.get("settings") or {}
                merged = {**current_settings, **val}
                fields.append("settings = %s")
                values.append(json.dumps(merged))
            elif key in ("opening_hours", "fulfillment_modes"):
                fields.append(f"{key} = %s")
                values.append(json.dumps(val))
            else:
                fields.append(f"{key} = %s")
                values.append(val)

        if not fields:
            return {"store": current_store}

        fields.append("updated_at = now()")
        values.append(store_id)

        with conn.cursor() as cur:
            set_clause = ", ".join(fields)
            query = f"UPDATE identity.stores SET {set_clause} WHERE id = %s RETURNING *;"
            cur.execute(query, tuple(values))
            updated = cur.fetchone()

            # Emit store.updated event to identity.outbox
            emit(
                conn,
                aggregate_type="store",
                aggregate_id=store_id,
                event_type="store.updated",
                payload={
                    "event_id": new_id("evt"),
                    "event_type": "store.updated",
                    "event_version": 1,
                    "occurred_at": updated["updated_at"].isoformat() if hasattr(updated["updated_at"], "isoformat") else str(updated["updated_at"]),
                    "tenant_id": updated["tenant_id"],
                    "store_id": store_id,
                    "key": store_id,
                    "name": updated["name"],
                    "slug": updated["slug"],
                    "status": updated["status"],
                },
                schema="identity",
            )
        conn.commit()

    return {"message": "Store updated successfully", "store": dict(updated)}


@router.post("/api/stores/{store_id}/go-live")
def store_go_live(store_id: str = Path(...), staff: StaffContext = Depends(current_staff)):
    with get_db_connection() as conn:
        access = check_store_access(conn, staff.user_id, store_id, staff.is_platform_admin, {"owner"})
        store = access["store"]

        if store.get("lat") is None or store.get("lng") is None:
            raise PlatformError("Store latitude and longitude must be pinned before going live", code="MISSING_LOCATION")

        hours = store.get("opening_hours")
        if not hours or not isinstance(hours, dict) or len(hours) == 0:
            raise PlatformError("Opening hours must be configured before going live", code="MISSING_HOURS")

        modes = store.get("fulfillment_modes")
        if not modes or not isinstance(modes, list) or len(modes) == 0:
            raise PlatformError("At least one fulfillment mode must be enabled", code="MISSING_FULFILLMENT")

        with conn.cursor() as cur:
            # Check listed count via published view core.v_store_listed_count (Spec 16 §1.3 Invariant 3)
            cur.execute("SELECT count FROM core.v_store_listed_count WHERE store_id = %s;", (store_id,))
            row = cur.fetchone()
            listed_count = row["count"] if row else 0
            if listed_count == 0:
                raise PlatformError("At least one product must be listed before going live", code="NO_LISTED_PRODUCTS")

            cur.execute("UPDATE identity.stores SET status = 'live', updated_at = now() WHERE id = %s RETURNING *;", (store_id,))
            updated_store = cur.fetchone()

            # Emit store.status_changed event to identity.outbox
            emit(
                conn,
                aggregate_type="store",
                aggregate_id=store_id,
                event_type="store.status_changed",
                payload={
                    "event_id": new_id("evt"),
                    "event_type": "store.status_changed",
                    "event_version": 1,
                    "occurred_at": updated_store["updated_at"].isoformat() if hasattr(updated_store["updated_at"], "isoformat") else str(updated_store["updated_at"]),
                    "tenant_id": updated_store["tenant_id"],
                    "store_id": store_id,
                    "key": store_id,
                    "status": "live",
                },
                schema="identity",
            )
        conn.commit()

    return {"message": "Store is now live!", "store": dict(updated_store)}


@router.post("/api/stores/{store_id}/pause")
def pause_store(store_id: str = Path(...), staff: StaffContext = Depends(current_staff)):
    with get_db_connection() as conn:
        access = check_store_access(conn, staff.user_id, store_id, staff.is_platform_admin, {"owner"})
        with conn.cursor() as cur:
            cur.execute("UPDATE identity.stores SET status = 'paused', updated_at = now() WHERE id = %s RETURNING *;", (store_id,))
            updated = cur.fetchone()
            emit(
                conn,
                aggregate_type="store",
                aggregate_id=store_id,
                event_type="store.status_changed",
                payload={
                    "event_id": new_id("evt"),
                    "event_type": "store.status_changed",
                    "event_version": 1,
                    "occurred_at": updated["updated_at"].isoformat() if hasattr(updated["updated_at"], "isoformat") else str(updated["updated_at"]),
                    "tenant_id": updated["tenant_id"],
                    "store_id": store_id,
                    "key": store_id,
                    "status": "paused",
                },
                schema="identity",
            )
        conn.commit()
    return {"message": "Store paused", "store": dict(updated)}


@router.post("/api/stores/{store_id}/resume")
def resume_store(store_id: str = Path(...), staff: StaffContext = Depends(current_staff)):
    with get_db_connection() as conn:
        access = check_store_access(conn, staff.user_id, store_id, staff.is_platform_admin, {"owner"})
        with conn.cursor() as cur:
            cur.execute("UPDATE identity.stores SET status = 'live', updated_at = now() WHERE id = %s RETURNING *;", (store_id,))
            updated = cur.fetchone()
            emit(
                conn,
                aggregate_type="store",
                aggregate_id=store_id,
                event_type="store.status_changed",
                payload={
                    "event_id": new_id("evt"),
                    "event_type": "store.status_changed",
                    "event_version": 1,
                    "occurred_at": updated["updated_at"].isoformat() if hasattr(updated["updated_at"], "isoformat") else str(updated["updated_at"]),
                    "tenant_id": updated["tenant_id"],
                    "store_id": store_id,
                    "key": store_id,
                    "status": "live",
                },
                schema="identity",
            )
        conn.commit()
    return {"message": "Store resumed", "store": dict(updated)}


@router.post("/api/stores/{store_id}/members")
def add_store_member(req: AddMemberRequest, store_id: str = Path(...), staff: StaffContext = Depends(current_staff)):
    with get_db_connection() as conn:
        access = check_store_access(conn, staff.user_id, store_id, staff.is_platform_admin, {"owner"})
        tenant_id = access["store"]["tenant_id"]

        with conn.cursor() as cur:
            cur.execute("SELECT id FROM identity.users WHERE email = %s;", (req.email.lower(),))
            user_row = cur.fetchone()
            temp_password_out = None
            if not user_row:
                user_id = new_id("usr")
                temp_password_out = req.temporary_password or secrets.token_urlsafe(9)
                pw_hash = hash_password(temp_password_out)
                cur.execute(
                    """
                    INSERT INTO identity.users (id, email, phone, password_hash, name, is_platform_admin)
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
                INSERT INTO identity.memberships (id, user_id, tenant_id, store_id, role)
                VALUES (%s, %s, %s, %s, %s)
                ON CONFLICT (user_id, tenant_id, store_id)
                DO UPDATE SET role = EXCLUDED.role, updated_at = now()
                RETURNING *;
                """,
                (membership_id, user_id, tenant_id, store_id, req.role),
            )
            membership = cur.fetchone()

            # Emit membership.changed event to identity.outbox
            emit(
                conn,
                aggregate_type="membership",
                aggregate_id=membership_id,
                event_type="membership.changed",
                payload={
                    "event_id": new_id("evt"),
                    "event_type": "membership.changed",
                    "event_version": 1,
                    "occurred_at": datetime.utcnow().isoformat() + "Z",
                    "tenant_id": tenant_id,
                    "store_id": store_id,
                    "key": membership_id,
                    "user_id": user_id,
                    "role": req.role,
                },
                schema="identity",
            )
        conn.commit()

    out = {"message": f"Member added as {req.role}", "membership": dict(membership)}
    if temp_password_out:
        out["temporary_password"] = temp_password_out
    return out


@router.get("/api/stores/{store_id}/members")
def list_store_members(store_id: str = Path(...), staff: StaffContext = Depends(current_staff)):
    with get_db_connection() as conn:
        access = check_store_access(conn, staff.user_id, store_id, staff.is_platform_admin, {"owner"})
        tenant_id = access["store"]["tenant_id"]

        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT m.id, m.role, m.store_id, u.id AS user_id, u.name, u.email, u.phone
                FROM identity.memberships m
                JOIN identity.users u ON u.id = m.user_id
                WHERE m.tenant_id = %s AND (m.store_id = %s OR m.store_id IS NULL)
                ORDER BY (m.store_id IS NULL) DESC, m.role, u.name;
                """,
                (tenant_id, store_id),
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
    staff: StaffContext = Depends(current_staff),
):
    with get_db_connection() as conn:
        access = check_store_access(conn, staff.user_id, store_id, staff.is_platform_admin, {"owner"})
        tenant_id = access["store"]["tenant_id"]

        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT m.id, m.user_id, m.role, u.name as user_name
                FROM identity.memberships m
                JOIN identity.users u ON u.id = m.user_id
                WHERE m.id = %s AND m.tenant_id = %s AND (m.store_id = %s OR m.store_id IS NULL);
                """,
                (membership_id, tenant_id, store_id),
            )
            member = cur.fetchone()
            if not member:
                raise NotFoundError("Member not found")

            target_user_id = member["user_id"]
            current_role = member["role"]

            if target_user_id == staff.user_id:
                raise PlatformError("You cannot change your own role", code="SELF_ROLE_CHANGE_FORBIDDEN")

            if current_role == "owner" and req.role != "owner":
                cur.execute("SELECT COUNT(*) FROM identity.memberships WHERE tenant_id = %s AND role = 'owner';", (tenant_id,))
                owner_cnt = cur.fetchone()["count"]
                if owner_cnt <= 1:
                    raise PlatformError("Cannot demote the last owner of the business", code="LAST_OWNER_REQUIRED")

            cur.execute(
                """
                UPDATE identity.memberships
                SET role = %s, updated_at = now()
                WHERE id = %s
                RETURNING *;
                """,
                (req.role, membership_id),
            )
            updated = cur.fetchone()

            emit(
                conn,
                aggregate_type="membership",
                aggregate_id=membership_id,
                event_type="membership.changed",
                payload={
                    "event_id": new_id("evt"),
                    "event_type": "membership.changed",
                    "event_version": 1,
                    "occurred_at": datetime.utcnow().isoformat() + "Z",
                    "tenant_id": tenant_id,
                    "store_id": store_id,
                    "key": membership_id,
                    "user_id": target_user_id,
                    "role": req.role,
                },
                schema="identity",
            )
        conn.commit()

    return {"message": "Role updated successfully", "membership": dict(updated)}


@router.post("/api/stores/{store_id}/members/{membership_id}/reset-password")
def reset_member_password(
    store_id: str = Path(...),
    membership_id: str = Path(...),
    staff: StaffContext = Depends(current_staff),
):
    chars = string.ascii_letters + string.digits
    temp_password = "".join(secrets.choice(chars) for _ in range(8))
    pw_hash = hash_password(temp_password)

    with get_db_connection() as conn:
        access = check_store_access(conn, staff.user_id, store_id, staff.is_platform_admin, {"owner"})
        tenant_id = access["store"]["tenant_id"]

        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT m.id, m.user_id
                FROM identity.memberships m
                WHERE m.id = %s AND m.tenant_id = %s AND (m.store_id = %s OR m.store_id IS NULL);
                """,
                (membership_id, tenant_id, store_id),
            )
            member = cur.fetchone()
            if not member:
                raise NotFoundError("Member not found")

            target_user_id = member["user_id"]
            cur.execute(
                """
                UPDATE identity.users
                SET password_hash = %s,
                    must_change_password = true,
                    token_version = token_version + 1,
                    updated_at = now()
                WHERE id = %s;
                """,
                (pw_hash, target_user_id),
            )
        conn.commit()

    return {"message": "Temporary password generated successfully", "temporary_password": temp_password}


@router.post("/api/stores/{store_id}/members/{membership_id}/logout-all")
def logout_member_devices(
    store_id: str = Path(...),
    membership_id: str = Path(...),
    staff: StaffContext = Depends(current_staff),
):
    with get_db_connection() as conn:
        access = check_store_access(conn, staff.user_id, store_id, staff.is_platform_admin, {"owner"})
        tenant_id = access["store"]["tenant_id"]

        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT m.user_id
                FROM identity.memberships m
                WHERE m.id = %s AND m.tenant_id = %s AND (m.store_id = %s OR m.store_id IS NULL);
                """,
                (membership_id, tenant_id, store_id),
            )
            member = cur.fetchone()
            if not member:
                raise NotFoundError("Member not found")

            cur.execute("UPDATE identity.users SET token_version = token_version + 1, updated_at = now() WHERE id = %s;", (member["user_id"],))
        conn.commit()

    return {"message": "All devices logged out successfully"}


@router.delete("/api/stores/{store_id}/members/{membership_id}")
def remove_store_member(
    store_id: str = Path(...),
    membership_id: str = Path(...),
    staff: StaffContext = Depends(current_staff),
):
    with get_db_connection() as conn:
        access = check_store_access(conn, staff.user_id, store_id, staff.is_platform_admin, {"owner"})
        tenant_id = access["store"]["tenant_id"]

        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT m.user_id
                FROM identity.memberships m
                WHERE m.id = %s AND m.tenant_id = %s AND m.store_id = %s AND m.role <> 'owner';
                """,
                (membership_id, tenant_id, store_id),
            )
            member = cur.fetchone()
            if not member:
                raise NotFoundError("Member not found for this store")

            cur.execute("DELETE FROM identity.memberships WHERE id = %s;", (membership_id,))
            cur.execute("UPDATE identity.users SET token_version = token_version + 1, updated_at = now() WHERE id = %s;", (member["user_id"],))
        conn.commit()

    return {"message": "Member removed"}


# ---------------------------------------------------------------------------
# Platform Admin
# ---------------------------------------------------------------------------

@router.get("/api/platform/tenants")
def list_tenants_for_approval(status: Optional[str] = Query("pending"), admin: StaffContext = Depends(require_platform_admin)):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM identity.tenants WHERE status = %s ORDER BY created_at DESC;", (status,))
            tenants = [dict(r) for r in cur.fetchall()]
    return {"tenants": tenants}


@router.post("/api/platform/tenants/{tenant_id}/approve")
def approve_tenant(tenant_id: str = Path(...), admin: StaffContext = Depends(require_platform_admin)):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("UPDATE identity.tenants SET status = 'active', updated_at = now() WHERE id = %s RETURNING *;", (tenant_id,))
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
        conn.commit()
    return {"message": "Tenant approved", "tenant": dict(tenant)}
