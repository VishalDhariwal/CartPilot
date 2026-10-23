from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Path, status
from pydantic import BaseModel, Field

from backend.core.auth import CustomerContext, current_customer
from backend.core.db import transaction
from backend.core.errors import ConflictError, NotFoundError, PlatformError
from backend.core.ids import new_id
from backend.inventory.service import InsufficientStockError
from backend.orders.service import create_customer_order, get_order_details
from backend.orders.state_machine import ACTOR_CUSTOMER, STATUS_CANCELLED, transition_order

router = APIRouter(prefix="/api/orders", tags=["Customer Orders"])


class OrderItemPayload(BaseModel):
    product_id: str
    qty: int = Field(..., gt=0)


class CreateOrderRequest(BaseModel):
    store_slug: str
    fulfillment: str = Field(..., pattern=r"^(pickup|delivery|reserve)$")
    items: List[OrderItemPayload] = Field(..., min_items=1)
    delivery_address: Optional[Dict[str, Any]] = None
    slot_start: Optional[str] = None
    slot_end: Optional[str] = None
    idempotency_key: str = Field(..., min_length=1)
    # Optional guest phone for instant customer account
    phone: Optional[str] = None
    name: Optional[str] = None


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
    customer_id = customer.customer_id if customer else None

    # If guest provided phone, create or link customer record
    if not customer_id and req.phone:
        with transaction(bypass_rls=True) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT id FROM customers WHERE phone = %s;", (req.phone.strip(),))
                cust = cur.fetchone()
                if cust:
                    customer_id = cust["id"]
                else:
                    customer_id = new_id("cus")
                    cur.execute(
                        "INSERT INTO customers (id, phone, name) VALUES (%s, %s, %s);",
                        (customer_id, req.phone.strip(), req.name or "Guest Customer"),
                    )

    if not customer_id:
        # Generate temporary guest customer id
        customer_id = new_id("cus")
        with transaction(bypass_rls=True) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "INSERT INTO customers (id, phone, name) VALUES (%s, %s, %s);",
                    (customer_id, req.phone or "+910000000000", req.name or "Guest Shopper"),
                )

    try:
        with transaction(bypass_rls=True) as conn:
            result = create_customer_order(
                conn,
                customer_id=customer_id,
                store_slug=req.store_slug,
                fulfillment=req.fulfillment,
                items=[it.dict() for it in req.items],
                delivery_address=req.delivery_address,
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
    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    o.id, o.store_id, o.fulfillment, o.status,
                    o.total_paise, o.payment_status, o.pickup_code,
                    o.created_at, s.name as store_name, s.slug as store_slug
                FROM orders o
                JOIN stores s ON s.id = o.store_id
                WHERE o.customer_id = %s
                ORDER BY o.created_at DESC
                LIMIT 50;
                """,
                (customer.customer_id,),
            )
            rows = [dict(r) for r in cur.fetchall()]
    return {"orders": rows, "count": len(rows)}


@router.get("/{order_id}")
def get_order_by_id(
    order_id: str = Path(...),
    customer: Optional[CustomerContext] = Depends(current_customer),
):
    """
    Order details with timeline of status events, items, and verification pickup code.
    """
    customer_id = customer.customer_id if customer else None
    with transaction(bypass_rls=True) as conn:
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
    with transaction(bypass_rls=True) as conn:
        # Check ownership
        with conn.cursor() as cur:
            cur.execute("SELECT customer_id, status FROM orders WHERE id = %s;", (order_id,))
            o = cur.fetchone()
            if not o:
                raise NotFoundError(f"Order '{order_id}' not found")
            if o["customer_id"] != customer.customer_id:
                raise HTTPException(status_code=403, detail="Not authorized to cancel this order")

        updated = transition_order(
            conn,
            order_id=order_id,
            to_status=STATUS_CANCELLED,
            actor_type=ACTOR_CUSTOMER,
            actor_id=customer.customer_id,
            note="Customer requested cancellation",
        )
    return {"message": "Order cancelled successfully", "order": updated}
