from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Path, status
from pydantic import BaseModel, Field

from cartpilot_common.auth import CustomerContext, current_customer
from cartpilot_common.db import customer_transaction, system_transaction, transaction
from cartpilot_common.errors import ConflictError, NotFoundError, PlatformError
from cartpilot_common.ids import new_id
from services.inventory.app.service import InsufficientStockError
from services.core.app.orders.service import create_customer_order, get_order_details, compute_order_display_id
from services.orders.app.state_machine import ACTOR_CUSTOMER, STATUS_CANCELLED, transition_order

router = APIRouter(prefix="/api/orders", tags=["Customer Orders"])


class OrderItemPayload(BaseModel):
    product_id: str
    qty: int = Field(..., gt=0)  # pieces, or number of packs for loose goods
    pack_qty: Optional[int] = Field(None, gt=0)  # loose goods: grams/ml per pack (one of the store's pack sizes)


class CreateOrderRequest(BaseModel):
    store_slug: Optional[str] = None
    store_id: Optional[str] = None
    fulfillment: str = Field(..., pattern=r"^(pickup|delivery|reserve)$")
    items: List[OrderItemPayload] = Field(..., min_items=1)
    delivery_address: Optional[Dict[str, Any]] = None
    slot_start: Optional[str] = None
    slot_end: Optional[str] = None
    idempotency_key: str = Field(..., min_length=1)
    # Optional guest phone for instant customer account
    phone: Optional[str] = None
    name: Optional[str] = None
    payment_method: Optional[str] = "online"


def _parse_slot(value: Optional[str], field_name: str) -> Optional[datetime]:
    """ISO-8601 string -> aware datetime (naive values are treated as UTC)."""
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=f"Invalid {field_name}: '{value}'")
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


@router.post("", status_code=status.HTTP_201_CREATED)
def place_order(
    req: CreateOrderRequest,
    customer: Optional[CustomerContext] = Depends(current_customer),
):
    """
    Places an order on the platform:
    - Authoritatively calculates price from store_products.
    - Atomically reserves inventory (15 min for online, 60 min for reserve).
    - If stock unavailable, returns 409 Conflict with short product details.
    """
    # Orders require a logged-in customer (phone OTP). The old guest path attached orders to
    # whatever phone number was typed (anyone could order "as" someone else) and inserted a
    # placeholder phone "+910000000000" that collides on the unique phone column.
    if not customer:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Please log in with your phone number to place an order.",
        )
    customer_id = customer.customer_id

    slot_start = _parse_slot(req.slot_start, "slot_start")
    slot_end = _parse_slot(req.slot_end, "slot_end")

    store_slug = req.store_slug
    store_id = req.store_id

    with system_transaction() as sys_conn:
        with sys_conn.cursor() as cur:
            store_row = None
            if store_slug:
                cur.execute("SELECT id, tenant_id, slug FROM stores WHERE slug = %s;", (store_slug,))
                store_row = cur.fetchone()
            if not store_row and store_id:
                cur.execute("SELECT id, tenant_id, slug FROM stores WHERE id = %s;", (store_id,))
                store_row = cur.fetchone()
            if not store_row and req.items:
                first_pid = req.items[0].product_id
                cur.execute(
                    """
                    SELECT s.id, s.tenant_id, s.slug
                    FROM stores s
                    JOIN store_products sp ON sp.store_id = s.id
                    WHERE sp.product_id = %s
                    LIMIT 1;
                    """,
                    (first_pid,),
                )
                store_row = cur.fetchone()
            if not store_row:
                cur.execute("SELECT id, tenant_id, slug FROM stores WHERE status = 'live' LIMIT 1;")
                store_row = cur.fetchone()

    if not store_row:
        raise NotFoundError("Store not found or inactive")

    tenant_id = store_row["tenant_id"]
    store_id = store_row["id"]
    resolved_slug = store_row["slug"]

    try:
        with transaction(tenant_id=tenant_id, store_id=store_id) as conn:
            result = create_customer_order(
                conn,
                customer_id=customer_id,
                store_slug=resolved_slug,
                fulfillment=req.fulfillment,
                items=[it.dict() for it in req.items],
                payment_method=req.payment_method or "online",
                delivery_address=req.delivery_address,
                slot_start=slot_start,
                slot_end=slot_end,
                idempotency_key=req.idempotency_key,
                channel="web",
            )
            return result
    except InsufficientStockError as e:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "error": "insufficient_stock",
                "message": str(e),
                "store_slug": req.store_slug,
            },
        )
    except ConflictError as e:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e))


@router.get("")
def list_my_orders(
    customer: CustomerContext = Depends(current_customer),
):
    """
    Lists orders placed by current customer.
    """
    with customer_transaction(customer.customer_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    o.id, o.store_id, o.fulfillment, o.status,
                    o.total_paise, o.payment_status, o.pickup_code,
                    o.created_at, s.name as store_name, s.slug as store_slug
                FROM orders o
                LEFT JOIN identity.stores s ON s.id = o.store_id
                WHERE o.customer_id = %s
                ORDER BY o.created_at DESC
                LIMIT 50;
                """,
                (customer.customer_id,),
            )
            rows = [dict(r) for r in cur.fetchall()]
            for r in rows:
                store_info = r.get("store_name") or r.get("store_slug")
                short_code = compute_order_display_id(store_info, r["id"])
                r["short_code"] = short_code
                r["display_id"] = short_code

                cur.execute(
                    """
                    SELECT id, product_id, name_snapshot as product_name, name_snapshot, qty, unit_price_paise, line_total_paise
                    FROM orders.order_items
                    WHERE order_id = %s;
                    """,
                    (r["id"],),
                )
                items = [dict(it) for it in cur.fetchall()]
                r["items"] = items
                r["lines"] = items
                r["line_count"] = len(items)
                r["item_count"] = len(items)
    return {"orders": rows, "count": len(rows)}


@router.post("/{order_id}/test-pay")
def confirm_test_payment(
    order_id: str = Path(...),
    customer: Optional[CustomerContext] = Depends(current_customer),
):
    """
    TEST MODE ONLY (BYPASS_RAZORPAY / no Razorpay client): marks the customer's own order as paid
    through the same handle_payment_captured path a real Razorpay webhook uses. The amount is the
    order's server-side total; nothing comes from the browser. Returns 404 when not in test mode.
    """
    from cartpilot_common.integrations import razorpay_client
    from services.orders.app.service import handle_payment_captured

    if not razorpay_client.is_bypass_mode():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not available")
    if not customer:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Login required")

    with system_transaction() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT customer_id, razorpay_order_id FROM orders WHERE id = %s;", (order_id,))
            row = cur.fetchone()
        if not row or row["customer_id"] != customer.customer_id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Order not found")
        return handle_payment_captured(
            conn,
            razorpay_order_id=row["razorpay_order_id"] or order_id,
            payment_id=f"pay_test_{new_id('tp')}",
            custom_order_id=order_id,
        )


@router.get("/{order_id}")
def get_order_by_id(
    order_id: str = Path(...),
    customer: Optional[CustomerContext] = Depends(current_customer),
):
    """
    Order details with timeline of status events, items, and verification pickup code.
    """
    customer_id = customer.customer_id if customer else None
    ctx_mgr = customer_transaction(customer_id) if customer_id else system_transaction()
    with ctx_mgr as conn:
        order = get_order_details(conn, order_id=order_id, customer_id=customer_id)
    return order


@router.post("/{order_id}/cancel")
def cancel_order(
    order_id: str = Path(...),
    customer: CustomerContext = Depends(current_customer),
):
    """
    Allows customer to cancel order before store begins picking.
    Releases active inventory reservations immediately.
    """
    with customer_transaction(customer.customer_id) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT tenant_id, store_id, customer_id, status FROM orders WHERE id = %s;", (order_id,))
            o = cur.fetchone()
            if not o:
                raise NotFoundError(f"Order '{order_id}' not found")
            if o["customer_id"] != customer.customer_id:
                raise HTTPException(status_code=403, detail="Not authorized to cancel this order")

    with transaction(tenant_id=o["tenant_id"], store_id=o["store_id"]) as conn:
        updated = transition_order(
            conn,
            order_id=order_id,
            to_status=STATUS_CANCELLED,
            actor_type=ACTOR_CUSTOMER,
            actor_id=customer.customer_id,
            note="Customer requested cancellation",
        )
    return {"message": "Order cancelled successfully", "order": updated}


# ---------------------------------------------------------------------------
# Ratings & Issues (Spec 13 §3, §4, §10.3)
# ---------------------------------------------------------------------------

ALLOWED_RATING_TAGS = {"fresh", "quick", "well_packed", "polite", "late", "missing_item", "wrong_item", "damaged"}


class RateOrderRequest(BaseModel):
    stars: int = Field(..., ge=1, le=5)
    tags: List[str] = Field(default_factory=list)
    comment: Optional[str] = Field(None, max_length=500)


class ReportIssueRequest(BaseModel):
    kind: str = Field(..., pattern=r"^(missing_item|wrong_item|damaged_item|quality|late|other)$")
    item_ids: Optional[List[str]] = None
    message: str = Field(..., min_length=3, max_length=1000)
    photo_url: Optional[str] = None


@router.post("/{order_id}/rating")
def rate_order(
    req: RateOrderRequest,
    order_id: str = Path(...),
    customer: CustomerContext = Depends(current_customer),
):
    """
    Submits or updates a customer rating on a completed order (Spec 13 §3).
    """
    clean_tags = [t for t in req.tags if t in ALLOWED_RATING_TAGS]
    now = datetime.now(timezone.utc)

    with customer_transaction(customer.customer_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, tenant_id, store_id, customer_id, status, updated_at
                FROM orders
                WHERE id = %s;
                """,
                (order_id,),
            )
            order = cur.fetchone()
            if not order:
                raise NotFoundError(f"Order '{order_id}' not found")
            if order["customer_id"] != customer.customer_id:
                raise HTTPException(status_code=403, detail="Not authorized to rate this order")
            if order["status"] != "COMPLETED":
                raise ConflictError("Only completed orders can be rated", code="ORDER_NOT_COMPLETED")

            # Check 14 days limit
            order_completed_time = order["updated_at"]
            if (now - order_completed_time).total_seconds() > 14 * 86400:
                raise ConflictError("Ratings must be submitted within 14 days of completion", code="RATING_EXPIRED")

            # Check existing rating
            cur.execute("SELECT created_at FROM order_ratings WHERE order_id = %s;", (order_id,))
            existing = cur.fetchone()
            if existing:
                if (now - existing["created_at"]).total_seconds() > 86400:
                    raise ConflictError("Ratings can only be edited within 24 hours of submission", code="RATING_LOCKED")

                cur.execute(
                    """
                    UPDATE order_ratings
                    SET stars = %s, tags = %s, comment = %s, updated_at = now()
                    WHERE order_id = %s;
                    """,
                    (req.stars, clean_tags, req.comment.strip() if req.comment else None, order_id),
                )
            else:
                cur.execute(
                    """
                    INSERT INTO order_ratings (
                        order_id, tenant_id, store_id, customer_id, stars, tags, comment
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s);
                    """,
                    (
                        order_id,
                        order["tenant_id"],
                        order["store_id"],
                        customer.customer_id,
                        req.stars,
                        clean_tags,
                        req.comment.strip() if req.comment else None,
                    ),
                )

    # Update store aggregate rating via system_transaction
    with system_transaction() as sys_conn:
        with sys_conn.cursor() as cur:
            cur.execute(
                """
                SELECT ROUND(AVG(stars)::numeric, 1) AS avg_s, COUNT(*) AS count_s
                FROM order_ratings
                WHERE store_id = %s AND hidden = false;
                """,
                (order["store_id"],),
            )
            agg = cur.fetchone()
            cur.execute(
                """
                UPDATE stores
                SET rating_avg = %s, rating_count = %s
                WHERE id = %s;
                """,
                (agg["avg_s"], agg["count_s"], order["store_id"]),
            )

    return {"message": "Rating saved successfully", "stars": req.stars}


@router.post("/{order_id}/issues")
def report_order_issue(
    req: ReportIssueRequest,
    order_id: str = Path(...),
    customer: CustomerContext = Depends(current_customer),
):
    """
    Customer reports an issue on an order (Spec 13 §4).
    """
    now = datetime.now(timezone.utc)
    with customer_transaction(customer.customer_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, tenant_id, store_id, customer_id, status, updated_at
                FROM orders
                WHERE id = %s;
                """,
                (order_id,),
            )
            order = cur.fetchone()
            if not order:
                raise NotFoundError(f"Order '{order_id}' not found")
            if order["customer_id"] != customer.customer_id:
                raise HTTPException(status_code=403, detail="Not authorized to report an issue for this order")

            st = order["status"]
            if req.kind == "late":
                if st not in ("COMPLETED", "OUT_FOR_DELIVERY", "READY"):
                    raise ConflictError("Late reports only apply to ready, out for delivery, or completed orders", code="INVALID_STATUS")
            else:
                if st != "COMPLETED":
                    raise ConflictError("Problem reports only apply to completed orders", code="INVALID_STATUS")
                if (now - order["updated_at"]).total_seconds() > 7 * 86400:
                    raise ConflictError("Problem reports must be submitted within 7 days of delivery", code="ISSUE_EXPIRED")

            cur.execute(
                "SELECT COUNT(*) AS count FROM order_issues WHERE order_id = %s AND status IN ('open', 'in_progress');",
                (order_id,),
            )
            cnt_row = cur.fetchone()
            open_count = (cnt_row["count"] if cnt_row else 0) or 0
            if open_count >= 3:
                raise ConflictError("At most 3 open issues can be active at one time for an order", code="MAX_ISSUES_EXCEEDED")

            issue_id = new_id("iss")
            cur.execute(
                """
                INSERT INTO order_issues (
                    id, tenant_id, store_id, order_id, customer_id, kind, item_ids, message, photo_url, status
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, 'open');
                """,
                (
                    issue_id,
                    order["tenant_id"],
                    order["store_id"],
                    order_id,
                    customer.customer_id,
                    req.kind,
                    req.item_ids or [],
                    req.message.strip(),
                    req.photo_url,
                ),
            )

    return {"message": "Problem reported. The store will review it shortly.", "issue_id": issue_id}


@router.get("/{order_id}/issues")
def list_order_issues(
    order_id: str = Path(...),
    customer: CustomerContext = Depends(current_customer),
):
    """
    Returns problem reports filed on this order (Spec 13 §4).
    """
    with customer_transaction(customer.customer_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, kind, item_ids, message, status, resolution, store_note, created_at, resolved_at
                FROM order_issues
                WHERE order_id = %s AND customer_id = %s
                ORDER BY created_at DESC;
                """,
                (order_id, customer.customer_id),
            )
            rows = [dict(r) for r in cur.fetchall()]
            for r in rows:
                if r.get("created_at"):
                    r["created_at"] = r["created_at"].isoformat()
                if r.get("resolved_at"):
                    r["resolved_at"] = r["resolved_at"].isoformat()

    return {"issues": rows}


@router.get("/{order_id}/bill")
def get_order_bill_html(
    order_id: str = Path(...),
    customer: CustomerContext = Depends(current_customer),
):
    """
    Returns printable HTML bill for completed order (Spec 13 §10.3).
    """
    from fastapi import Response

    with customer_transaction(customer.customer_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT o.*, s.name AS store_name, s.address_line, s.city, s.pincode, s.phone AS store_phone,
                       t.legal_name, t.gstin
                FROM orders o
                LEFT JOIN identity.stores s ON s.id = o.store_id
                LEFT JOIN identity.tenants t ON t.id = o.tenant_id
                WHERE o.id = %s AND o.customer_id = %s;
                """,
                (order_id, customer.customer_id),
            )
            order = cur.fetchone()
            if not order:
                raise NotFoundError(f"Order '{order_id}' not found")
            if order["status"] != "COMPLETED":
                raise ConflictError("Bill is only available for completed orders", code="ORDER_NOT_COMPLETED")

            cur.execute(
                """
                SELECT oi.*, p.name AS product_name, p.unit
                FROM order_items oi
                JOIN products p ON p.id = oi.product_id
                WHERE oi.order_id = %s;
                """,
                (order_id,),
            )
            items = cur.fetchall()

    short_code = order["id"][-4:].upper()
    date_str = order["created_at"].strftime("%d %b %Y, %I:%M %p")
    total_rupees = f"{order['total_paise'] / 100:.2f}"
    delivery_rupees = f"{order['delivery_fee_paise'] / 100:.2f}"
    items_total_rupees = f"{order['items_total_paise'] / 100:.2f}"
    payment_mode_label = "Paid online" if order.get("razorpay_payment_id") else ("Paid at store" if order.get("collected_mode") else "Cash on delivery / Store pickup")

    item_rows_html = ""
    tax_by_rate: Dict[int, int] = {}
    for idx, it in enumerate(items, 1):
        line_total = f"{it['line_total_paise'] / 100:.2f}"
        qty_label = it["pack_label"] if it.get("pack_label") else f"{it['qty']} {it['unit']}"
        unit_price = f"{it['unit_price_paise'] / 100:.2f}"
        item_rows_html += f"""
        <tr>
            <td style="padding: 8px 4px; border-bottom: 1px solid #e2e8f0;">{idx}</td>
            <td style="padding: 8px 4px; border-bottom: 1px solid #e2e8f0;"><strong>{it['product_name']}</strong><br><small style="color: #64748b;">{qty_label}</small></td>
            <td style="padding: 8px 4px; border-bottom: 1px solid #e2e8f0; text-align: right;">₹{unit_price}</td>
            <td style="padding: 8px 4px; border-bottom: 1px solid #e2e8f0; text-align: right;">{it['qty']}</td>
            <td style="padding: 8px 4px; border-bottom: 1px solid #e2e8f0; text-align: right;">₹{line_total}</td>
        </tr>
        """
        bps = it.get("tax_rate_bps") or 0
        tax_by_rate[bps] = tax_by_rate.get(bps, 0) + (it.get("tax_paise") or 0)

    tax_summary_html = ""
    for rate_bps, tax_paise in sorted(tax_by_rate.items()):
        if tax_paise > 0:
            rate_pct = f"{rate_bps / 100:g}%"
            tax_summary_html += f"<tr><td>GST ({rate_pct}):</td><td style='text-align: right;'>₹{tax_paise / 100:.2f}</td></tr>"

    gstin_line = f"<p style='margin: 2px 0; color: #475569;'>GSTIN: <strong>{order['gstin']}</strong></p>" if order.get("gstin") else ""

    html = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Tax Invoice · Order #{short_code}</title>
<style>
    body {{ font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 13px; color: #0f172a; margin: 0; padding: 20px; }}
    .invoice-box {{ max-width: 600px; margin: auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 8px; }}
    @media print {{
        body {{ padding: 0; }}
        .invoice-box {{ border: none; padding: 0; }}
        .no-print {{ display: none; }}
    }}
</style>
</head>
<body>
<div class="invoice-box">
    <div style="display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 16px;">
        <div>
            <h2 style="margin: 0; font-size: 20px; font-weight: 800;">{order['store_name']}</h2>
            <p style="margin: 4px 0; color: #475569;">{order['address_line']}, {order['city']} - {order['pincode']}</p>
            <p style="margin: 2px 0; color: #475569;">Tel: {order['store_phone']}</p>
            {gstin_line}
        </div>
        <div style="text-align: right;">
            <h3 style="margin: 0; color: #0284c7; font-size: 16px;">TAX INVOICE</h3>
            <p style="margin: 4px 0; font-weight: bold; font-size: 15px;">#{short_code}</p>
            <p style="margin: 2px 0; color: #64748b;">{date_str}</p>
        </div>
    </div>

    <table style="width: 100%; border-collapse: collapse; margin-top: 16px; font-size: 13px;">
        <thead>
            <tr style="border-bottom: 2px solid #cbd5e1; text-align: left; color: #475569; font-size: 11px; text-transform: uppercase;">
                <th style="padding: 6px 4px; width: 30px;">#</th>
                <th style="padding: 6px 4px;">Item</th>
                <th style="padding: 6px 4px; text-align: right;">Rate</th>
                <th style="padding: 6px 4px; text-align: right;">Qty</th>
                <th style="padding: 6px 4px; text-align: right;">Amount</th>
            </tr>
        </thead>
        <tbody>
            {item_rows_html}
        </tbody>
    </table>

    <div style="margin-top: 20px; display: flex; justify-content: flex-end;">
        <table style="width: 250px; font-size: 13px; line-height: 1.6;">
            <tr><td>Items Subtotal:</td><td style="text-align: right;">₹{items_total_rupees}</td></tr>
            <tr><td>Delivery Fee:</td><td style="text-align: right;">₹{delivery_rupees}</td></tr>
            {tax_summary_html}
            <tr style="border-top: 2px solid #0f172a; font-weight: 800; font-size: 16px;">
                <td style="padding-top: 6px;">Total Paid:</td>
                <td style="padding-top: 6px; text-align: right; color: #0284c7;">₹{total_rupees}</td>
            </tr>
        </table>
    </div>

    <div style="margin-top: 24px; padding-top: 12px; border-top: 1px dashed #cbd5e1; display: flex; justify-content: space-between; font-size: 12px; color: #64748b;">
        <div>Payment Status: <strong>{payment_mode_label}</strong></div>
        <div>Thank you for shopping with us!</div>
    </div>

    <div class="no-print" style="margin-top: 24px; text-align: center;">
        <button onclick="window.print()" style="background: #0284c7; color: white; border: none; padding: 10px 20px; font-size: 14px; font-weight: 600; border-radius: 6px; cursor: pointer;">
            Print / Save as PDF
        </button>
    </div>
</div>
</body>
</html>"""
    return Response(content=html, media_type="text/html")
