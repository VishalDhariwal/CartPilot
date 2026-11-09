"""
services.catalog.app.routes_products
Store Catalog & Product Listing Management Endpoints (Spec 17 §5, Track C2)
Prefix: /api/stores/{store_id}
"""

import json
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, Path, Query
from pydantic import BaseModel, Field
from psycopg2.extras import Json

from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.ids import new_id
from cartpilot_common.activity import emit as log_activity
from cartpilot_common.availability import compute_availability
from cartpilot_common.db import transaction
from cartpilot_common.errors import ConflictError, NotFoundError, PlatformError
from cartpilot_common.money import rupees_to_paise
from cartpilot_common.outbox import emit
from services.catalog.app.config import OUTBOX_SCHEMA
from services.catalog.app.import_service import (
    normalize_product_key,
    parse_stock,
    parse_tax_rate_bps,
    parse_unit,
)
from services.catalog.app.sku import assign_sku
from cartpilot_common.ai_search import extract_multilingual_tags, generate_embedding
from cartpilot_common.typesense_client import get_typesense_client, LISTINGS_COLLECTION
import logging

logger = logging.getLogger("cartpilot.catalog.products")


router = APIRouter(prefix="/api/stores/{store_id}", tags=["Catalog Products"])


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class AddStoreProductRequest(BaseModel):
    product_id: Optional[str] = None
    ean: Optional[str] = None
    name: str = Field(..., min_length=1)
    brand: Optional[str] = None
    category_id: str
    unit: str
    pack_size: Optional[str] = None
    price_rupees: str
    mrp_rupees: Optional[str] = None
    cost_rupees: Optional[str] = None
    opening_stock: Optional[str] = "0"
    tax_rate_percent: Optional[str] = "0"
    list_online: bool = False
    pack_options_kg: Optional[List[float]] = None
    client_request_id: Optional[str] = None
    sku: Optional[str] = None


class UpdateStoreProductRequest(BaseModel):
    price_paise: Optional[int] = Field(None, ge=1)
    online_price_paise: Optional[int] = Field(None, ge=1)
    listed: Optional[bool] = None
    max_online_qty: Optional[int] = Field(None, ge=0)
    online_buffer: Optional[int] = Field(None, ge=0)
    reorder_point: Optional[int] = Field(None, ge=0)
    reorder_qty: Optional[int] = Field(None, ge=0)
    active: Optional[bool] = None
    mrp_paise: Optional[int] = Field(None, ge=1)
    cost_paise: Optional[int] = Field(None, ge=1)
    pack_options: Optional[List[int]] = None
    quick_weights: Optional[List[int]] = None


def _clean_sizes(values: List[int], label: str) -> List[int]:
    out = sorted({int(v) for v in values})
    if len(out) > 8:
        raise PlatformError(f"At most 8 {label}", code="TOO_MANY_SIZES")
    if any(v < 10 or v > 100000 for v in out):
        raise PlatformError(f"{label.capitalize()} must be between 10 g and 100 kg", code="INVALID_SIZE")
    return out


class BulkListingFilter(BaseModel):
    category_ids: Optional[List[str]] = None
    q: Optional[str] = None
    availability: Optional[str] = None


class BulkListingRequest(BaseModel):
    filter: Optional[BulkListingFilter] = None
    listed: bool


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@router.get("/products")
def list_store_products(
    store_id: str = Path(...),
    q: Optional[str] = Query(None),
    category: Optional[str] = Query(None),
    listed: Optional[bool] = Query(None),
    availability: Optional[str] = Query(None),
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=200),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Lists store products with inventory stock levels, price, and availability.
    Stock on_hand & reserved are read from published view inventory.v_stock_levels.
    """
    offset = (page - 1) * limit
    conditions = ["sp.store_id = %s"]
    params: List[Any] = [store_id]

    if q:
        clean_q = q.strip()
        conditions.append("""(
            sp.store_sku ILIKE %s
            OR EXISTS (SELECT 1 FROM sku_aliases sa WHERE sa.tenant_id = sp.tenant_id AND sa.product_id = sp.product_id AND sa.alias ILIKE %s)
            OR p.name ILIKE %s
            OR p.ean ILIKE %s
            OR p.brand ILIKE %s
        )""")
        term = f"%{clean_q}%"
        params.extend([term, term, term, term, term])

    if category:
        conditions.append("(c.id = %s OR c.name ILIKE %s)")
        params.extend([category, f"%{category}%"])

    if listed is not None:
        conditions.append("sp.listed = %s")
        params.append(listed)

    where_sql = " AND ".join(conditions)

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            count_sql = f"""
                SELECT COUNT(*) FROM store_products sp
                JOIN products p ON p.id = sp.product_id
                JOIN categories c ON c.id = p.category_id
                WHERE {where_sql};
            """
            cur.execute(count_sql, tuple(params))
            total = cur.fetchone()["count"]

            query = f"""
                SELECT
                    p.id as product_id,
                    sp.store_sku as sku,
                    p.name,
                    p.brand,
                    p.ean,
                    p.unit,
                    p.pack_size,
                    p.images,
                    c.id as category_id,
                    c.name as category_name,
                    c.restricted,
                    c.default_online_buffer,
                    c.few_left_threshold,
                    sp.price_paise,
                    sp.online_price_paise,
                    sp.mrp_paise,
                    sp.cost_paise,
                    sp.listed,
                    sp.active,
                    sp.online_buffer,
                    sp.max_online_qty,
                    sp.reorder_point,
                    sp.reorder_qty,
                    sp.price_unit_qty,
                    sp.pack_options,
                    sp.quick_weights,
                    COALESCE(sl.on_hand, 0) as on_hand,
                    COALESCE(sl.reserved, 0) as reserved
                FROM store_products sp
                JOIN products p ON p.id = sp.product_id
                JOIN categories c ON c.id = p.category_id
                LEFT JOIN inventory.v_stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
                WHERE {where_sql}
                ORDER BY p.name ASC
                LIMIT %s OFFSET %s;
            """
            cur.execute(query, tuple(params + [limit, offset]))
            rows = cur.fetchall()

    results = []
    for r in rows:
        avail = compute_availability(
            store=store_ctx.store,
            store_product=r,
            category=r,
            stock_level={"on_hand": r["on_hand"], "reserved": r["reserved"]},
            product=r,
        )
        if availability and avail.state != availability:
            continue

        results.append({
            "product_id": r["product_id"],
            "sku": r["sku"] or "",
            "name": r["name"],
            "brand": r["brand"],
            "ean": r["ean"],
            "unit": r["unit"],
            "pack_size": r["pack_size"],
            "images": r["images"],
            "category_id": r["category_id"],
            "category_name": r["category_name"],
            "price_paise": r["price_paise"],
            "online_price_paise": r["online_price_paise"],
            "mrp_paise": r["mrp_paise"],
            "cost_paise": r["cost_paise"],
            "listed": r["listed"],
            "active": r["active"],
            "online_buffer": r["online_buffer"],
            "effective_buffer": avail.effective_buffer,
            "max_online_qty": r["max_online_qty"],
            "price_unit_qty": r["price_unit_qty"],
            "pack_options": r["pack_options"],
            "quick_weights": r["quick_weights"],
            "on_hand": r["on_hand"],
            "reserved": r["reserved"],
            "available_qty": avail.available_qty,
            "availability_state": avail.state,
            "visible": avail.visible,
        })

    return {"products": results, "total": total, "page": page, "limit": limit}


@router.get("/products/lookup")
def lookup_products_before_add(
    store_id: str = Path(...),
    ean: Optional[str] = Query(None),
    q: Optional[str] = Query(None),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Find before creating: exact EAN match or trigram name match (Spec 13 §1.1).
    """
    results: List[Dict[str, Any]] = []
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            if ean and ean.strip():
                cur.execute(
                    """
                    SELECT p.id, p.ean, p.name, p.brand, p.category_id, p.unit, p.pack_size,
                           EXISTS(SELECT 1 FROM store_products sp WHERE sp.store_id = %s AND sp.product_id = p.id) AS in_this_store
                    FROM products p
                    WHERE p.ean = %s
                    LIMIT 1;
                    """,
                    (store_id, ean.strip()),
                )
                r = cur.fetchone()
                if r:
                    results.append(dict(r))
            elif q and q.strip():
                cur.execute(
                    """
                    SELECT p.id, p.ean, p.name, p.brand, p.category_id, p.unit, p.pack_size,
                           similarity(p.name, %s) AS sim,
                           EXISTS(SELECT 1 FROM store_products sp WHERE sp.store_id = %s AND sp.product_id = p.id) AS in_this_store
                    FROM products p
                    WHERE similarity(p.name, %s) >= 0.35 OR p.name ILIKE %s
                    ORDER BY in_this_store DESC, sim DESC, p.name ASC
                    LIMIT 8;
                    """,
                    (q.strip(), store_id, q.strip(), f"%{q.strip()}%"),
                )
                results = [dict(r) for r in cur.fetchall()]

    return {"results": results}


@router.post("/products")
def add_single_product(
    req: AddStoreProductRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Add a single product to store catalog with optional opening stock (Spec 13 §1.1, Spec 17 §4.3).
    When opening stock is specified, emits catalog.item_added to catalog.outbox.
    Authoritative stock movements are created asynchronously by inventory_consumer.
    """
    stored_unit, price_unit_qty = parse_unit(req.unit)
    if not stored_unit:
        raise PlatformError("Invalid unit. Allowed: piece, kg, litre", code="INVALID_UNIT")

    try:
        stock_base = parse_stock(req.opening_stock, stored_unit)
    except Exception as e:
        raise PlatformError(f"Invalid opening stock: {e}", code="INVALID_STOCK")

    try:
        tax_bps = parse_tax_rate_bps(req.tax_rate_percent)
    except Exception as e:
        raise PlatformError(f"Invalid tax rate: {e}", code="INVALID_TAX")

    try:
        price_paise = rupees_to_paise(req.price_rupees)
    except Exception as e:
        raise PlatformError(f"Invalid price: {e}", code="INVALID_PRICE")

    if price_paise <= 0:
        raise PlatformError("Price must be greater than 0", code="INVALID_PRICE")

    mrp_paise = None
    if req.mrp_rupees and req.mrp_rupees.strip():
        mrp_paise = rupees_to_paise(req.mrp_rupees.strip())
        if mrp_paise < price_paise:
            raise PlatformError("Selling price cannot exceed MRP", code="PRICE_EXCEEDS_MRP")

    cost_paise = None
    if req.cost_rupees and req.cost_rupees.strip():
        cost_paise = rupees_to_paise(req.cost_rupees.strip())
        if cost_paise < 0:
            raise PlatformError("Cost cannot be negative", code="INVALID_COST")

    if stored_unit != "piece" and req.pack_size and str(req.pack_size).strip():
        raise PlatformError("A loose item cannot have a pack size", code="INVALID_PACK_SIZE")

    pack_options = None
    if stored_unit != "piece" and req.pack_options_kg:
        sizes_g = [int(round(x * 1000)) for x in req.pack_options_kg if x > 0]
        if sizes_g:
            pack_options = _clean_sizes(sizes_g, "pack options")

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            # 1. Validate category
            cur.execute("SELECT id, restricted FROM categories WHERE id = %s;", (req.category_id,))
            cat = cur.fetchone()
            if not cat:
                raise NotFoundError("Category not found")

            list_online = req.list_online
            if cat["restricted"]:
                list_online = False

            # 2. Master product resolution
            target_product_id = None
            if req.product_id:
                cur.execute("SELECT id, unit FROM products WHERE id = %s;", (req.product_id,))
                prod = cur.fetchone()
                if not prod:
                    raise NotFoundError("Master product not found")
                if prod["unit"] != stored_unit:
                    raise ConflictError(
                        f"Master product unit is {prod['unit']}, cannot add as {stored_unit}",
                        code="UNIT_MISMATCH",
                    )
                target_product_id = prod["id"]
            elif req.ean and req.ean.strip():
                cur.execute("SELECT id, unit FROM products WHERE ean = %s;", (req.ean.strip(),))
                prod = cur.fetchone()
                if prod:
                    target_product_id = prod["id"]

            if not target_product_id:
                target_product_id = new_id("prd")
                norm_key = normalize_product_key(req.brand, req.name, req.pack_size, stored_unit)
                cur.execute(
                    """
                    INSERT INTO products (
                        id, ean, name, brand, category_id, unit, pack_size, status, created_by_tenant_id, normalized_key
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, 'pending_review', %s, %s);
                    """,
                    (
                        target_product_id,
                        req.ean.strip() if req.ean and req.ean.strip() else None,
                        req.name.strip(),
                        req.brand.strip() if req.brand and req.brand.strip() else None,
                        req.category_id,
                        stored_unit,
                        int(req.pack_size) if req.pack_size and str(req.pack_size).isdigit() else None,
                        store_ctx.tenant_id,
                        norm_key,
                    ),
                )

            # 3. Check if already in store
            cur.execute(
                "SELECT 1 FROM store_products WHERE store_id = %s AND product_id = %s;",
                (store_id, target_product_id),
            )
            if cur.fetchone():
                raise ConflictError(
                    "Product is already in this store",
                    code="ALREADY_IN_STORE",
                    details={"product_id": target_product_id},
                )

            # 3b. Assign or generate canonical SKU (Spec 15 §B4)
            assigned_sku = assign_sku(
                conn,
                store_ctx.tenant_id,
                target_product_id,
                sku_override=req.sku.strip() if req.sku and req.sku.strip() else None,
            )

            # 4. Insert store_products
            cost_unit_qty = price_unit_qty
            cur.execute(
                """
                INSERT INTO store_products (
                    tenant_id, store_id, product_id, store_sku, price_paise, mrp_paise, cost_paise,
                    price_unit_qty, cost_unit_qty, listed, active, pack_options, tax_rate_bps
                ) VALUES (
                    %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, true, %s, %s
                );
                """,
                (
                    store_ctx.tenant_id,
                    store_id,
                    target_product_id,
                    assigned_sku,
                    price_paise,
                    mrp_paise,
                    cost_paise,
                    price_unit_qty,
                    cost_unit_qty,
                    list_online,
                    Json(pack_options) if pack_options else None,
                    tax_bps,
                ),
            )

            # 5. Opening stock -> emit event for Inventory worker (Spec 17 §4.3)
            if stock_base > 0:
                cid = req.client_request_id or new_id("req")
                emit(
                    conn,
                    "product",
                    target_product_id,
                    "catalog.item_added",
                    {
                        "store_id": store_id,
                        "tenant_id": store_ctx.tenant_id,
                        "product_id": target_product_id,
                        "opening_stock": stock_base,
                        "unit": stored_unit,
                        "request_id": cid,
                        "user_id": store_ctx.user_id,
                    },
                    schema=OUTBOX_SCHEMA,
                )

            # 6. Emit listing and store_product updates
            emit(
                conn,
                "listing",
                f"{store_id}:{target_product_id}",
                "catalog.listing_updated",
                {
                    "store_id": store_id,
                    "tenant_id": store_ctx.tenant_id,
                    "product_id": target_product_id,
                    "listed": list_online,
                    "price_paise": price_paise,
                },
                schema=OUTBOX_SCHEMA,
            )
            emit(
                conn,
                "store_product",
                f"{store_id}:{target_product_id}",
                "catalog.store_product.updated",
                {
                    "store_id": store_id,
                    "tenant_id": store_ctx.tenant_id,
                    "product_id": target_product_id,
                    "listed": list_online,
                    "active": True,
                    "online_buffer": 0,
                    "max_online_qty": None,
                },
                schema=OUTBOX_SCHEMA,
            )
            emit(
                conn,
                "listing",
                f"{store_id}:{target_product_id}",
                "listing.changed",
                {"store_id": store_id, "tenant_id": store_ctx.tenant_id, "product_id": target_product_id},
                schema=OUTBOX_SCHEMA,
            )

            stock_fmt = (
                f"{stock_base / 1000.0:g} kg"
                if stored_unit == "g"
                else (f"{stock_base / 1000.0:g} L" if stored_unit == "ml" else f"{stock_base} pcs")
            )
            actor = store_ctx.user_name or "Staff"
            log_activity(
                conn,
                store_ctx,
                action="item_add",
                summary=f"{actor} added {req.name} · {stock_fmt} (SKU: {assigned_sku})",
                entity_type="product",
                entity_id=target_product_id,
            )

    return {"message": "Product added successfully", "product_id": target_product_id, "sku": assigned_sku}


@router.patch("/products/{product_id}")
def update_store_product(
    req: UpdateStoreProductRequest,
    store_id: str = Path(...),
    product_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Updates listing and pricing configuration for a product at this store.
    Records price_history when price_paise changes.
    Emits catalog.listing_updated and catalog.store_product.updated.
    """
    update_data = req.dict(exclude_unset=True)
    if not update_data:
        return {"message": "No changes requested"}

    for key, label in (("pack_options", "pack sizes"), ("quick_weights", "quick weights")):
        if key in update_data:
            update_data[key] = Json(_clean_sizes(update_data[key], label)) if update_data[key] else None

    set_clauses = [f"{k} = %s" for k in update_data.keys()]
    if "cost_paise" in update_data:
        set_clauses.append("cost_unit_qty = price_unit_qty")
    set_clauses.append("updated_at = now()")
    params = list(update_data.values())
    params.extend([store_id, product_id])

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            if "pack_options" in update_data or "quick_weights" in update_data:
                cur.execute(
                    "SELECT p.unit FROM products p WHERE p.id = %s;",
                    (product_id,),
                )
                urow = cur.fetchone()
                if urow and urow["unit"] not in ("g", "ml"):
                    raise PlatformError(
                        "Pack sizes and quick weights are only for loose items sold by weight",
                        code="NOT_LOOSE",
                    )
            cur.execute(
                "SELECT mrp_paise, price_paise, online_price_paise, price_unit_qty FROM store_products WHERE store_id = %s AND product_id = %s FOR UPDATE;",
                (store_id, product_id),
            )
            existing_row = cur.fetchone()
            if not existing_row:
                raise NotFoundError("Product not found in this store")

            # Validate Price <= MRP (C5)
            eff_mrp = update_data.get("mrp_paise") if "mrp_paise" in update_data else existing_row["mrp_paise"]
            eff_price = update_data.get("price_paise") if "price_paise" in update_data else existing_row["price_paise"]
            eff_online_price = (
                update_data.get("online_price_paise")
                if "online_price_paise" in update_data
                else existing_row["online_price_paise"]
            )

            if eff_mrp and eff_price and eff_price > eff_mrp:
                raise ConflictError(
                    f"Selling price ₹{eff_price/100:.2f} cannot exceed Maximum Retail Price (MRP) ₹{eff_mrp/100:.2f}",
                    code="PRICE_ABOVE_MRP",
                )
            if eff_mrp and eff_online_price and eff_online_price > eff_mrp:
                raise ConflictError(
                    f"Online price ₹{eff_online_price/100:.2f} cannot exceed Maximum Retail Price (MRP) ₹{eff_mrp/100:.2f}",
                    code="PRICE_ABOVE_MRP",
                )

            # Record price_history if price_paise changed
            if "price_paise" in update_data and update_data["price_paise"] != existing_row["price_paise"]:
                cur.execute(
                    """
                    INSERT INTO price_history (
                        tenant_id, store_id, product_id, price_paise, price_unit_qty, valid_from
                    ) VALUES (%s, %s, %s, %s, %s, now());
                    """,
                    (
                        store_ctx.tenant_id,
                        store_id,
                        product_id,
                        update_data["price_paise"],
                        existing_row.get("price_unit_qty") or 1,
                    ),
                )

            cur.execute(
                f"""
                UPDATE store_products
                SET {', '.join(set_clauses)}
                WHERE store_id = %s AND product_id = %s
                RETURNING *;
                """,
                tuple(params),
            )
            updated = cur.fetchone()

        # Emit sync events
        emit(
            conn,
            "listing",
            f"{store_id}:{product_id}",
            "catalog.listing_updated",
            {
                "store_id": store_id,
                "tenant_id": store_ctx.tenant_id,
                "product_id": product_id,
                "listed": updated.get("listed"),
                "price_paise": updated.get("price_paise"),
                "online_price_paise": updated.get("online_price_paise"),
            },
            schema=OUTBOX_SCHEMA,
        )
        emit(
            conn,
            "store_product",
            f"{store_id}:{product_id}",
            "catalog.store_product.updated",
            {
                "store_id": store_id,
                "tenant_id": store_ctx.tenant_id,
                "product_id": product_id,
                "listed": updated.get("listed"),
                "active": updated.get("active"),
                "online_buffer": updated.get("online_buffer"),
                "max_online_qty": updated.get("max_online_qty"),
            },
            schema=OUTBOX_SCHEMA,
        )
        emit(
            conn,
            "listing",
            f"{store_id}:{product_id}",
            "listing.changed",
            {"store_id": store_id, "tenant_id": store_ctx.tenant_id, "product_id": product_id},
            schema=OUTBOX_SCHEMA,
        )

    return {"message": "Product updated", "product": dict(updated)}


@router.post("/products/bulk-listing")
def bulk_update_listing(
    req: BulkListingRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Bulk toggles listed status for filtered products.
    Emits catalog.listing_updated and catalog.store_product.updated.
    """
    conditions = ["sp.store_id = %s"]
    params: List[Any] = [store_id]

    if req.filter:
        if req.filter.category_ids:
            conditions.append("p.category_id = ANY(%s)")
            params.append(req.filter.category_ids)
        if req.filter.q:
            conditions.append("(p.name ILIKE %s OR p.brand ILIKE %s)")
            params.extend([f"%{req.filter.q}%", f"%{req.filter.q}%"])

    where_sql = " AND ".join(conditions)

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT sp.product_id FROM store_products sp
                JOIN products p ON p.id = sp.product_id
                WHERE {where_sql} AND sp.listed <> %s;
                """,
                tuple(params + [req.listed]),
            )
            target_ids = [r["product_id"] for r in cur.fetchall()]

            if target_ids:
                cur.execute(
                    """
                    UPDATE store_products
                    SET listed = %s, updated_at = now()
                    WHERE store_id = %s AND product_id = ANY(%s);
                    """,
                    (req.listed, store_id, target_ids),
                )

                for pid in target_ids:
                    emit(
                        conn,
                        "listing",
                        f"{store_id}:{pid}",
                        "catalog.listing_updated",
                        {"store_id": store_id, "tenant_id": store_ctx.tenant_id, "product_id": pid, "listed": req.listed},
                        schema=OUTBOX_SCHEMA,
                    )
                    emit(
                        conn,
                        "store_product",
                        f"{store_id}:{pid}",
                        "catalog.store_product.updated",
                        {"store_id": store_id, "tenant_id": store_ctx.tenant_id, "product_id": pid, "listed": req.listed},
                        schema=OUTBOX_SCHEMA,
                    )
                    emit(
                        conn,
                        "listing",
                        f"{store_id}:{pid}",
                        "listing.changed",
                        {"store_id": store_id, "tenant_id": store_ctx.tenant_id, "product_id": pid},
                        schema=OUTBOX_SCHEMA,
                    )

    return {"message": f"Updated listing status to {req.listed}", "count": len(target_ids)}


@router.post("/products/{product_id}/archive")
def archive_store_product(
    store_id: str = Path(...),
    product_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Archive product (stop selling): active=false, listed=false (Spec 13 §2).
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT sp.active, p.name, COALESCE(sl.on_hand, 0) AS on_hand
                FROM store_products sp
                JOIN products p ON p.id = sp.product_id
                LEFT JOIN inventory.v_stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
                WHERE sp.store_id = %s AND sp.product_id = %s;
                """,
                (store_id, product_id),
            )
            row = cur.fetchone()
            if not row:
                raise NotFoundError("Product not found in this store")

            cur.execute(
                """
                UPDATE store_products
                SET active = false, listed = false, updated_at = now()
                WHERE store_id = %s AND product_id = %s;
                """,
                (store_id, product_id),
            )

            emit(
                conn,
                "listing",
                f"{store_id}:{product_id}",
                "catalog.listing_updated",
                {"store_id": store_id, "tenant_id": store_ctx.tenant_id, "product_id": product_id, "listed": False},
                schema=OUTBOX_SCHEMA,
            )
            emit(
                conn,
                "store_product",
                f"{store_id}:{product_id}",
                "catalog.store_product.updated",
                {"store_id": store_id, "tenant_id": store_ctx.tenant_id, "product_id": product_id, "active": False, "listed": False},
                schema=OUTBOX_SCHEMA,
            )
            emit(
                conn,
                "listing",
                f"{store_id}:{product_id}",
                "listing.changed",
                {"store_id": store_id, "tenant_id": store_ctx.tenant_id, "product_id": product_id},
                schema=OUTBOX_SCHEMA,
            )

            actor = store_ctx.user_name or "Staff"
            log_activity(
                conn,
                store_ctx,
                action="item_archive",
                summary=f"{actor} archived {row['name']}",
                entity_type="product",
                entity_id=product_id,
            )

    return {"message": "Product archived", "product_id": product_id, "on_hand": row["on_hand"]}


@router.post("/products/{product_id}/restore")
def restore_store_product(
    store_id: str = Path(...),
    product_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Restore an archived product to active inventory (unlisted by default) (Spec 13 §2).
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT sp.active, p.name
                FROM store_products sp
                JOIN products p ON p.id = sp.product_id
                WHERE sp.store_id = %s AND sp.product_id = %s;
                """,
                (store_id, product_id),
            )
            row = cur.fetchone()
            if not row:
                raise NotFoundError("Product not found in this store")

            cur.execute(
                """
                UPDATE store_products
                SET active = true, updated_at = now()
                WHERE store_id = %s AND product_id = %s;
                """,
                (store_id, product_id),
            )

            emit(
                conn,
                "store_product",
                f"{store_id}:{product_id}",
                "catalog.store_product.updated",
                {"store_id": store_id, "tenant_id": store_ctx.tenant_id, "product_id": product_id, "active": True},
                schema=OUTBOX_SCHEMA,
            )
            emit(
                conn,
                "listing",
                f"{store_id}:{product_id}",
                "listing.changed",
                {"store_id": store_id, "tenant_id": store_ctx.tenant_id, "product_id": product_id},
                schema=OUTBOX_SCHEMA,
            )

            actor = store_ctx.user_name or "Staff"
            log_activity(
                conn,
                store_ctx,
                action="item_restore",
                summary=f"{actor} restored {row['name']}",
                entity_type="product",
                entity_id=product_id,
            )

    return {"message": "Product restored", "product_id": product_id}


# ---------------------------------------------------------------------------
# Multilingual Search & Intent Tags (Spec: Local AI Qwen + Typesense)
# ---------------------------------------------------------------------------

class MultilingualTagsRequest(BaseModel):
    tags_hi: Optional[List[str]] = None
    tags_hinglish: Optional[List[str]] = None
    tags_ta: Optional[List[str]] = None
    tags_te: Optional[List[str]] = None
    tags_mr: Optional[List[str]] = None
    tags_bn: Optional[List[str]] = None
    tags_gu: Optional[List[str]] = None
    tags_kn: Optional[List[str]] = None
    intent_keywords: Optional[List[str]] = None
    is_reviewed: Optional[bool] = True


@router.get("/products/{product_id}/multilingual-tags")
def get_product_multilingual_tags(
    store_id: str = Path(...),
    product_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Fetch multilingual search tags, intent keywords, and review status."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    p.id AS product_id,
                    p.name,
                    p.brand,
                    c.name AS category_name,
                    p.description,
                    COALESCE(t.tags_hi, '{}') AS tags_hi,
                    COALESCE(t.tags_hinglish, '{}') AS tags_hinglish,
                    COALESCE(t.tags_ta, '{}') AS tags_ta,
                    COALESCE(t.tags_te, '{}') AS tags_te,
                    COALESCE(t.tags_mr, '{}') AS tags_mr,
                    COALESCE(t.tags_bn, '{}') AS tags_bn,
                    COALESCE(t.tags_gu, '{}') AS tags_gu,
                    COALESCE(t.tags_kn, '{}') AS tags_kn,
                    COALESCE(t.intent_keywords, '{}') AS intent_keywords,
                    COALESCE(t.is_reviewed, false) AS is_reviewed,
                    t.updated_at
                FROM products p
                JOIN categories c ON c.id = p.category_id
                LEFT JOIN catalog.product_multilingual_tags t ON t.product_id = p.id
                WHERE p.id = %s;
                """,
                (product_id,),
            )
            row = cur.fetchone()
            if not row:
                raise NotFoundError("Product not found")
            return dict(row)


@router.put("/products/{product_id}/multilingual-tags")
def update_product_multilingual_tags(
    req: MultilingualTagsRequest,
    store_id: str = Path(...),
    product_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """Store admin manual review and override of multilingual & intent search tags."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT name, brand, category_id, description FROM products WHERE id = %s;", (product_id,))
            prow = cur.fetchone()
            if not prow:
                raise NotFoundError("Product not found")

            cur.execute(
                """
                INSERT INTO catalog.product_multilingual_tags (
                    product_id, tags_hi, tags_hinglish, tags_ta, tags_te, tags_mr,
                    tags_bn, tags_gu, tags_kn, intent_keywords, is_reviewed, updated_at
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now())
                ON CONFLICT (product_id) DO UPDATE SET
                    tags_hi = COALESCE(EXCLUDED.tags_hi, catalog.product_multilingual_tags.tags_hi),
                    tags_hinglish = COALESCE(EXCLUDED.tags_hinglish, catalog.product_multilingual_tags.tags_hinglish),
                    tags_ta = COALESCE(EXCLUDED.tags_ta, catalog.product_multilingual_tags.tags_ta),
                    tags_te = COALESCE(EXCLUDED.tags_te, catalog.product_multilingual_tags.tags_te),
                    tags_mr = COALESCE(EXCLUDED.tags_mr, catalog.product_multilingual_tags.tags_mr),
                    tags_bn = COALESCE(EXCLUDED.tags_bn, catalog.product_multilingual_tags.tags_bn),
                    tags_gu = COALESCE(EXCLUDED.tags_gu, catalog.product_multilingual_tags.tags_gu),
                    tags_kn = COALESCE(EXCLUDED.tags_kn, catalog.product_multilingual_tags.tags_kn),
                    intent_keywords = COALESCE(EXCLUDED.intent_keywords, catalog.product_multilingual_tags.intent_keywords),
                    is_reviewed = EXCLUDED.is_reviewed,
                    updated_at = now()
                RETURNING *;
                """,
                (
                    product_id,
                    req.tags_hi or [],
                    req.tags_hinglish or [],
                    req.tags_ta or [],
                    req.tags_te or [],
                    req.tags_mr or [],
                    req.tags_bn or [],
                    req.tags_gu or [],
                    req.tags_kn or [],
                    req.intent_keywords or [],
                    req.is_reviewed if req.is_reviewed is not None else True,
                ),
            )
            updated_tags = cur.fetchone()

        # Update Typesense document
        try:
            ts_client = get_typesense_client()
            doc_id = f"{store_id}_{product_id}"
            emb_text = f"{prow['name']} {prow.get('brand') or ''} {' '.join((req.tags_hinglish or [])[:4])} {' '.join((req.intent_keywords or [])[:4])}"
            emb = generate_embedding(emb_text)
            update_payload = {
                "tags_hi": req.tags_hi or [],
                "tags_hinglish": req.tags_hinglish or [],
                "tags_ta": req.tags_ta or [],
                "tags_te": req.tags_te or [],
                "tags_mr": req.tags_mr or [],
                "tags_bn": req.tags_bn or [],
                "tags_gu": req.tags_gu or [],
                "tags_kn": req.tags_kn or [],
                "intent_keywords": req.intent_keywords or [],
            }
            if emb:
                update_payload["embedding"] = emb
            ts_client.collections[LISTINGS_COLLECTION].documents[doc_id].update(update_payload)
        except Exception as e:
            logger.debug("Failed updating Typesense document for %s: %s", product_id, e)

    return {"message": "Multilingual tags updated successfully", "tags": dict(updated_tags)}


@router.post("/products/{product_id}/multilingual-tags/generate")
def generate_product_multilingual_tags(
    store_id: str = Path(...),
    product_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """Trigger on-demand local AI (Qwen) multilingual tag extraction."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT p.name, p.brand, c.name as category_name, p.description
                FROM products p
                JOIN categories c ON c.id = p.category_id
                WHERE p.id = %s;
                """,
                (product_id,),
            )
            prow = cur.fetchone()
            if not prow:
                raise NotFoundError("Product not found")

    extracted = extract_multilingual_tags(
        product_name=prow["name"],
        brand=prow.get("brand"),
        category=prow.get("category_name"),
        description=prow.get("description"),
    )

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO catalog.product_multilingual_tags (
                    product_id, tags_hi, tags_hinglish, tags_ta, tags_te, tags_mr,
                    tags_bn, tags_gu, tags_kn, intent_keywords, is_reviewed, updated_at
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, false, now())
                ON CONFLICT (product_id) DO UPDATE SET
                    tags_hi = EXCLUDED.tags_hi,
                    tags_hinglish = EXCLUDED.tags_hinglish,
                    tags_ta = EXCLUDED.tags_ta,
                    tags_te = EXCLUDED.tags_te,
                    tags_mr = EXCLUDED.tags_mr,
                    tags_bn = EXCLUDED.tags_bn,
                    tags_gu = EXCLUDED.tags_gu,
                    tags_kn = EXCLUDED.tags_kn,
                    intent_keywords = EXCLUDED.intent_keywords,
                    is_reviewed = false,
                    updated_at = now()
                RETURNING *;
                """,
                (
                    product_id,
                    extracted.get("tags_hi", []),
                    extracted.get("tags_hinglish", []),
                    extracted.get("tags_ta", []),
                    extracted.get("tags_te", []),
                    extracted.get("tags_mr", []),
                    extracted.get("tags_bn", []),
                    extracted.get("tags_gu", []),
                    extracted.get("tags_kn", []),
                    extracted.get("intent_keywords", []),
                ),
            )
            saved = cur.fetchone()

        try:
            ts_client = get_typesense_client()
            doc_id = f"{store_id}_{product_id}"
            emb_text = f"{prow['name']} {prow.get('brand') or ''} {' '.join(extracted.get('tags_hinglish', [])[:4])} {' '.join(extracted.get('intent_keywords', [])[:4])}"
            emb = generate_embedding(emb_text)
            update_payload = dict(extracted)
            if emb:
                update_payload["embedding"] = emb
            ts_client.collections[LISTINGS_COLLECTION].documents[doc_id].update(update_payload)
        except Exception as e:
            logger.debug("Failed updating Typesense document for %s: %s", product_id, e)

    return {"message": "Tags generated successfully via local Qwen", "tags": dict(saved)}

