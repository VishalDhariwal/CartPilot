import re
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, Path, Query
from pydantic import BaseModel, Field

from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction
from cartpilot_common.errors import ConflictError, ForbiddenError, NotFoundError, PlatformError
from cartpilot_common.ids import new_id
from cartpilot_common.pricing import (
    allocate_discount,
    calculate_tax_breakdown,
    line_total as calc_line_total,
    qty_from_amount,
    round_to_rupee,
)
from cartpilot_common.activity import emit as log_activity
from cartpilot_common.outbox import emit
from services.core.app.clients.inventory_client import inventory_client

router = APIRouter(prefix="/api/stores/{store_id}/pos", tags=["Store POS"])

# A typo guard, not a business rule: one line can't exceed 1,000,000 base units (1,000 kg / 1,000 L / 1M pieces).
MAX_LINE_QTY = 1_000_000
# Offline bills older than this are still recorded (the money was taken) but flagged for review.
OFFLINE_REVIEW_AGE = timedelta(days=14)
UPI_VPA_RE = re.compile(r"^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$")


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class PosSaleItemRequest(BaseModel):
    product_id: str
    # Pieces for packets; grams/ml for loose goods. Not needed when entered_as='amount'.
    qty: Optional[int] = Field(None, gt=0)
    # Only used when price_override=True (manager+), or as the price-at-sale snapshot of an offline bill.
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
    # The total the cashier showed the customer. Live bills must match the server's total exactly.
    expected_total_paise: Optional[int] = Field(None, ge=0)
    # Offline bills: when the sale happened on the counter device, and that prices are the snapshot taken then.
    offline: bool = False
    sold_at: Optional[datetime] = None
    # UPI: the cashier confirmed the money arrived (sound box / UPI app), optionally with the UTR's last digits.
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
    # False for damaged / expired goods: they come back into the ledger and are written off immediately.
    restock: bool = True
    items: Optional[List[PosReturnItem]] = None  # required for kind='return'; ignored for 'void'
    approval_id: Optional[str] = None


# ---------------------------------------------------------------------------
# Pricing (shared by quote and sale, so the screen and the record can't disagree)
# ---------------------------------------------------------------------------

def _price_at(cur, store_id: str, product_id: str, at: datetime) -> Optional[Dict[str, int]]:
    cur.execute(
        """
        SELECT price_paise, price_unit_qty FROM price_history
        WHERE store_id = %s AND product_id = %s AND valid_from <= %s
        ORDER BY valid_from DESC LIMIT 1;
        """,
        (store_id, product_id, at),
    )
    r = cur.fetchone()
    return dict(r) if r else None


def _price_bill(
    cur,
    store_ctx: StoreContext,
    items: List[PosSaleItemRequest],
    discount_paise: int,
    *,
    offline: bool = False,
    sold_at: Optional[datetime] = None,
    allow_staff_discount: bool = False,
) -> Dict[str, Any]:
    """
    Returns the authoritative bill:
      line_total   = round_half_up(qty × price / price_unit_qty)   (amount entry: the requested rupees
                     when within ±1 paise of that formula)
      items_total  = Σ line_total
      discount     = bill discount, split across lines in proportion to line totals (for GST)
      total        = round_to_rupee(items_total − discount); round_off = total − (items_total − discount)
    Live bills always use today's price list (a price change can't silently fail a staff bill).
    Offline bills keep the price the device used; mismatches with the price list at that time are
    recorded and flagged for review instead of rejected, because the money was already taken.
    """
    store_id = store_ctx.store_id
    settings = store_ctx.store.get("settings") or {}
    is_manager = store_ctx.role in ("owner", "manager")
    review: List[str] = []

    product_ids = list({it.product_id for it in items})
    cur.execute(
        """
        SELECT sp.product_id, sp.price_paise, sp.mrp_paise, sp.cost_paise, sp.cost_unit_qty,
               sp.tax_rate_bps, sp.price_unit_qty, p.name, p.unit
        FROM store_products sp
        JOIN products p ON p.id = sp.product_id
        WHERE sp.store_id = %s AND sp.product_id = ANY(%s);
        """,
        (store_id, product_ids),
    )
    meta_map = {r["product_id"]: dict(r) for r in cur.fetchall()}

    lines: List[Dict[str, Any]] = []
    for idx, item in enumerate(items):
        meta = meta_map.get(item.product_id)
        if not meta:
            raise NotFoundError(f"Product {item.product_id} is not set up in this store", code="PRODUCT_NOT_IN_STORE")
        is_piece = meta["unit"] == "piece"
        entered_as = item.entered_as or "qty"
        if is_piece and entered_as != "qty":
            raise PlatformError(f"'{meta['name']}' is sold per piece, so it can't be sold by weight or amount", code="INVALID_ENTRY_MODE")

        # --- price for this line
        price_unit_qty = int(meta["price_unit_qty"] or 1)
        unit_price = int(meta["price_paise"])
        if item.price_override:
            if item.unit_price_paise is None:
                raise PlatformError("A price override needs the new price", code="OVERRIDE_PRICE_MISSING")
            if not is_manager:
                if offline:
                    review.append(f"{meta['name']}: price changed at the counter by a staff member while offline")
                else:
                    raise ForbiddenError("Only a manager can change a price at the counter", code="OVERRIDE_REQUIRES_MANAGER")
            unit_price = int(item.unit_price_paise)
        elif offline and item.unit_price_paise is not None:
            unit_price = int(item.unit_price_paise)
            at = sold_at or datetime.now(timezone.utc)
            listed = _price_at(cur, store_id, item.product_id, at)
            if listed and (listed["price_paise"] != unit_price or listed["price_unit_qty"] != price_unit_qty):
                review.append(
                    f"{meta['name']}: offline bill used ₹{unit_price/100:.2f} but the price list at that time was "
                    f"₹{listed['price_paise']/100:.2f}"
                )
        if is_piece and meta["mrp_paise"] and unit_price > meta["mrp_paise"]:
            msg = f"{meta['name']}: ₹{unit_price/100:.2f} is above the MRP ₹{meta['mrp_paise']/100:.2f}"
            if offline:
                review.append(msg)
            else:
                raise ConflictError(msg, code="PRICE_ABOVE_MRP")

        # --- quantity and line total
        requested = None
        if entered_as == "amount":
            if not item.requested_amount_paise:
                raise PlatformError(f"Enter the amount for '{meta['name']}'", code="AMOUNT_MISSING")
            requested = int(item.requested_amount_paise)
            qty = qty_from_amount(requested, unit_price, price_unit_qty)
            if qty <= 0:
                raise PlatformError(f"₹{requested/100:.2f} buys less than 1 g of '{meta['name']}'", code="AMOUNT_TOO_SMALL")
            formula_total = calc_line_total(qty, unit_price, price_unit_qty)
            total = requested if abs(requested - formula_total) <= 1 else formula_total
        else:
            if not item.qty:
                raise PlatformError(f"Enter the quantity for '{meta['name']}'", code="QTY_MISSING")
            qty = int(item.qty)
            total = calc_line_total(qty, unit_price, price_unit_qty)
        if qty > MAX_LINE_QTY:
            raise PlatformError(f"Quantity for '{meta['name']}' looks wrong ({qty}). Check the entry.", code="QTY_TOO_LARGE")

        lines.append({
            "line_no": idx + 1,
            "product_id": item.product_id,
            "name": meta["name"],
            "unit": meta["unit"],
            "qty": qty,
            "price_unit_qty": price_unit_qty,
            "unit_price_paise": unit_price,
            "price_overridden": bool(item.price_override),
            "entered_as": entered_as,
            "requested_amount_paise": requested,
            "line_total_paise": total,
            "cost_paise": meta["cost_paise"],
            "cost_unit_qty": int(meta["cost_unit_qty"] or 1),
            "tax_rate_bps": int(meta["tax_rate_bps"] or 0),
        })

    items_total = sum(l["line_total_paise"] for l in lines)

    # --- bill discount ("₹2 kam kar do")
    if discount_paise > items_total:
        raise PlatformError("Discount can't be more than the bill", code="DISCOUNT_TOO_LARGE")
    staff_limit = int(settings.get("max_staff_discount_paise", 500))  # store setting; default ₹5
    if discount_paise and not is_manager and not allow_staff_discount and discount_paise > staff_limit:
        if offline:
            review.append(f"Staff discount ₹{discount_paise/100:.2f} is above the store limit ₹{staff_limit/100:.2f}")
        else:
            raise ForbiddenError(
                f"Staff can give up to ₹{staff_limit/100:.0f} off a bill. Ask a manager for more.",
                code="DISCOUNT_REQUIRES_MANAGER",
            )
    shares = allocate_discount([l["line_total_paise"] for l in lines], discount_paise)

    tax_total = cgst_total = sgst_total = 0
    for l, d in zip(lines, shares):
        l["discount_paise"] = d
        net = l["line_total_paise"] - d
        taxable, tax, cgst, sgst = calculate_tax_breakdown(net, l["tax_rate_bps"])
        l.update({"taxable_amount_paise": taxable, "tax_paise": tax, "cgst_paise": cgst, "sgst_paise": sgst})
        tax_total += tax
        cgst_total += cgst
        sgst_total += sgst

    net_total = items_total - discount_paise
    total = round_to_rupee(net_total)
    return {
        "lines": lines,
        "items_total_paise": items_total,
        "discount_paise": discount_paise,
        "round_off_paise": total - net_total,
        "total_paise": total,
        "tax_summary": {"total_tax_paise": tax_total, "cgst_paise": cgst_total, "sgst_paise": sgst_total},
        "review": review,
    }


def _sale_with_items(cur, sale_id: str) -> Dict[str, Any]:
    cur.execute("SELECT * FROM pos_sales WHERE id = %s;", (sale_id,))
    sale = dict(cur.fetchone())
    cur.execute(
        """
        SELECT psi.*, p.name AS product_name, p.unit
        FROM pos_sale_items psi JOIN products p ON p.id = psi.product_id
        WHERE psi.pos_sale_id = %s
        ORDER BY psi.line_no NULLS LAST, psi.id;
        """,
        (sale_id,),
    )
    sale["items"] = [dict(r) for r in cur.fetchall()]
    return sale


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
    order_clause = "p.name ASC"
    if ean:
        conditions.append("p.ean = %s")
        params.append(ean.strip())
    else:
        raw_q = q.strip()
        conditions.append("""(
            p.name ILIKE %s OR p.ean ILIKE %s OR p.brand ILIKE %s OR sp.store_sku ILIKE %s
            OR EXISTS (
                SELECT 1 FROM sku_aliases sa
                WHERE sa.tenant_id = sp.tenant_id AND sa.product_id = sp.product_id AND sa.alias ILIKE %s
            )
        )""")
        term = f"%{raw_q}%"
        params.extend([term, term, term, term, term])
        order_clause = """CASE 
            WHEN UPPER(sp.store_sku) = UPPER(%s) THEN 0 
            WHEN UPPER(p.ean) = UPPER(%s) THEN 1
            WHEN p.name ILIKE %s THEN 2
            ELSE 3 
        END, p.name ASC"""
        params.extend([raw_q, raw_q, f"{raw_q}%"])

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT p.id AS product_id, p.name, p.brand, p.ean, p.unit, p.pack_size,
                       sp.price_paise, sp.mrp_paise, sp.price_unit_qty, sp.quick_weights, sp.pack_options,
                       sp.store_sku, sp.store_sku AS sku, COALESCE(sl.on_hand, 0) AS on_hand
                FROM store_products sp
                JOIN products p ON p.id = sp.product_id
                LEFT JOIN stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
                WHERE {" AND ".join(conditions)}
                ORDER BY {order_clause}
                LIMIT 20;
                """,
                tuple(params),
            )
            rows = [dict(r) for r in cur.fetchall()]
    return {"results": rows, "count": len(rows)}


@router.get("/config")
def get_pos_config(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Counter settings. upi_vpa is ONLY the UPI ID the owner entered in Settings; when it's missing the
    counter must not show a payment QR (a guessed ID could send customers' money to a stranger).
    """
    store = store_ctx.store
    settings = store.get("settings") or {}
    vpa = (settings.get("upi_vpa") or "").strip()
    return {
        "store_id": store_id,
        "store_name": store.get("name"),
        "store_phone": store.get("phone"),
        "upi_vpa": vpa if UPI_VPA_RE.match(vpa) else None,
        "upi_payee_name": settings.get("upi_payee_name") or store.get("name"),
        "max_staff_discount_paise": int(settings.get("max_staff_discount_paise", 500)),
        "print_sku_on_receipt": bool(settings.get("print_sku_on_receipt", False)),
        "settings": settings,
        "role": store_ctx.role,
    }


@router.get("/top-items")
def get_pos_top_items(
    store_id: str = Path(...),
    limit: int = Query(40, ge=1, le=100),
    category_id: Optional[str] = Query(None),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Quick-tap grid: this store's products ranked by how many bills they appeared on in the last
    30 days (bill count, not quantity — so 50 kg of atta doesn't outrank 200 biscuit packets).
    """
    conditions = ["sp.store_id = %s", "sp.active = true"]
    params: List[Any] = [store_id]
    if category_id:
        conditions.append("p.category_id = %s")
        params.append(category_id)

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT p.id AS product_id, p.name, p.brand, p.ean, p.unit, p.pack_size, p.category_id, p.images,
                       c.name AS category_name, sp.price_paise, sp.mrp_paise, sp.price_unit_qty,
                       sp.quick_weights, sp.pack_options, sp.store_sku,
                       COALESCE(sl.on_hand, 0) AS on_hand, COALESCE(sales.bills, 0) AS bills_30d
                FROM store_products sp
                JOIN products p ON p.id = sp.product_id
                JOIN categories c ON c.id = p.category_id
                LEFT JOIN stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
                LEFT JOIN (
                    SELECT psi.product_id, COUNT(DISTINCT psi.pos_sale_id) AS bills
                    FROM pos_sale_items psi
                    JOIN pos_sales ps ON ps.id = psi.pos_sale_id
                    WHERE ps.store_id = %s
                      AND COALESCE(ps.sold_at, ps.created_at) >= now() - interval '30 days'
                      AND ps.status <> 'voided'
                    GROUP BY psi.product_id
                ) sales ON sales.product_id = sp.product_id
                WHERE {" AND ".join(conditions)}
                ORDER BY sales.bills DESC NULLS LAST, p.name ASC
                LIMIT %s;
                """,
                (store_id, *params, limit),
            )
            rows = [dict(r) for r in cur.fetchall()]
    return {"items": rows, "count": len(rows)}


@router.post("/quote")
def quote_pos_bill(
    req: PosQuoteRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """The exact bill the server will record (lines, discount, round-off, total). Writes nothing."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            bill = _price_bill(cur, store_ctx, req.items, req.discount_paise)
    bill.pop("review", None)
    return bill


@router.post("/sales")
def create_pos_sale(
    req: PosSaleRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Records a counter sale. Idempotent on client_txn_id (retries and offline sync are safe).
    Live bills: today's prices; expected_total_paise must match (else 409 PRICE_CHANGED with the new bill).
    Offline bills: recorded as made on the device (price snapshot, sold_at); anything unusual is flagged
    needs_review rather than rejected, because the customer already paid.
    """
    now = datetime.now(timezone.utc)
    sold_at = now
    if req.offline:
        sold_at = req.sold_at or now
        if sold_at.tzinfo is None:
            sold_at = sold_at.replace(tzinfo=timezone.utc)
        if sold_at > now + timedelta(minutes=5):
            sold_at = now  # device clock ahead: don't record a future sale

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT id FROM pos_sales WHERE store_id = %s AND client_txn_id = %s;", (store_id, req.client_txn_id))
            existing = cur.fetchone()
            if existing:
                sale = _sale_with_items(cur, existing["id"])
                return {"message": "Sale already recorded", "idempotent": True, "sale": sale}

            allow_staff_discount = False
            if req.discount_paise and store_ctx.role not in ("owner", "manager"):
                staff_limit = int((store_ctx.store.get("settings") or {}).get("max_staff_discount_paise", 500))
                if req.discount_paise > staff_limit:
                    if req.approval_id:
                        cur.execute(
                            """
                            SELECT id, kind, status, amount_paise, expires_at, used_at
                            FROM approval_requests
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
                                "UPDATE approval_requests SET status = 'used', used_at = now() WHERE id = %s;",
                                (req.approval_id,),
                            )
                        else:
                            raise ForbiddenError("Approval is invalid, expired, or already used", code="INVALID_APPROVAL")

            bill = _price_bill(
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
                INSERT INTO pos_sales (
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
                    INSERT INTO pos_sale_items (
                        id, pos_sale_id, tenant_id, product_id, qty, unit_price_paise, line_total_paise, tax_paise,
                        entered_as, requested_amount_paise, price_unit_qty, line_no, discount_paise,
                        cost_paise, cost_unit_qty
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s);
                    """,
                    (
                        line["id"], sale_id, store_ctx.tenant_id, line["product_id"], line["qty"], line["unit_price_paise"],
                        line["line_total_paise"], line["tax_paise"], line["entered_as"], line["requested_amount_paise"],
                        line["price_unit_qty"], line["line_no"], line["discount_paise"],
                        line["cost_paise"], line["cost_unit_qty"],
                    ),
                )

        if req.order_id:
            # Paying for an online 'reserve' order at the counter
            inventory_client.convert(conn, order_id=req.order_id, actor_type="pos", actor_id=store_ctx.user_id)
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE orders SET status = 'COMPLETED', payment_status = 'paid', updated_at = now() WHERE id = %s AND status = 'RESERVED';",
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
            for line in bill["lines"]:
                inventory_client.record_movement(
                    conn,
                    tenant_id=store_ctx.tenant_id,
                    store_id=store_id,
                    product_id=line["product_id"],
                    qty_delta=-line["qty"],
                    type="SALE_POS",
                    # line number in the key: the same product on two lines (500 g + 1 kg) is two movements
                    idempotency_key=f"pos:{req.client_txn_id}:{line['line_no']}:{line['product_id']}",
                    ref_type="pos_sale",
                    ref_id=sale_id,
                    actor_type="pos",
                    actor_id=store_ctx.user_id,
                    unit_cost_paise=line["cost_paise"],
                    cost_unit_qty=line["cost_unit_qty"],
                    allow_negative=True,
                    occurred_at=sold_at,
                )

        # Emit pos.sale_recorded event (Spec 17 §4.3)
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
            schema="core",
        )

        with conn.cursor() as cur:
            sale = _sale_with_items(cur, sale_id)

        actor = store_ctx.user_name or ("Owner" if store_ctx.role == "owner" else "Staff")
        short_code = sale_id[-4:].upper()
        if bill["discount_paise"] > 0:
            log_activity(
                conn,
                store_ctx,
                action="bill_discount",
                summary=f"{actor} gave ₹{bill['discount_paise']/100:.2f} discount on bill #{short_code}",
                amount_paise=bill["discount_paise"],
                entity_type="pos_sale",
                entity_id=sale_id,
            )
        if any(item.price_override for item in req.items):
            log_activity(
                conn,
                store_ctx,
                action="price_override",
                summary=f"{actor} used price override on bill #{short_code}",
                entity_type="pos_sale",
                entity_id=sale_id,
            )

    return {
        "message": "Sale recorded" + (" (flagged for review)" if review else ""),
        "idempotent": False,
        "sale": sale,
        "bill": {k: v for k, v in bill.items() if k != "review"},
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
    """Recent counter bills (paginated, for reprints, returns and reviewing flagged offline bills)."""
    offset = (page - 1) * limit
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            where = "store_id = %s" + (" AND needs_review = %s" if needs_review is not None else "")
            params: List[Any] = [store_id] + ([needs_review] if needs_review is not None else [])
            cur.execute(
                f"SELECT COUNT(*) AS cnt FROM pos_sales WHERE {where};",
                tuple(params),
            )
            total = int((cur.fetchone() or {}).get("cnt") or 0)
            cur.execute(
                f"SELECT id FROM pos_sales WHERE {where} ORDER BY COALESCE(sold_at, created_at) DESC LIMIT %s OFFSET %s;",
                (*params, limit, offset),
            )
            ids = [r["id"] for r in cur.fetchall()]
            sales = [_sale_with_items(cur, sid) for sid in ids]
    return {
        "sales": sales,
        "total": total,
        "page": page,
        "limit": limit,
        "has_more": offset + len(sales) < total,
    }


@router.post("/sales/{sale_id}/review")
def mark_sale_reviewed(
    sale_id: str = Path(...),
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """A manager has checked a flagged bill."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE pos_sales SET needs_review = false,
                       review_reason = COALESCE(review_reason, '') || ' [reviewed by ' || %s || ']'
                WHERE id = %s AND store_id = %s RETURNING id;
                """,
                (store_ctx.user_id, sale_id, store_id),
            )
            if not cur.fetchone():
                raise NotFoundError("Bill not found")

        actor = store_ctx.user_name or "Manager"
        log_activity(
            conn,
            store_ctx,
            action="bill_reviewed",
            summary=f"{actor} reviewed flagged bill #{sale_id[-4:].upper()}",
            entity_type="pos_sale",
            entity_id=sale_id,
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
    Return items from a counter bill, or void the whole bill (a billing mistake).
    - Void: only a bill with no earlier returns, within 24 hours; refunds the bill total.
    - Return: up to the quantity still not returned on each line, within 30 days; refund per line is
      the line's paid amount (after its discount share) × returned qty / sold qty, and a cash refund is
      rounded to the rupee.
    Stock: RETURN +qty. If restock is false (damaged/expired) the same qty is written off as DAMAGE.
    Idempotent on client_txn_id.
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
                        FROM approval_requests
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
                        "UPDATE approval_requests SET status = 'used', used_at = now() WHERE id = %s;",
                        (req.approval_id,),
                    )

            cur.execute("SELECT id FROM pos_returns WHERE store_id = %s AND client_txn_id = %s;", (store_id, req.client_txn_id))
            if cur.fetchone():
                return {"message": "Already recorded", "idempotent": True, "sale": _sale_with_items(cur, sale_id)}

            cur.execute("SELECT * FROM pos_sales WHERE id = %s AND store_id = %s FOR UPDATE;", (sale_id, store_id))
            sale = cur.fetchone()
            if not sale:
                raise NotFoundError("Bill not found")
            sale = dict(sale)
            if sale["order_id"]:
                raise ConflictError("This bill paid for an online order. Cancel or return it from Online orders.", code="ORDER_BILL")
            if sale["status"] == "voided":
                raise ConflictError("This bill is already voided", code="ALREADY_VOIDED")
            sold_at = sale.get("sold_at") or sale["created_at"]

            cur.execute("SELECT * FROM pos_sale_items WHERE pos_sale_id = %s FOR UPDATE;", (sale_id,))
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
                    refund_total += (paid * ri.qty * 2 + l["qty"]) // (2 * l["qty"])  # half-up share of the line
                    to_return.append((l, ri.qty))
                if req.refund_mode == "cash":
                    refund_total = round_to_rupee(refund_total)
            if req.refund_mode == "none":
                refund_total = 0

            return_id = new_id("ret")
            cur.execute(
                """
                INSERT INTO pos_returns (id, tenant_id, store_id, pos_sale_id, kind, reason, refund_paise, refund_mode,
                                         restock, client_txn_id, created_by)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s);
                """,
                (return_id, store_ctx.tenant_id, store_id, sale_id, req.kind, req.reason.strip(), refund_total,
                 req.refund_mode, req.restock, req.client_txn_id, store_ctx.user_id),
            )
            for l, q in to_return:
                paid = l["line_total_paise"] - (l.get("discount_paise") or 0)
                cur.execute(
                    """
                    INSERT INTO pos_return_items (id, tenant_id, store_id, pos_return_id, pos_sale_item_id, product_id, qty, refund_paise)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s);
                    """,
                    (new_id("retitem"), store_ctx.tenant_id, store_id, return_id, l["id"], l["product_id"], q,
                     (paid * q * 2 + l["qty"]) // (2 * l["qty"])),
                )
                cur.execute("UPDATE pos_sale_items SET returned_qty = returned_qty + %s WHERE id = %s;", (q, l["id"]))

            cur.execute(
                "SELECT COALESCE(SUM(qty - returned_qty), 0) AS left_qty FROM pos_sale_items WHERE pos_sale_id = %s;",
                (sale_id,),
            )
            left_qty = int(cur.fetchone()["left_qty"])
            new_status = "voided" if req.kind == "void" else ("returned" if left_qty == 0 else "partially_returned")
            cur.execute("UPDATE pos_sales SET status = %s WHERE id = %s;", (new_status, sale_id))

        for i, (l, q) in enumerate(to_return):
            key = f"ret:{req.client_txn_id}:{i}:{l['product_id']}"
            inventory_client.record_movement(
                conn, tenant_id=store_ctx.tenant_id, store_id=store_id, product_id=l["product_id"],
                qty_delta=q, type="RETURN", idempotency_key=key, ref_type="pos_return", ref_id=return_id,
                reason=f"{req.kind}: {req.reason.strip()}", actor_type="user", actor_id=store_ctx.user_id,
            )
            if not req.restock:
                inventory_client.record_movement(
                    conn, tenant_id=store_ctx.tenant_id, store_id=store_id, product_id=l["product_id"],
                    qty_delta=-q, type="DAMAGE", idempotency_key=f"{key}:writeoff", ref_type="pos_return",
                    ref_id=return_id, reason=f"Returned item not resellable: {req.reason.strip()}",
                    actor_type="user", actor_id=store_ctx.user_id, allow_negative=True,
                )

        # Emit pos.return_recorded event (Spec 17 §4.3)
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
                "restock": bool(req.restock),
                "lines": [
                    {"product_id": l["product_id"], "qty": q}
                    for l, q in to_return
                ],
            },
            schema="core",
        )

        with conn.cursor() as cur:
            sale_out = _sale_with_items(cur, sale_id)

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
        )

    return {"message": "Void recorded" if req.kind == "void" else "Return recorded", "refund_paise": refund_total, "sale": sale_out}
