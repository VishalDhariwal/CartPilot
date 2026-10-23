from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel, Field

from backend.core.auth import StoreContext, require_store_access
from backend.core.db import transaction
from backend.core.errors import ConflictError, NotFoundError
from backend.orders.service import get_order_details
from backend.orders.state_machine import ACTOR_STAFF, transition_order

router = APIRouter(prefix="/api/stores/{store_id}/orders", tags=["Store Orders"])


class OrderTransitionRequest(BaseModel):
    to_status: str
    pickup_code: Optional[str] = None
    note: Optional[str] = None


@router.get("")
def list_store_orders(
    store_id: str = Path(...),
    status: Optional[str] = Query(None, description="Filter by status (e.g. CONFIRMED, PICKING, READY_FOR_PICKUP)"),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Lists orders for the store's fulfillment board.
    Includes items summary, customer contact, and time placed.
    """
    conditions = ["o.store_id = %s"]
    params = [store_id]

    if status:
        conditions.append("o.status = %s")
        params.append(status.strip().upper())

    where_sql = " AND ".join(conditions)

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT
                    o.id,
                    o.status,
                    o.fulfillment,
                    o.subtotal_paise,
                    o.delivery_fee_paise,
                    o.total_paise,
                    o.payment_status,
                    o.pickup_code,
                    o.delivery_address,
                    o.expires_at,
                    o.created_at,
                    c.name as customer_name,
                    c.phone as customer_phone,
                    (
                        SELECT json_agg(json_build_object(
                            'product_id', oi.product_id,
                            'name', oi.name_snapshot,
                            'qty', oi.qty,
                            'unit_price_paise', oi.unit_price_paise,
                            'line_total_paise', oi.line_total_paise
                        ))
                        FROM order_items oi
                        WHERE oi.order_id = o.id
                    ) as items
                FROM orders o
                LEFT JOIN customers c ON c.id = o.customer_id
                WHERE {where_sql}
                ORDER BY o.created_at DESC
                LIMIT 100;
                """,
                tuple(params),
            )
            rows = [dict(r) for r in cur.fetchall()]

    return {"orders": rows, "count": len(rows)}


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
            cur.execute("SELECT store_id FROM orders WHERE id = %s;", (order_id,))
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
    Converts reservations to SALE_ONLINE movements upon completion/dispatch.
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        # Verify order belongs to store
        with conn.cursor() as cur:
            cur.execute("SELECT store_id FROM orders WHERE id = %s;", (order_id,))
            o = cur.fetchone()
            if not o or o["store_id"] != store_id:
                raise NotFoundError(f"Order '{order_id}' not found in store")

        try:
            updated = transition_order(
                conn,
                order_id=order_id,
                to_status=req.to_status.strip().upper(),
                actor_type=ACTOR_STAFF,
                actor_id=store_ctx.user_id,
                note=req.note,
                pickup_code=req.pickup_code,
            )
            return {"message": f"Order transitioned to {updated['status']}", "order": updated}
        except ConflictError as e:
            raise HTTPException(status_code=409, detail=str(e))
