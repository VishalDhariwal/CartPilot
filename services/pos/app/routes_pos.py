import re
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, Path, Query
from pydantic import BaseModel, Field

from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction
from cartpilot_common.errors import ConflictError, ForbiddenError, NotFoundError, PlatformError
from cartpilot_common.ids import new_id
from cartpilot_common.pricing import round_to_rupee
from cartpilot_common.activity import emit as log_activity
from cartpilot_common.outbox import emit
from services.pos.app.config import OUTBOX_SCHEMA
from services.pos.app.service import (
    MAX_LINE_QTY,
    OFFLINE_REVIEW_AGE,
    UPI_VPA_RE,
    price_bill,
    sale_with_items,
)

router = APIRouter(prefix="/api/stores/{store_id}/pos", tags=["Store POS"])


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class PosSaleItemRequest(BaseModel):
    product_id: str
    qty: Optional[int] = Field(None, gt=0)
    unit_price_paise: Optional[int] = Field(None, ge=1)
    price_override: bool = False
    entered_as: Optional[str] = Field("qty", pattern=r"^(qty|weight|amount|scale)$")
    requested_amount_paise: Optional[int] = Field(None, ge=1)


class PosQuoteRequest(BaseModel):
    items: List[PosSaleItemRequest] = Field(..., min_items=1)
    discount_paise: int = Field(0, ge=0)


class PosSaleRequest(PosQuoteRequest):
    client_txn_id: str = Field(..., min_length=1, description="Client-generated UUID; makes retries and offline sync idempotent")
    payment_mode: str = Field(..., pattern=r"^(cash|upi|card)$")
    order_id: Optional[str] = None
    expected_total_paise: Optional[int] = Field(None, ge=0)
    offline: bool = False
    sold_at: Optional[datetime] = None
    upi_confirmed: bool = False
    payment_ref: Optional[str] = Field(None, max_length=40)
    approval_id: Optional[str] = None


class PosReturnItem(BaseModel):
    pos_sale_item_id: str
    qty: int = Field(..., gt=0)


class PosReturnRequest(BaseModel):
    client_txn_id: str = Field(..., min_length=1)
    kind: str = Field(..., pattern=r"^(return|void)$")
    reason: str = Field(..., min_length=3, max_length=200)
    refund_mode: str = Field(..., pattern=r"^(cash|upi|card|none)$")
    restock: bool = True
    items: Optional[List[PosReturnItem]] = None
    approval_id: Optional[str] = None


class HeldBillItem(BaseModel):
    product_id: str
    qty: int
    name: Optional[str] = None
    unit_price_paise: Optional[int] = None


class SaveHeldBillRequest(BaseModel):
    held_id: str
    items: List[HeldBillItem]
    note: Optional[str] = None


class OfflineSyncBatchRequest(BaseModel):
    bills: List[PosSaleRequest]


# In-memory held bills per store (interrupted customer counter checkouts)
_held_bills_store: Dict[str, Dict[str, Dict[str, Any]]] = {}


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
    """Product lookup by barcode or search text, with today's price and stock."""
    if not ean and not q:
        raise PlatformError("Either barcode 'ean' or search term 'q' must be provided")

    conditions = ["sp.store_id = %s", "sp.active = true"]
    params: List[Any] = [store_id]
    order_clause = "sp.name ASC"
    recipe = None
    if ean:
        conditions.append("sp.ean = %s")
        params.append(ean.strip())
    else:
        raw_q = q.strip()
        from cartpilot_common.recipes import find_recipe_intent
        recipe = find_recipe_intent(raw_q)
        if recipe:
            rec_conditions = ["sp.name ILIKE %s" for _ in recipe["search_terms"][:8]]
            conditions.append(f"""(
                sp.name ILIKE %s OR sp.brand ILIKE %s OR ({' OR '.join(rec_conditions)})
            )""")
            term = f"%{raw_q}%"
            params.extend([term, term])
            for t in recipe["search_terms"][:8]:
                params.append(f"%{t}%")
            order_clause = "sp.name ASC"
        else:
            conditions.append("""(
                sp.name ILIKE %s OR sp.ean ILIKE %s OR sp.brand ILIKE %s OR sp.sku ILIKE %s
            )""")
            term = f"%{raw_q}%"
            params.extend([term, term, term, term])
            order_clause = """CASE 
                WHEN UPPER(sp.sku) = UPPER(%s) THEN 0 
                WHEN UPPER(sp.ean) = UPPER(%s) THEN 1
                WHEN sp.name ILIKE %s THEN 2
                ELSE 3 
            END, sp.name ASC"""
            params.extend([raw_q, raw_q, f"{raw_q}%"])

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT sp.product_id, sp.name, sp.brand, sp.ean, sp.unit, NULL AS pack_size,
                       sp.price_paise, sp.mrp_paise, sp.price_unit_qty, sp.quick_weights, sp.pack_options,
                       sp.sku, sp.sku AS store_sku, COALESCE(sl.on_hand, 0) AS on_hand
                FROM catalog.v_store_prices sp
                LEFT JOIN inventory.v_stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
                WHERE {" AND ".join(conditions)}
                ORDER BY {order_clause}
                LIMIT 20;
                """,
                tuple(params),
            )
            rows = [dict(r) for r in cur.fetchall()]
    return {"results": rows, "count": len(rows), "recipe": recipe}


@router.get("/config")
def pos_config(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Store-level POS configuration."""
    settings = store_ctx.store.get("settings") or {}
    vpa = settings.get("upi_vpa")
    return {
        "store_id": store_id,
        "currency": "INR",
        "upi_vpa": vpa,
        "upi_qr_configured": bool(vpa and UPI_VPA_RE.match(vpa)),
        "max_staff_discount_paise": int(settings.get("max_staff_discount_paise", 500)),
        "staff_can_override_price": bool(settings.get("staff_can_override_price", False)),
        "staff_can_return": bool(settings.get("staff_can_return", False)),
        "offline_max_age_days": 14,
    }


@router.get("/top-items")
def pos_top_items(
    store_id: str = Path(...),
    limit: int = Query(12, ge=1, le=50),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Top-selling items in this store in the last 30 days for fast picking."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT psi.product_id, COUNT(*) AS times_sold
                FROM pos.pos_sale_items psi
                JOIN pos.pos_sales ps ON ps.id = psi.pos_sale_id
                WHERE ps.store_id = %s AND ps.created_at >= now() - INTERVAL '30 days'
                GROUP BY psi.product_id
                ORDER BY times_sold DESC
                LIMIT %s;
                """,
                (store_id, limit),
            )
            pids = [r["product_id"] for r in cur.fetchall()]
            if not pids:
                cur.execute(
                    """
                    SELECT sp.product_id, sp.name, sp.brand, sp.unit, NULL AS pack_size,
                           sp.price_paise, sp.mrp_paise, sp.price_unit_qty, sp.quick_weights, sp.pack_options,
                           sp.sku, sp.sku AS store_sku, COALESCE(sl.on_hand, 0) AS on_hand
                    FROM catalog.v_store_prices sp
                    LEFT JOIN inventory.v_stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
                    WHERE sp.store_id = %s AND sp.active = true
                    ORDER BY sp.name ASC
                    LIMIT %s;
                    """,
                    (store_id, limit),
                )
                return {"items": [dict(r) for r in cur.fetchall()]}

            cur.execute(
                """
                SELECT sp.product_id, sp.name, sp.brand, sp.unit, NULL AS pack_size,
                       sp.price_paise, sp.mrp_paise, sp.price_unit_qty, sp.quick_weights, sp.pack_options,
                       sp.sku, sp.sku AS store_sku, COALESCE(sl.on_hand, 0) AS on_hand
                FROM catalog.v_store_prices sp
                LEFT JOIN inventory.v_stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
                WHERE sp.store_id = %s AND sp.product_id = ANY(%s);
                """,
                (store_id, pids),
            )
            rows = {r["product_id"]: dict(r) for r in cur.fetchall()}
            items = [rows[p] for p in pids if p in rows]
    return {"items": items}


@router.post("/quote")
def quote_pos_sale(
    req: PosQuoteRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Computes exact bill total, discounts, and GST breakdown without writing any rows.
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            bill = price_bill(cur, store_ctx, req.items, req.discount_paise)
    review = bill.pop("review", [])
    return {
        "bill": bill,
        "needs_review": bool(review),
        "review_reason": review,
    }


@router.post("/sales")
def create_pos_sale(
    req: PosSaleRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Records a counter sale. Idempotent on client_txn_id.
    Emits pos.sale_recorded into pos.outbox (Spec 17 §4.3).
    Inventory consumer asynchronously records SALE_POS stock movements.
    """
    now = datetime.now(timezone.utc)
    sold_at = now
    if req.offline:
        sold_at = req.sold_at or now
        if sold_at.tzinfo is None:
            sold_at = sold_at.replace(tzinfo=timezone.utc)
        if sold_at > now + timedelta(minutes=5):
            sold_at = now

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT id FROM pos.pos_sales WHERE store_id = %s AND client_txn_id = %s;", (store_id, req.client_txn_id))
            existing = cur.fetchone()
            if existing:
                sale = sale_with_items(cur, existing["id"])
                return {"message": "Sale already recorded", "idempotent": True, "sale": sale}

            allow_staff_discount = False
            if req.approval_id or (req.discount_paise and store_ctx.role not in ("owner", "manager")):
                staff_limit = int((store_ctx.store.get("settings") or {}).get("max_staff_discount_paise", 500))
                if req.approval_id or req.discount_paise > staff_limit:
                    if req.approval_id:
                        cur.execute(
                            """
                            SELECT id, kind, status, amount_paise, expires_at, used_at
                            FROM pos.approval_requests
                            WHERE id = %s AND store_id = %s FOR UPDATE;
                            """,
                            (req.approval_id, store_id),
                        )
                        appr = cur.fetchone()
                        if (
                            appr
                            and appr["kind"] == "discount_over_limit"
                            and appr["status"] == "approved"
                            and appr["used_at"] is None
                            and appr["expires_at"] > now
                            and (appr["amount_paise"] is None or appr["amount_paise"] == req.discount_paise)
                        ):
                            allow_staff_discount = True
                            cur.execute(
                                "UPDATE pos.approval_requests SET status = 'used', used_at = now() WHERE id = %s;",
                                (req.approval_id,),
                            )
                        else:
                            raise ForbiddenError("Approval is invalid, expired, or already used", code="INVALID_APPROVAL")
                    elif store_ctx.role not in ("owner", "manager"):
                        raise ForbiddenError("Discount exceeds staff limit without approval", code="DISCOUNT_LIMIT_EXCEEDED")

            bill = price_bill(
                cur,
                store_ctx,
                req.items,
                req.discount_paise,
                offline=req.offline,
                sold_at=sold_at,
                allow_staff_discount=allow_staff_discount,
            )
            review = list(bill["review"])

            if not req.offline and req.expected_total_paise is not None and req.expected_total_paise != bill["total_paise"]:
                raise ConflictError(
                    f"The bill changed: ₹{bill['total_paise']/100:.2f} now (screen showed ₹{req.expected_total_paise/100:.2f}). "
                    "Prices were updated. Check the bill with the customer.",
                    code="PRICE_CHANGED",
                    details={"bill": {k: v for k, v in bill.items() if k != "review"}},
                )
            if req.payment_mode == "upi" and not req.upi_confirmed:
                if req.offline:
                    review.append("UPI payment was not confirmed at the counter")
                else:
                    raise PlatformError("Confirm the UPI payment arrived before completing the sale", code="UPI_NOT_CONFIRMED")
            if req.offline and now - sold_at > OFFLINE_REVIEW_AGE:
                review.append(f"Offline bill synced {(now - sold_at).days} days after the sale")

            sale_id = new_id("pos")
            cur.execute(
                """
                INSERT INTO pos.pos_sales (
                    id, tenant_id, store_id, cashier_user_id, client_txn_id, total_paise, payment_mode, order_id,
                    sold_at, items_total_paise, discount_paise, round_off_paise, payment_ref, upi_confirmed,
                    price_source, needs_review, review_reason
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s);
                """,
                (
                    sale_id, store_ctx.tenant_id, store_id, store_ctx.user_id, req.client_txn_id,
                    bill["total_paise"], req.payment_mode, req.order_id,
                    sold_at, bill["items_total_paise"], bill["discount_paise"], bill["round_off_paise"],
                    (req.payment_ref or "").strip() or None, bool(req.upi_confirmed),
                    "offline_snapshot" if req.offline else "live", bool(review), "; ".join(review) or None,
                ),
            )
            for line in bill["lines"]:
                line["id"] = new_id("positem")
                cur.execute(
                    """
                    INSERT INTO pos.pos_sale_items (
                        id, pos_sale_id, tenant_id, store_id, product_id, qty, unit_price_paise, line_total_paise, tax_paise,
                        entered_as, requested_amount_paise, price_unit_qty, line_no, discount_paise,
                        cost_paise, cost_unit_qty
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s);
                    """,
                    (
                        line["id"], sale_id, store_ctx.tenant_id, store_id, line["product_id"], line["qty"], line["unit_price_paise"],
                        line["line_total_paise"], line["tax_paise"], line["entered_as"], line["requested_amount_paise"],
                        line["price_unit_qty"], line["line_no"], line["discount_paise"],
                        line["cost_paise"], line["cost_unit_qty"],
                    ),
                )

        # Emit pos.sale_recorded event into pos.outbox (Spec 17 §4.3)
        emit(
            conn,
            aggregate_type="pos_sale",
            aggregate_id=sale_id,
            event_type="pos.sale_recorded",
            payload={
                "sale_id": sale_id,
                "tenant_id": store_ctx.tenant_id,
                "store_id": store_id,
                "client_txn_id": req.client_txn_id,
                "sold_at": sold_at.isoformat() if sold_at else None,
                "offline": bool(req.offline),
                "cashier_user_id": store_ctx.user_id,
                "lines": [
                    {
                        "line_no": line["line_no"],
                        "product_id": line["product_id"],
                        "qty": line["qty"],
                        "cost_paise": line.get("cost_paise"),
                        "cost_unit_qty": line.get("cost_unit_qty", 1),
                    }
                    for line in bill["lines"]
                ],
            },
            schema=OUTBOX_SCHEMA,
        )

        with conn.cursor() as cur:
            sale_out = sale_with_items(cur, sale_id)

        short_code = sale_id[-4:].upper()
        actor = store_ctx.user_name or "Staff"
        log_activity(
            conn,
            store_ctx,
            action="sale_pos",
            summary=f"{actor} billed #{short_code} (₹{bill['total_paise']/100:.2f}, {req.payment_mode})",
            amount_paise=bill["total_paise"],
            entity_type="pos_sale",
            entity_id=sale_id,
            schema=OUTBOX_SCHEMA,
        )

    return {
        "message": "Sale recorded",
        "sale": sale_out,
        "needs_review": bool(review),
        "review_reason": review,
    }


@router.get("/sales")
def list_recent_sales(
    store_id: str = Path(...),
    limit: int = Query(30, ge=1, le=100),
    page: int = Query(1, ge=1),
    needs_review: Optional[bool] = Query(None),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Recent counter bills (paginated)."""
    offset = (page - 1) * limit
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            where = "store_id = %s" + (" AND needs_review = %s" if needs_review is not None else "")
            params: List[Any] = [store_id] + ([needs_review] if needs_review is not None else [])
            cur.execute(
                f"SELECT COUNT(*) AS cnt FROM pos.pos_sales WHERE {where};",
                tuple(params),
            )
            total = int((cur.fetchone() or {}).get("cnt") or 0)
            cur.execute(
                f"SELECT id FROM pos.pos_sales WHERE {where} ORDER BY COALESCE(sold_at, created_at) DESC LIMIT %s OFFSET %s;",
                (*params, limit, offset),
            )
            ids = [r["id"] for r in cur.fetchall()]
            sales = [sale_with_items(cur, sid) for sid in ids]
    return {
        "sales": sales,
        "total": total,
        "page": page,
        "limit": limit,
        "has_more": offset + len(sales) < total,
    }


@router.get("/sales/{sale_id}")
def get_single_sale(
    sale_id: str = Path(...),
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Get single sale with items."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            sale = sale_with_items(cur, sale_id)
            if sale["store_id"] != store_id:
                raise NotFoundError("Sale not found in this store")
    return {"sale": sale}


@router.post("/sales/{sale_id}/review")
def mark_sale_reviewed(
    sale_id: str = Path(...),
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """Manager marks flagged offline bill as reviewed."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE pos.pos_sales SET needs_review = false WHERE id = %s AND store_id = %s;",
                (sale_id, store_id),
            )
            if cur.rowcount == 0:
                raise NotFoundError("Bill not found")
        log_activity(
            conn,
            store_ctx,
            action="sale_reviewed",
            summary=f"{store_ctx.user_name or 'Manager'} reviewed flagged bill #{sale_id[-4:].upper()}",
            entity_type="pos_sale",
            entity_id=sale_id,
            schema=OUTBOX_SCHEMA,
        )
    return {"message": "Marked as reviewed"}


@router.post("/sales/{sale_id}/returns")
def return_or_void_sale(
    req: PosReturnRequest,
    sale_id: str = Path(...),
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Return items from a counter bill, or void the whole bill.
    Emits pos.return_recorded into pos.outbox (Spec 17 §4.3).
    """
    now = datetime.now(timezone.utc)
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            if store_ctx.role == "staff":
                settings = store_ctx.store.get("settings") or {}
                if not bool(settings.get("staff_can_return", False)):
                    expected_kind = "cancel_bill" if req.kind == "void" else "return"
                    if not req.approval_id:
                        raise ForbiddenError("Staff return/cancel requires owner approval", code="APPROVAL_REQUIRED")
                    cur.execute(
                        """
                        SELECT id, kind, status, expires_at, used_at
                        FROM pos.approval_requests
                        WHERE id = %s AND store_id = %s FOR UPDATE;
                        """,
                        (req.approval_id, store_id),
                    )
                    appr = cur.fetchone()
                    if (
                        not appr
                        or appr["kind"] != expected_kind
                        or appr["status"] != "approved"
                        or appr["used_at"] is not None
                        or appr["expires_at"] <= now
                    ):
                        raise ForbiddenError("Approval is invalid, expired, or already used", code="INVALID_APPROVAL")
                    cur.execute(
                        "UPDATE pos.approval_requests SET status = 'used', used_at = now() WHERE id = %s;",
                        (req.approval_id,),
                    )

            cur.execute("SELECT id FROM pos.pos_returns WHERE store_id = %s AND client_txn_id = %s;", (store_id, req.client_txn_id))
            if cur.fetchone():
                return {"message": "Already recorded", "idempotent": True, "sale": sale_with_items(cur, sale_id)}

            cur.execute("SELECT * FROM pos.pos_sales WHERE id = %s AND store_id = %s FOR UPDATE;", (sale_id, store_id))
            sale = cur.fetchone()
            if not sale:
                raise NotFoundError("Bill not found")
            sale = dict(sale)
            if sale.get("order_id"):
                raise ConflictError("This bill paid for an online order. Cancel or return it from Online orders.", code="ORDER_BILL")
            if sale["status"] == "voided":
                raise ConflictError("This bill is already voided", code="ALREADY_VOIDED")
            sold_at = sale.get("sold_at") or sale["created_at"]

            cur.execute("SELECT * FROM pos.pos_sale_items WHERE pos_sale_id = %s FOR UPDATE;", (sale_id,))
            lines = {r["id"]: dict(r) for r in cur.fetchall()}

            if req.kind == "void":
                if sale["status"] != "completed":
                    raise ConflictError("Part of this bill was already returned. Return the remaining items instead.", code="HAS_RETURNS")
                if now - sold_at > timedelta(hours=24):
                    raise ConflictError("Bills can only be voided within 24 hours. Record a return instead.", code="VOID_TOO_LATE")
                to_return = [(l, l["qty"]) for l in lines.values()]
                refund_total = int(sale["total_paise"])
            else:
                if not req.items:
                    raise PlatformError("Choose the items being returned", code="RETURN_ITEMS_MISSING")
                if now - sold_at > timedelta(days=30):
                    raise ConflictError("Returns are accepted up to 30 days after the bill", code="RETURN_TOO_LATE")
                to_return = []
                refund_total = 0
                for ri in req.items:
                    l = lines.get(ri.pos_sale_item_id)
                    if not l:
                        raise NotFoundError("That item isn't on this bill")
                    remaining = l["qty"] - l["returned_qty"]
                    if ri.qty > remaining:
                        raise ConflictError(f"Only {remaining} left to return on that line", code="RETURN_QTY_TOO_LARGE")
                    paid = l["line_total_paise"] - (l.get("discount_paise") or 0)
                    refund_total += (paid * ri.qty * 2 + l["qty"]) // (2 * l["qty"])
                    to_return.append((l, ri.qty))
                if req.refund_mode == "cash":
                    refund_total = round_to_rupee(refund_total)
            if req.refund_mode == "none":
                refund_total = 0

            return_id = new_id("ret")
            cur.execute(
                """
                INSERT INTO pos.pos_returns (
                    id, tenant_id, store_id, pos_sale_id, kind, reason, refund_paise, refund_mode,
                    restock, client_txn_id, created_by
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s);
                """,
                (
                    return_id, store_ctx.tenant_id, store_id, sale_id, req.kind, req.reason.strip(),
                    refund_total, req.refund_mode, req.restock, req.client_txn_id, store_ctx.user_id,
                ),
            )
            for l, q in to_return:
                paid = l["line_total_paise"] - (l.get("discount_paise") or 0)
                cur.execute(
                    """
                    INSERT INTO pos.pos_return_items (
                        id, tenant_id, store_id, pos_return_id, pos_sale_item_id, product_id, qty, refund_paise
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s);
                    """,
                    (
                        new_id("retitem"), store_ctx.tenant_id, store_id, return_id, l["id"], l["product_id"], q,
                        (paid * q * 2 + l["qty"]) // (2 * l["qty"]),
                    ),
                )
                cur.execute("UPDATE pos.pos_sale_items SET returned_qty = returned_qty + %s WHERE id = %s;", (q, l["id"]))

            cur.execute(
                "SELECT COALESCE(SUM(qty - returned_qty), 0) AS left_qty FROM pos.pos_sale_items WHERE pos_sale_id = %s;",
                (sale_id,),
            )
            left_qty = int(cur.fetchone()["left_qty"])
            new_status = "voided" if req.kind == "void" else ("returned" if left_qty == 0 else "partially_returned")
            cur.execute("UPDATE pos.pos_sales SET status = %s WHERE id = %s;", (new_status, sale_id))

        # Emit pos.return_recorded event into pos.outbox (Spec 17 §4.3)
        emit(
            conn,
            aggregate_type="pos_return",
            aggregate_id=return_id,
            event_type="pos.return_recorded",
            payload={
                "return_id": return_id,
                "tenant_id": store_ctx.tenant_id,
                "store_id": store_id,
                "sale_id": sale_id,
                "client_txn_id": req.client_txn_id,
                "created_by": store_ctx.user_id,
                "restock": bool(req.restock),
                "lines": [
                    {
                        "product_id": l["product_id"],
                        "qty": q,
                        "cost_paise": l.get("cost_paise"),
                        "cost_unit_qty": l.get("cost_unit_qty", 1),
                    }
                    for l, q in to_return
                ],
            },
            schema=OUTBOX_SCHEMA,
        )

        with conn.cursor() as cur:
            sale_out = sale_with_items(cur, sale_id)

        actor = store_ctx.user_name or ("Owner" if store_ctx.role == "owner" else "Staff")
        short_code = sale_id[-4:].upper()
        act = "bill_cancel" if req.kind == "void" else "bill_return"
        summary_action = "cancelled" if req.kind == "void" else "returned"
        log_activity(
            conn,
            store_ctx,
            action=act,
            summary=f"{actor} {summary_action} bill #{short_code} (₹{refund_total/100:.2f}): {req.reason.strip()}",
            amount_paise=refund_total,
            entity_type="pos_sale",
            entity_id=sale_id,
            schema=OUTBOX_SCHEMA,
        )

    return {
        "message": "Void recorded" if req.kind == "void" else "Return recorded",
        "return_id": return_id,
        "refund_paise": refund_total,
        "sale": sale_out,
    }


# ---------------------------------------------------------------------------
# Held Bills Endpoints (Fast in-memory counter draft parking)
# ---------------------------------------------------------------------------

@router.get("/held-bills")
def list_held_bills(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Lists held bills parked at the counter."""
    held_map = _held_bills_store.get(store_id, {})
    return {"held_bills": list(held_map.values())}


@router.post("/held-bills")
def save_held_bill(
    req: SaveHeldBillRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Parks an active counter bill so another customer can be served."""
    if store_id not in _held_bills_store:
        _held_bills_store[store_id] = {}
    data = {
        "held_id": req.held_id,
        "store_id": store_id,
        "items": [it.dict() for it in req.items],
        "note": req.note,
        "saved_at": datetime.now(timezone.utc).isoformat(),
        "cashier": store_ctx.user_name or "Staff",
    }
    _held_bills_store[store_id][req.held_id] = data
    return {"message": "Bill held", "held_bill": data}


@router.delete("/held-bills/{held_id}")
def delete_held_bill(
    held_id: str = Path(...),
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Deletes or resumes a held bill."""
    if store_id in _held_bills_store:
        _held_bills_store[store_id].pop(held_id, None)
    return {"message": "Held bill cleared"}


# ---------------------------------------------------------------------------
# Bulk Offline Sync Endpoint
# ---------------------------------------------------------------------------

@router.post("/sync")
def sync_offline_sales(
    req: OfflineSyncBatchRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Syncs a batch of offline counter sales recorded during internet outage.
    Idempotent by client_txn_id.
    """
    results = []
    for bill_req in req.bills:
        bill_req.offline = True
        try:
            res = create_pos_sale(bill_req, store_id=store_id, store_ctx=store_ctx)
            results.append({"client_txn_id": bill_req.client_txn_id, "status": "synced", "sale_id": res["sale"]["id"]})
        except Exception as e:
            results.append({"client_txn_id": bill_req.client_txn_id, "status": "error", "error": str(e)})

    return {"synced_count": sum(1 for r in results if r["status"] == "synced"), "results": results}
