import json
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, File, Form, HTTPException, Path, Query, Response, UploadFile
from pydantic import BaseModel, Field

from backend.catalog.import_service import (
    commit_import_job,
    get_csv_template,
    parse_and_match_csv,
)
from backend.core.auth import StoreContext, require_store_access
from backend.core.db import transaction
from backend.core.errors import ConflictError, NotFoundError, PlatformError
from backend.core.ids import new_id
from backend.core.outbox import emit
from backend.inventory.availability import compute_availability
from psycopg2.extras import Json

router = APIRouter(prefix="/api/stores/{store_id}", tags=["Store Catalog & Listings"])


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class ResolveRowItem(BaseModel):
    row_id: str
    action: str = Field(..., pattern=r"^(accept_suggestion|create_new|skip)$")
    product_id: Optional[str] = None


class ResolveImportRowsRequest(BaseModel):
    resolutions: List[ResolveRowItem]


class UpdateStoreProductRequest(BaseModel):
    price_paise: Optional[int] = Field(None, ge=1)
    online_price_paise: Optional[int] = Field(None, ge=1)
    listed: Optional[bool] = None
    max_online_qty: Optional[int] = Field(None, ge=0)
    online_buffer: Optional[int] = Field(None, ge=0)
    reorder_point: Optional[int] = Field(None, ge=0)
    reorder_qty: Optional[int] = Field(None, ge=0)
    active: Optional[bool] = None
    # Loose goods only (grams/ml): sizes sold online, and the counter's quick-weight buttons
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
# Import Endpoints
# ---------------------------------------------------------------------------

@router.get("/import/template")
def download_import_template(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Returns downloadable CSV template with standard catalog column headers."""
    content = get_csv_template()
    return Response(
        content=content,
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="cartpilot_inventory_template.csv"'},
    )


@router.post("/import/csv")
async def upload_catalog_csv(
    store_id: str = Path(...),
    file: UploadFile = File(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Uploads inventory CSV file, parses, validates, and runs catalog matching.
    Returns the created import_job with match summary.
    """
    content_bytes = await file.read()
    csv_text = content_bytes.decode("utf-8")

    job_id = new_id("imp")

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO import_jobs (
                    id, tenant_id, store_id, status, source, filename, total_rows, summary
                )
                VALUES (%s, %s, %s, 'processing', 'csv_upload', %s, 0, '{}'::jsonb)
                RETURNING *;
                """,
                (job_id, store_ctx.tenant_id, store_id, file.filename or "uploaded.csv"),
            )
            job = cur.fetchone()

        # Parse and match synchronously
        job = parse_and_match_csv(
            conn,
            tenant_id=store_ctx.tenant_id,
            store_id=store_id,
            job_id=job_id,
            csv_text=csv_text,
        )

    return {"message": "CSV uploaded and analyzed", "job": job}


@router.get("/import/jobs/{job_id}")
def get_import_job_details(
    store_id: str = Path(...),
    job_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Retrieves status and match summary counts for an import job."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM import_jobs WHERE id = %s AND store_id = %s;", (job_id, store_id))
            job = cur.fetchone()
            if not job:
                raise NotFoundError("Import job not found")

    return {"job": dict(job)}


@router.get("/import/jobs/{job_id}/rows")
def get_import_job_rows(
    store_id: str = Path(...),
    job_id: str = Path(...),
    match_type: Optional[str] = Query(None),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Retrieves rows for review (e.g. match_type=suggested)."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            query = "SELECT * FROM import_rows WHERE job_id = %s"
            params: List[Any] = [job_id]
            if match_type:
                query += " AND match_type = %s"
                params.append(match_type)
            query += " ORDER BY row_no ASC;"
            cur.execute(query, tuple(params))
            rows = [dict(r) for r in cur.fetchall()]

    return {"rows": rows, "total": len(rows)}


@router.post("/import/jobs/{job_id}/resolve")
def resolve_import_rows(
    req: ResolveImportRowsRequest,
    store_id: str = Path(...),
    job_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """Applies resolution decisions (accept_suggestion, create_new, skip) to suggested rows."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            for item in req.resolutions:
                update_fields = ["resolution = %s"]
                params = [item.action]
                if item.product_id:
                    update_fields.append("matched_product_id = %s")
                    params.append(item.product_id)
                params.extend([item.row_id, job_id])

                cur.execute(
                    f"UPDATE import_rows SET {', '.join(update_fields)} WHERE id = %s AND job_id = %s;",
                    tuple(params),
                )

    return {"message": f"Resolved {len(req.resolutions)} rows"}


@router.post("/import/jobs/{job_id}/commit")
def commit_catalog_import(
    store_id: str = Path(...),
    job_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Applies the import job to store inventory and master products.
    Idempotent.
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        committed_job = commit_import_job(
            conn,
            tenant_id=store_ctx.tenant_id,
            store_id=store_id,
            job_id=job_id,
        )

    return {"message": "Catalog import committed successfully", "job": committed_job}


# ---------------------------------------------------------------------------
# Store Products & Listings Endpoints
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
    """Lists store products with inventory stock, price, and listing configurations."""
    offset = (page - 1) * limit
    conditions = ["sp.store_id = %s"]
    params: List[Any] = [store_id]

    if q:
        conditions.append("(p.name ILIKE %s OR p.ean ILIKE %s OR p.brand ILIKE %s)")
        term = f"%{q}%"
        params.extend([term, term, term])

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
                LEFT JOIN stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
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


@router.patch("/products/{product_id}")
def update_store_product(
    req: UpdateStoreProductRequest,
    store_id: str = Path(...),
    product_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """Updates listing and pricing configuration for a product at this store."""
    update_data = req.dict(exclude_unset=True)
    if not update_data:
        return {"message": "No changes requested"}

    for key, label in (("pack_options", "pack sizes"), ("quick_weights", "quick weights")):
        if key in update_data:
            update_data[key] = Json(_clean_sizes(update_data[key], label)) if update_data[key] else None

    set_clauses = [f"{k} = %s" for k in update_data.keys()]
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
                    raise PlatformError("Pack sizes and quick weights are only for loose items sold by weight",
                                        code="NOT_LOOSE")
            cur.execute(
                "SELECT mrp_paise, price_paise, online_price_paise FROM store_products WHERE store_id = %s AND product_id = %s FOR UPDATE;",
                (store_id, product_id),
            )
            existing_row = cur.fetchone()
            if not existing_row:
                raise NotFoundError("Product not found in this store")

            # Validate Price <= MRP (C5)
            eff_mrp = update_data.get("mrp_paise") if "mrp_paise" in update_data else existing_row["mrp_paise"]
            eff_price = update_data.get("price_paise") if "price_paise" in update_data else existing_row["price_paise"]
            eff_online_price = update_data.get("online_price_paise") if "online_price_paise" in update_data else existing_row["online_price_paise"]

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

        emit(
            conn,
            "listing",
            f"{store_id}:{product_id}",
            "listing.changed",
            {"store_id": store_id, "tenant_id": store_ctx.tenant_id, "product_id": product_id},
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
    Emits listing.changed per updated product.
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
                        "listing.changed",
                        {"store_id": store_id, "tenant_id": store_ctx.tenant_id, "product_id": pid},
                    )

    return {"message": f"Updated listing status to {req.listed}", "count": len(target_ids)}
