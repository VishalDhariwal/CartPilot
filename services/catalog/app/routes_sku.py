"""
services.catalog.app.routes_sku
Canonical SKU & Product Family Endpoints (Spec 15 §B, Spec 17 §5, Track C2)
"""

from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, Path
from pydantic import BaseModel, Field

from cartpilot_common.activity import emit as log_activity
from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction
from cartpilot_common.errors import ConflictError, NotFoundError, PlatformError
from cartpilot_common.outbox import emit
from services.catalog.app.sku import assign_sku, validate_sku, variant_for

router = APIRouter(prefix="/api/stores/{store_id}", tags=["Catalog SKUs"])


class UpdateProductSkuRequest(BaseModel):
    sku: str = Field(..., min_length=7, max_length=35)


class MoveProductFamilyRequest(BaseModel):
    product_id: str
    target_family_id: str


class SkuCategoryRequest(BaseModel):
    code: str = Field(..., min_length=3, max_length=3)
    name: str = Field(..., min_length=1)
    sort: Optional[int] = 0


@router.get("/products/{product_id}/sku")
def get_product_sku_details(
    store_id: str = Path(...),
    product_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Returns canonical SKU details, product family, and aliases for a product (Spec 15 §B5).
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT ts.sku, ts.variant, ts.created_at,
                       pf.id as family_id, pf.category_code, pf.family_no, pf.name as family_name, pf.brand
                FROM tenant_skus ts
                JOIN product_families pf ON pf.id = ts.family_id
                WHERE ts.tenant_id = %s AND ts.product_id = %s AND ts.retired_at IS NULL;
                """,
                (store_ctx.tenant_id, product_id),
            )
            sku_row = cur.fetchone()

            cur.execute(
                "SELECT alias FROM sku_aliases WHERE tenant_id = %s AND product_id = %s ORDER BY created_at DESC;",
                (store_ctx.tenant_id, product_id),
            )
            aliases = [r["alias"] for r in cur.fetchall()]

    if not sku_row:
        return {"sku": None, "variant": None, "family": None, "aliases": aliases}

    return {
        "sku": sku_row["sku"],
        "variant": sku_row["variant"],
        "created_at": sku_row["created_at"].isoformat() if sku_row.get("created_at") else None,
        "family": {
            "id": sku_row["family_id"],
            "category_code": sku_row["category_code"],
            "family_no": sku_row["family_no"],
            "name": sku_row["family_name"],
            "brand": sku_row["brand"],
        },
        "aliases": aliases,
    }


@router.put("/products/{product_id}/sku")
def update_product_sku(
    req: UpdateProductSkuRequest,
    store_id: str = Path(...),
    product_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Updates a product's SKU with validation, archiving old SKU to aliases (Spec 15 §B5).
    """
    clean_sku = req.sku.strip().upper()
    if not validate_sku(clean_sku):
        raise PlatformError("Invalid SKU format. Must match CATEGORY-001-VARIANT", code="INVALID_SKU_FORMAT")

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            # Check old SKU
            cur.execute(
                "SELECT sku FROM tenant_skus WHERE tenant_id = %s AND product_id = %s AND retired_at IS NULL;",
                (store_ctx.tenant_id, product_id),
            )
            old_row = cur.fetchone()
            old_sku = old_row["sku"] if old_row else None

            # Check if target SKU is already taken by another product in this tenant
            cur.execute(
                "SELECT product_id FROM tenant_skus WHERE tenant_id = %s AND sku = %s AND retired_at IS NULL;",
                (store_ctx.tenant_id, clean_sku),
            )
            taken = cur.fetchone()
            if taken and taken["product_id"] != product_id:
                raise ConflictError("SKU is already in use by another product in this business", code="SKU_ALREADY_IN_USE")

            # Assign new SKU
            assigned = assign_sku(conn, store_ctx.tenant_id, product_id, sku_override=clean_sku)

            # Record old SKU as alias
            if old_sku and old_sku != assigned:
                cur.execute(
                    """
                    INSERT INTO sku_aliases (tenant_id, alias, product_id)
                    VALUES (%s, %s, %s)
                    ON CONFLICT DO NOTHING;
                    """,
                    (store_ctx.tenant_id, old_sku, product_id),
                )

            # Sync store_products
            cur.execute(
                "UPDATE store_products SET store_sku = %s, updated_at = now() WHERE tenant_id = %s AND product_id = %s;",
                (assigned, store_ctx.tenant_id, product_id),
            )

            emit(
                conn,
                "listing",
                f"{store_id}:{product_id}",
                "catalog.listing_updated",
                {"store_id": store_id, "tenant_id": store_ctx.tenant_id, "product_id": product_id},
                schema="catalog",
            )

            actor = store_ctx.user_name or "Staff"
            log_activity(
                conn,
                store_ctx,
                action="item_edit",
                summary=f"{actor} changed SKU from {old_sku or 'none'} to {assigned}",
                entity_type="product",
                entity_id=product_id,
            )

    return {"message": "SKU updated successfully", "sku": assigned}


@router.post("/sku/move-family")
def move_product_family(
    req: MoveProductFamilyRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Moves a product to another product family (merging families) (Spec 15 §B5).
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            # Check target family exists
            cur.execute(
                "SELECT id, category_code, family_no, name FROM product_families WHERE id = %s AND tenant_id = %s;",
                (req.target_family_id, store_ctx.tenant_id),
            )
            fam = cur.fetchone()
            if not fam:
                raise NotFoundError("Target product family not found", code="FAMILY_NOT_FOUND")

            # Check product details
            cur.execute(
                "SELECT id, name, unit, pack_size FROM products WHERE id = %s;",
                (req.product_id,),
            )
            prod = cur.fetchone()
            if not prod:
                raise NotFoundError("Product not found")

            # Check old SKU
            cur.execute(
                "SELECT sku FROM tenant_skus WHERE tenant_id = %s AND product_id = %s AND retired_at IS NULL;",
                (store_ctx.tenant_id, req.product_id),
            )
            old_row = cur.fetchone()
            old_sku = old_row["sku"] if old_row else None

            # Calculate new SKU under target family
            variant = variant_for(
                unit=prod.get("unit"),
                pack_size_g_or_ml=float(prod["pack_size"]) if prod.get("pack_size") is not None else None,
                product_name=prod["name"],
            )
            new_sku = f"{fam['category_code']}-{fam['family_no']:03d}-{variant}"

            # If conflict, append V2
            cur.execute(
                "SELECT product_id FROM tenant_skus WHERE tenant_id = %s AND sku = %s AND retired_at IS NULL;",
                (store_ctx.tenant_id, new_sku),
            )
            clash = cur.fetchone()
            if clash and clash["product_id"] != req.product_id:
                new_sku = f"{new_sku}-V2"

            # Retire old SKU
            cur.execute(
                "UPDATE tenant_skus SET retired_at = now() WHERE tenant_id = %s AND product_id = %s AND retired_at IS NULL;",
                (store_ctx.tenant_id, req.product_id),
            )

            # Insert new SKU
            cur.execute(
                """
                INSERT INTO tenant_skus (tenant_id, sku, product_id, family_id, variant)
                VALUES (%s, %s, %s, %s, %s)
                ON CONFLICT (tenant_id, sku) DO UPDATE SET retired_at = NULL, product_id = EXCLUDED.product_id;
                """,
                (store_ctx.tenant_id, new_sku, req.product_id, req.target_family_id, variant),
            )

            # Record old SKU as alias
            if old_sku and old_sku != new_sku:
                cur.execute(
                    """
                    INSERT INTO sku_aliases (tenant_id, alias, product_id)
                    VALUES (%s, %s, %s)
                    ON CONFLICT DO NOTHING;
                    """,
                    (store_ctx.tenant_id, old_sku, req.product_id),
                )

            cur.execute(
                "UPDATE store_products SET store_sku = %s, updated_at = now() WHERE tenant_id = %s AND product_id = %s;",
                (new_sku, store_ctx.tenant_id, req.product_id),
            )

            actor = store_ctx.user_name or "Staff"
            log_activity(
                conn,
                store_ctx,
                action="item_edit",
                summary=f"{actor} moved product to family '{fam['name']}' (New SKU: {new_sku})",
                entity_type="product",
                entity_id=req.product_id,
            )

    return {"message": "Product moved to family", "sku": new_sku, "family_name": fam["name"]}


@router.get("/sku-categories")
def list_sku_categories(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Returns platform SKU category codes (Spec 15 §B2 & §B5).
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT code, name, sort FROM sku_categories ORDER BY sort ASC, code ASC;")
            categories = [dict(r) for r in cur.fetchall()]
    return {"categories": categories}


@router.post("/sku-categories")
def save_sku_category(
    req: SkuCategoryRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Adds or updates a category code label (Spec 15 §B5).
    """
    code = req.code.strip().upper()
    if len(code) != 3 or not code.isalpha():
        raise PlatformError("Category code must be exactly 3 uppercase letters", code="INVALID_CATEGORY_CODE")

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO sku_categories (code, name, sort)
                VALUES (%s, %s, %s)
                ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, sort = COALESCE(EXCLUDED.sort, sku_categories.sort)
                RETURNING *;
                """,
                (code, req.name.strip(), req.sort or 0),
            )
            saved = cur.fetchone()

    return {"message": "Category code saved", "category": dict(saved)}


@router.post("/sku/regenerate-missing")
def regenerate_missing_skus(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Regenerates SKUs for items without one in this tenant (Spec 15 §B5).
    Never renumbers items that already have SKUs.
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT DISTINCT sp.product_id
                FROM store_products sp
                LEFT JOIN tenant_skus ts ON ts.tenant_id = sp.tenant_id AND ts.product_id = sp.product_id AND ts.retired_at IS NULL
                WHERE sp.tenant_id = %s AND ts.sku IS NULL;
                """,
                (store_ctx.tenant_id,),
            )
            missing = [r["product_id"] for r in cur.fetchall()]

            count = 0
            for pid in missing:
                assign_sku(conn, store_ctx.tenant_id, pid)
                count += 1

            if count > 0:
                actor = store_ctx.user_name or "Staff"
                log_activity(
                    conn,
                    store_ctx,
                    action="item_edit",
                    summary=f"{actor} generated missing SKUs for {count} products",
                    entity_type="store",
                    entity_id=store_id,
                )

    return {"message": f"Successfully generated {count} missing SKUs", "count": count}
