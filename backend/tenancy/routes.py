import re
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel, EmailStr, Field

from backend.core.auth import (
    StaffContext,
    StoreContext,
    current_staff,
    hash_password,
    require_platform_admin,
    require_store_access,
)
from backend.core.db import transaction
from backend.core.errors import ConflictError, ForbiddenError, NotFoundError, PlatformError
from backend.core.ids import new_id
from backend.core.outbox import emit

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
    delivery_fee_paise: int = 0
    min_order_paise: int = 0
    opening_hours: Dict[str, Any] = Field(default_factory=dict)
    settings: Dict[str, Any] = Field(default_factory=dict)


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
    temporary_password: Optional[str] = "Welcome123!"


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
                    cur.mogrify("%s", (dict(req.opening_hours),)).decode("utf-8"),
                    cur.mogrify("%s", (list(req.fulfillment_modes),)).decode("utf-8"),
                    req.delivery_radius_km,
                    req.delivery_fee_paise,
                    req.min_order_paise,
                    cur.mogrify("%s", (merged_settings,)).decode("utf-8"),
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

    with transaction(tenant_id=store_ctx.tenant_id) as conn:
        with conn.cursor() as cur:
            set_clause = ", ".join(fields)
            query = f"UPDATE stores SET {set_clause} WHERE id = %s RETURNING *;"
            # Format JSON types properly
            formatted_vals = []
            for v in values[:-1]:
                if isinstance(v, (dict, list)):
                    formatted_vals.append(cur.mogrify("%s", (v,)).decode("utf-8"))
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
    with transaction(tenant_id=store_ctx.tenant_id) as conn:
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
    with transaction(tenant_id=store_ctx.tenant_id) as conn:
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
    with transaction(tenant_id=store_ctx.tenant_id) as conn:
        with conn.cursor() as cur:
            cur.execute("UPDATE stores SET status = 'live', updated_at = now() WHERE id = %s RETURNING *;", (store_id,))
            updated = cur.fetchone()
        emit(conn, "store", store_id, "store.changed", {"store_id": store_id, "status": "live"})
    return {"message": "Store resumed", "store": dict(updated)}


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
    with transaction(tenant_id=store_ctx.tenant_id) as conn:
        with conn.cursor() as cur:
            # Check if user exists
            cur.execute("SELECT id FROM users WHERE email = %s;", (req.email.lower(),))
            user_row = cur.fetchone()
            if not user_row:
                user_id = new_id("usr")
                pw_hash = hash_password(req.temporary_password or "Welcome123!")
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

    return {"message": f"Member added as {req.role}", "membership": dict(membership)}


# ---------------------------------------------------------------------------
# Platform Admin Endpoints
# ---------------------------------------------------------------------------

@router.get("/api/platform/tenants")
def list_tenants_for_approval(
    status: Optional[str] = Query("pending"),
    admin: StaffContext = Depends(require_platform_admin),
):
    """Lists pending tenants awaiting platform verification (platform admin only)."""
    with transaction(bypass_rls=True) as conn:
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
    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE tenants SET status = 'active', updated_at = now() WHERE id = %s RETURNING *;",
                (tenant_id,),
            )
            tenant = cur.fetchone()
            if not tenant:
                raise NotFoundError("Tenant not found", code="TENANT_NOT_FOUND")
    return {"message": "Tenant approved", "tenant": dict(tenant)}
