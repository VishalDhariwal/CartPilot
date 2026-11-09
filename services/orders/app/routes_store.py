from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel, Field

from cartpilot_common.activity import emit as log_activity
from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction
from cartpilot_common.errors import ConflictError, NotFoundError
from services.orders.app.config import OUTBOX_SCHEMA
from services.orders.app.service import get_order_details, compute_order_display_id
from services.orders.app.state_machine import ACTOR_STAFF, transition_order

router = APIRouter(prefix="/api/stores/{store_id}/orders", tags=["Store Orders"])


class OrderTransitionRequest(BaseModel):
    to_status: str
    pickup_code: Optional[str] = None
    note: Optional[str] = None
    collected_mode: Optional[str] = Field(None, pattern=r"^(cash|upi|card)$")


def _mask_phone(phone: Optional[str]) -> Optional[str]:
    if not phone or len(phone) < 6:
        return phone
    clean = phone.strip()
    return clean[:2] + ("x" * max(1, len(clean) - 5)) + clean[-3:]


@router.get("/inbox-summary")
def get_orders_inbox_summary(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Inbox summary polled every 10-60s for real-time alerts.
    waiting: CONFIRMED + RESERVED + PENDING_PAYMENT, packing: PICKING, ready: READY_FOR_PICKUP + OUT_FOR_DELIVERY.
    """
    now = datetime.now(timezone.utc)
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    COUNT(*) FILTER (WHERE status IN ('CONFIRMED', 'RESERVED', 'PENDING_PAYMENT')) AS waiting_count,
                    COUNT(*) FILTER (WHERE status = 'PICKING') AS packing_count,
                    COUNT(*) FILTER (WHERE status IN ('READY_FOR_PICKUP', 'OUT_FOR_DELIVERY')) AS ready_count,
                    MIN(created_at) FILTER (WHERE status IN ('CONFIRMED', 'RESERVED', 'PENDING_PAYMENT')) AS oldest_waiting_created
                FROM orders.orders
                WHERE store_id = %s;
                """,
                (store_id,),
            )
            counts = dict(cur.fetchone())

            waiting_count = counts["waiting_count"] or 0
            packing_count = counts["packing_count"] or 0
            ready_count = counts["ready_count"] or 0
            active_count = waiting_count + packing_count + ready_count
            oldest_created = counts["oldest_waiting_created"]

            oldest_waiting_seconds = 0
            if oldest_created:
                oldest_waiting_seconds = max(0, int((now - oldest_created).total_seconds()))

            # Fetch top 15 latest live/active customer orders for notification center
            cur.execute(
                """
                SELECT
                    o.id,
                    o.status,
                    o.fulfillment,
                    o.total_paise,
                    o.payment_status,
                    o.created_at,
                    c.name as customer_name,
                    c.phone as customer_phone,
                    s.name as store_name,
                    s.slug as store_slug,
                    (SELECT COUNT(*) FROM orders.order_items oi WHERE oi.order_id = o.id) as item_count
                FROM orders.orders o
                LEFT JOIN identity.customers c ON c.id = o.customer_id
                LEFT JOIN identity.stores s ON s.id = o.store_id
                WHERE o.store_id = %s AND o.status IN ('CONFIRMED', 'RESERVED', 'PICKING', 'READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'PENDING_PAYMENT')
                ORDER BY o.created_at DESC
                LIMIT 15;
                """,
                (store_id,),
            )
            latest_rows = []
            for r in cur.fetchall():
                row_dict = dict(r)
                store_info = row_dict.get("store_name") or row_dict.get("store_slug")
                sc = compute_order_display_id(store_info, row_dict["id"], row_dict.get("created_at"))
                row_dict["short_code"] = sc
                row_dict["display_id"] = sc
                row_dict["order_number"] = sc
                row_dict["fulfillment"] = row_dict.get("fulfillment") or "pickup"
                if row_dict.get("created_at"):
                    row_dict["created_at"] = row_dict["created_at"].isoformat()
                latest_rows.append(row_dict)

    return {
        "waiting": waiting_count,
        "waiting_count": waiting_count,
        "packing": packing_count,
        "packing_count": packing_count,
        "ready": ready_count,
        "ready_count": ready_count,
        "active_count": active_count,
        "total_active": active_count,
        "oldest_waiting_seconds": oldest_waiting_seconds,
        "oldest_waiting_minutes": oldest_waiting_seconds // 60,
        "latest": latest_rows,
        "server_time": now.isoformat(),
    }


@router.get("")
def list_store_orders(
    store_id: str = Path(...),
    tab: Optional[str] = Query(None, description="new, packing, ready, active, done_today, completed"),
    status: Optional[str] = Query(None),
    q: Optional[str] = Query(None, description="Search by customer name, phone, or order ID"),
    page: Optional[int] = Query(None, ge=1, description="Page number"),
    limit: Optional[int] = Query(None, ge=1, le=100, description="Items per page"),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Store order management inbox and live board.
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT timezone FROM identity.v_store_profile WHERE id = %s;", (store_id,))
            s_row = cur.fetchone()
            store_tz = (s_row["timezone"] if s_row else None) or "Asia/Kolkata"

    conditions = ["o.store_id = %s"]
    params: List[Any] = [store_id]

    if tab:
        t = tab.lower()
        if t == "new":
            conditions.append("o.status IN ('CONFIRMED', 'RESERVED', 'PENDING_PAYMENT')")
        elif t == "packing":
            conditions.append("o.status = 'PICKING'")
        elif t == "ready":
            conditions.append("o.status IN ('READY_FOR_PICKUP', 'OUT_FOR_DELIVERY')")
        elif t == "active":
            conditions.append("o.status IN ('CONFIRMED', 'RESERVED', 'PICKING', 'READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'PENDING_PAYMENT')")
        elif t == "done_today":
            conditions.append(
                f"o.status IN ('COMPLETED', 'CANCELLED', 'EXPIRED') AND (COALESCE(o.updated_at, o.created_at) AT TIME ZONE '{store_tz}')::date = (now() AT TIME ZONE '{store_tz}')::date"
            )
        elif t in ("completed", "done", "history"):
            conditions.append("o.status IN ('COMPLETED', 'CANCELLED', 'EXPIRED')")
    elif status:
        conditions.append("o.status = %s")
        params.append(status.strip().upper())

    if q:
        clean_q = q.strip()
        last_part = clean_q.split("#")[-1].strip()
        term = f"%{clean_q}%"
        last_term = f"%{last_part}%" if last_part else term
        conditions.append("(o.id ILIKE %s OR o.id ILIKE %s OR c.name ILIKE %s OR c.phone ILIKE %s)")
        params.extend([term, last_term, term, term])

    where_sql = " AND ".join(conditions)
    now = datetime.now(timezone.utc)

    limit_val = limit if limit is not None else 100
    page_val = page if page is not None else 1
    offset_val = (page_val - 1) * limit_val

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"SELECT COUNT(*) AS total_count FROM orders.orders o LEFT JOIN identity.customers c ON c.id = o.customer_id WHERE {where_sql};",
                tuple(params),
            )
            count_res = cur.fetchone()
            total_count = (count_res.get("total_count") if isinstance(count_res, dict) else count_res[0]) or 0

            cur.execute(
                f"""
                SELECT
                    o.id,
                    o.status,
                    o.fulfillment,
                    o.fulfillment as fulfillment_type,
                    o.subtotal_paise,
                    o.delivery_fee_paise,
                    o.total_paise,
                    o.payment_status,
                    o.pickup_code,
                    o.delivery_address,
                    o.slot_start,
                    o.slot_end,
                    o.collected_mode,
                    o.expires_at,
                    o.created_at,
                    o.updated_at,
                    c.name as customer_name,
                    c.phone as customer_phone,
                    s.slug as store_slug,
                    s.name as store_name,
                    (
                        SELECT json_build_object(
                            'stars', rat.stars,
                            'tags', rat.tags,
                            'comment', rat.comment,
                            'store_reply', rat.store_reply,
                            'created_at', rat.created_at
                        )
                        FROM market.order_ratings rat
                        WHERE rat.order_id = o.id
                        LIMIT 1
                    ) as rating,
                    (
                        SELECT json_agg(json_build_object(
                            'product_id', oi.product_id,
                            'name', oi.name_snapshot,
                            'product_name', oi.name_snapshot,
                            'qty', oi.qty,
                            'unit_price_paise', oi.unit_price_paise,
                            'price_paise', oi.unit_price_paise,
                            'line_total_paise', oi.line_total_paise,
                            'pack_label', oi.pack_label,
                            'price_unit_qty', oi.price_unit_qty,
                            'unit', COALESCE(p.unit, 'piece')
                        ))
                        FROM orders.order_items oi
                        LEFT JOIN catalog.v_items p ON p.id = oi.product_id
                        WHERE oi.order_id = o.id
                    ) as items
                FROM orders.orders o
                LEFT JOIN identity.customers c ON c.id = o.customer_id
                LEFT JOIN identity.stores s ON s.id = o.store_id
                WHERE {where_sql}
                ORDER BY o.created_at DESC
                LIMIT %s OFFSET %s;
                """,
                tuple(params + [limit_val, offset_val]),
            )
            raw_rows = [dict(r) for r in cur.fetchall()]

    orders_out = []
    for r in raw_rows:
        closed_past_30d = False
        if r["status"] in ("COMPLETED", "CANCELLED", "EXPIRED"):
            ts = r.get("updated_at") or r["created_at"]
            if ts and (now - ts).days > 30:
                closed_past_30d = True

        phone = r.get("customer_phone")
        if closed_past_30d and phone:
            r["customer_phone"] = _mask_phone(phone)

        store_id_info = r.get("store_name") or r.get("store_slug") or (store_ctx.store or {}).get("name") or (store_ctx.store or {}).get("slug")
        short_code = compute_order_display_id(store_id_info, r["id"], r.get("created_at"))
        r["short_code"] = short_code
        r["display_id"] = short_code
        orders_out.append(r)

    return {
        "orders": orders_out,
        "count": len(orders_out),
        "total": total_count,
        "page": page_val,
        "limit": limit_val,
    }


@router.get("/{order_id}")
def get_store_order(
    store_id: str = Path(...),
    order_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Single store order details.
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT store_id FROM orders.orders WHERE id = %s;", (order_id,))
            o = cur.fetchone()
            if not o or o["store_id"] != store_id:
                raise NotFoundError(f"Order '{order_id}' not found in store")

        order = get_order_details(conn, order_id=order_id)
    return order


@router.post("/{order_id}/transition")
def update_order_status(
    req: OrderTransitionRequest,
    store_id: str = Path(...),
    order_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Moves order along fulfillment state machine (PICKING -> READY_FOR_PICKUP -> COMPLETED).
    Handover to COMPLETED requires correct pickup_code for customer pickup orders.
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT store_id FROM orders.orders WHERE id = %s;", (order_id,))
            o = cur.fetchone()
            if not o or o["store_id"] != store_id:
                raise NotFoundError(f"Order '{order_id}' not found in store")

        try:
            target_status = req.to_status.strip().upper()
            updated = transition_order(
                conn,
                order_id=order_id,
                to_status=target_status,
                actor_type=ACTOR_STAFF,
                actor_id=store_ctx.user_id,
                note=req.note,
                pickup_code=req.pickup_code,
                collected_mode=req.collected_mode,
            )

            actor = store_ctx.user_name or ("Owner" if store_ctx.role == "owner" else "Staff")
            short_code = order_id[-4:].upper()
            if target_status == "CANCELLED":
                log_activity(
                    conn,
                    store_ctx,
                    action="order_cancel",
                    summary=f"{actor} cancelled order #{short_code}: {req.note or 'No reason given'}",
                    entity_type="order",
                    entity_id=order_id,
                    schema=OUTBOX_SCHEMA,
                )
            else:
                status_words = {
                    "PICKING": "Packing",
                    "READY_FOR_PICKUP": "Ready",
                    "OUT_FOR_DELIVERY": "On the way",
                    "COMPLETED": "Done",
                }
                word = status_words.get(target_status, target_status)
                log_activity(
                    conn,
                    store_ctx,
                    action="order_status",
                    summary=f"{actor} marked order #{short_code} {word}",
                    entity_type="order",
                    entity_id=order_id,
                    schema=OUTBOX_SCHEMA,
                )

            return {"message": f"Order transitioned to {updated['status']}", "order": updated}
        except ConflictError as e:
            raise HTTPException(status_code=409, detail=str(e))
