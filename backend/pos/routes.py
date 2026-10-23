from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, Path, Query
from pydantic import BaseModel, Field

from backend.core.auth import StoreContext, require_store_access
from backend.core.db import transaction
from backend.core.errors import ConflictError, ForbiddenError, NotFoundError, PlatformError
from backend.core.ids import new_id
from backend.inventory.service import convert_reservations, record_movement

router = APIRouter(prefix="/api/stores/{store_id}/pos", tags=["Store POS"])


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class PosSaleItemRequest(BaseModel):
    product_id: str
    qty: int = Field(..., gt=0)
    unit_price_paise: Optional[int] = Field(None, ge=1)


class PosSaleRequest(BaseModel):
    client_txn_id: str = Field(..., min_length=1, description="Client-generated transaction UUID for offline idempotency")
    items: List[PosSaleItemRequest] = Field(..., min_items=1)
    payment_mode: str = Field(..., pattern=r"^(cash|upi|card)$")
    order_id: Optional[str] = None


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@router.get("/lookup")
def pos_product_lookup(
    store_id: str = Path(...),
    ean: Optional[str] = Query(None),
    q: Optional[str] = Query(None),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Rapid POS product lookup by EAN barcode or search query (typeahead fallback).
    Returns product info, counter price, and real-time on_hand stock.
    """
    if not ean and not q:
        raise PlatformError("Either barcode 'ean' or search term 'q' must be provided")

    conditions = ["sp.store_id = %s", "sp.active = true"]
    params: List[Any] = [store_id]

    if ean:
        conditions.append("p.ean = %s")
        params.append(ean.strip())
    elif q:
        conditions.append("(p.name ILIKE %s OR p.ean ILIKE %s OR p.brand ILIKE %s OR sp.store_sku ILIKE %s)")
        term = f"%{q.strip()}%"
        params.extend([term, term, term, term])

    where_sql = " AND ".join(conditions)

    with transaction(tenant_id=store_ctx.tenant_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT
                    p.id as product_id,
                    p.name,
                    p.brand,
                    p.ean,
                    p.unit,
                    p.pack_size,
                    sp.price_paise,
                    sp.mrp_paise,
                    sp.store_sku,
                    COALESCE(sl.on_hand, 0) as on_hand
                FROM store_products sp
                JOIN products p ON p.id = sp.product_id
                LEFT JOIN stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
                WHERE {where_sql}
                LIMIT 20;
                """,
                tuple(params),
            )
            rows = [dict(r) for r in cur.fetchall()]

    return {"results": rows, "count": len(rows)}


@router.post("/sales")
def create_pos_sale(
    req: PosSaleRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Records a counter sale in the store:
    - Idempotent on client_txn_id (safe network retries & offline queue sync).
    - If completing a 'reserve' online order, calls convert_reservations.
    - Otherwise calls record_movement(type='SALE_POS', allow_negative=True) per item.
    - Atomic transaction.
    """
    with transaction(tenant_id=store_ctx.tenant_id) as conn:
        with conn.cursor() as cur:
            # 1. Idempotency Check on (store_id, client_txn_id)
            cur.execute(
                """
                SELECT id, total_paise, payment_mode, order_id, created_at
                FROM pos_sales
                WHERE store_id = %s AND client_txn_id = %s;
                """,
                (store_id, req.client_txn_id),
            )
            existing = cur.fetchone()
            if existing:
                cur.execute(
                    """
                    SELECT psi.*, p.name as product_name
                    FROM pos_sale_items psi
                    JOIN products p ON p.id = psi.product_id
                    WHERE psi.pos_sale_id = %s;
                    """,
                    (existing["id"],),
                )
                items = [dict(r) for r in cur.fetchall()]
                return {
                    "message": "Sale already recorded (idempotent response)",
                    "sale": dict(existing),
                    "items": items,
                }

            # 2. Query product pricing, MRP, and taxes (C5 & C18)
            product_ids = [item.product_id for item in req.items]
            cur.execute(
                """
                SELECT sp.product_id, sp.price_paise, sp.mrp_paise, sp.cost_paise, sp.tax_rate_bps, p.name
                FROM store_products sp
                JOIN products p ON p.id = sp.product_id
                WHERE sp.store_id = %s AND sp.product_id = ANY(%s);
                """,
                (store_id, product_ids),
            )
            price_map = {r["product_id"]: dict(r) for r in cur.fetchall()}

            for item in req.items:
                if item.product_id not in price_map:
                    raise NotFoundError(f"Product {item.product_id} is not configured in this store")

            # 3. Calculate line totals and taxes (C18)
            total_paise = 0
            total_tax_paise = 0
            total_cgst_paise = 0
            total_sgst_paise = 0
            computed_lines = []

            for item in req.items:
                meta = price_map[item.product_id]
                unit_price = item.unit_price_paise if item.unit_price_paise is not None else meta["price_paise"]

                # Selling Above MRP Check (C5)
                mrp_paise = meta.get("mrp_paise")
                if mrp_paise and unit_price > mrp_paise:
                    raise ConflictError(
                        f"Selling price ₹{unit_price/100:.2f} cannot exceed Maximum Retail Price (MRP) ₹{mrp_paise/100:.2f}",
                        code="PRICE_ABOVE_MRP",
                    )

                # Price override requires manager+
                if unit_price != meta["price_paise"] and store_ctx.role == "staff":
                    raise ForbiddenError("Manager authorization required for price override", code="OVERRIDE_REQUIRES_MANAGER")

                line_total = unit_price * item.qty
                total_paise += line_total

                r_bps = int(meta.get("tax_rate_bps") or 0)
                if r_bps > 0:
                    base_paise = int(round((line_total * 10000.0) / (10000.0 + r_bps)))
                    tax_paise = line_total - base_paise
                else:
                    base_paise = line_total
                    tax_paise = 0

                cgst_paise = tax_paise // 2
                sgst_paise = tax_paise - cgst_paise

                total_tax_paise += tax_paise
                total_cgst_paise += cgst_paise
                total_sgst_paise += sgst_paise

                computed_lines.append({
                    "product_id": item.product_id,
                    "qty": item.qty,
                    "unit_price_paise": unit_price,
                    "line_total_paise": line_total,
                    "cost_paise": meta["cost_paise"],
                    "name": meta["name"],
                    "tax_rate_bps": r_bps,
                    "taxable_amount_paise": base_paise,
                    "cgst_paise": cgst_paise,
                    "sgst_paise": sgst_paise,
                    "tax_paise": tax_paise,
                })

            # 4. Insert POS sale record
            sale_id = new_id("pos")
            cur.execute(
                """
                INSERT INTO pos_sales (
                    id, tenant_id, store_id, cashier_user_id, client_txn_id,
                    total_paise, payment_mode, order_id
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING *;
                """,
                (
                    sale_id,
                    store_ctx.tenant_id,
                    store_id,
                    store_ctx.user_id,
                    req.client_txn_id,
                    total_paise,
                    req.payment_mode,
                    req.order_id,
                ),
            )
            sale_record = cur.fetchone()

            # 5. Insert POS sale items
            for line in computed_lines:
                cur.execute(
                    """
                    INSERT INTO pos_sale_items (
                        id, pos_sale_id, tenant_id, product_id, qty, unit_price_paise, line_total_paise, tax_paise
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s);
                    """,
                    (
                        new_id("positem"),
                        sale_id,
                        store_ctx.tenant_id,
                        line["product_id"],
                        line["qty"],
                        line["unit_price_paise"],
                        line["line_total_paise"],
                        line["tax_paise"],
                    ),
                )

        # 6. Apply stock movements
        if req.order_id:
            # Completing an existing 'reserve' order at counter
            convert_reservations(
                conn,
                order_id=req.order_id,
                actor_type="pos",
                actor_id=store_ctx.user_id,
            )
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE orders
                    SET status = 'COMPLETED', payment_status = 'paid', updated_at = now()
                    WHERE id = %s AND status = 'RESERVED';
                    """,
                    (req.order_id,),
                )
                cur.execute(
                    """
                    INSERT INTO order_events (order_id, tenant_id, from_status, to_status, actor_type, actor_id, note)
                    VALUES (%s, %s, 'RESERVED', 'COMPLETED', 'pos', %s, 'Paid at counter via POS sale');
                    """,
                    (req.order_id, store_ctx.tenant_id, store_ctx.user_id),
                )
        else:
            # Standard counter sale
            for line in computed_lines:
                record_movement(
                    conn,
                    tenant_id=store_ctx.tenant_id,
                    store_id=store_id,
                    product_id=line["product_id"],
                    qty_delta=-line["qty"],
                    type="SALE_POS",
                    idempotency_key=f"pos:{req.client_txn_id}:{line['product_id']}",
                    ref_type="pos_sale",
                    ref_id=sale_id,
                    actor_type="pos",
                    actor_id=store_ctx.user_id,
                    unit_cost_paise=line["cost_paise"],
                    allow_negative=True,
                )

    return {
        "message": "Sale completed successfully",
        "sale": dict(sale_record),
        "items": computed_lines,
        "tax_summary": {
            "total_tax_paise": total_tax_paise,
            "cgst_paise": total_cgst_paise,
            "sgst_paise": total_sgst_paise,
        },
    }
