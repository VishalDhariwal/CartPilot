import json
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, File, Form, HTTPException, Path, Query, Response, UploadFile
from pydantic import BaseModel, Field

from services.catalog.app.import_service import (
    commit_import_job,
    get_csv_template,
    normalize_product_key,
    parse_and_match_csv,
    parse_stock,
    parse_tax_rate_bps,
    parse_unit,
)
from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction
from cartpilot_common.errors import ConflictError, NotFoundError, PlatformError
from cartpilot_common.ids import new_id
from cartpilot_common.money import rupees_to_paise
from cartpilot_common.activity import emit as log_activity
from cartpilot_common.availability import compute_availability
from cartpilot_common.outbox import emit
from services.core.app.clients.inventory_client import inventory_client
from psycopg2.extras import Json

router = APIRouter(prefix="/api/stores/{store_id}", tags=["Store Catalog & Listings"])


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

class ResolveRowItem(BaseModel):
    row_id: str
    action: str = Field(..., pattern=r"^(accept_suggestion|create_new|skip)$")
    product_id: Optional[str] = None


class UpdateProductSkuRequest(BaseModel):
    sku: str = Field(..., min_length=7, max_length=35)


class MoveProductFamilyRequest(BaseModel):
    product_id: str
    target_family_id: str


class SkuCategoryRequest(BaseModel):
    code: str = Field(..., min_length=3, max_length=3)
    name: str = Field(..., min_length=1)
    sort: Optional[int] = 0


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
    mrp_paise: Optional[int] = Field(None, ge=1)
    # cost per piece, or per kg/L for loose goods (cost_unit_qty follows the product's price_unit_qty)
    cost_paise: Optional[int] = Field(None, ge=1)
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
    Add a single product to store catalog with optional opening stock (Spec 13 §1.1).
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
            from services.catalog.app.sku import assign_sku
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

            # 5. Opening stock
            if stock_base > 0:
                cid = req.client_request_id or new_id("req")
                inventory_client.record_movement(
                    conn,
                    tenant_id=store_ctx.tenant_id,
                    store_id=store_id,
                    product_id=target_product_id,
                    movement_type="OPENING",
                    delta=stock_base,
                    idempotency_key=f"add:{store_id}:{target_product_id}:{cid}",
                    notes="Opening stock on item add",
                )

            emit(
                conn,
                "listing",
                f"{store_id}:{target_product_id}",
                "listing.changed",
                {"store_id": store_id, "tenant_id": store_ctx.tenant_id, "product_id": target_product_id},
            )

            # Emit catalog.item_added event (Spec 17 §4.3)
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
                },
                schema="core",
            )

            stock_fmt = f"{stock_base / 1000.0:g} kg" if stored_unit == "g" else (f"{stock_base / 1000.0:g} L" if stored_unit == "ml" else f"{stock_base} pcs")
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
                LEFT JOIN stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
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
                "listing.changed",
                {"store_id": store_id, "tenant_id": store_ctx.tenant_id, "product_id": product_id},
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
                "listing",
                f"{store_id}:{product_id}",
                "listing.changed",
                {"store_id": store_id, "tenant_id": store_ctx.tenant_id, "product_id": product_id},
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
# Canonical SKU Management Endpoints (Spec 15 §B5)
# ---------------------------------------------------------------------------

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
    from services.catalog.app.sku import assign_sku, validate_sku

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
                "listing.changed",
                {"store_id": store_id, "tenant_id": store_ctx.tenant_id, "product_id": product_id},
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
    from services.catalog.app.sku import variant_for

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
    from services.catalog.app.sku import assign_sku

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

