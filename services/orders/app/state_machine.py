import logging
import secrets
from typing import Any, Dict, Optional, Set

from cartpilot_common.errors import ConflictError, ForbiddenError, PlatformError
from cartpilot_common.outbox import emit
from services.core.app.clients.inventory_client import inventory_client

logger = logging.getLogger("cartpilot.orders.state_machine")

OUTBOX_SCHEMA = "orders"

# Order Status Constants
STATUS_PENDING_PAYMENT = "PENDING_PAYMENT"
STATUS_CONFIRMED = "CONFIRMED"
STATUS_PICKING = "PICKING"
STATUS_READY_FOR_PICKUP = "READY_FOR_PICKUP"
STATUS_OUT_FOR_DELIVERY = "OUT_FOR_DELIVERY"
STATUS_COMPLETED = "COMPLETED"
STATUS_RESERVED = "RESERVED"
STATUS_CANCELLED = "CANCELLED"
STATUS_EXPIRED = "EXPIRED"
STATUS_FAILED_STOCK = "FAILED_STOCK"

# Allowed actor types
ACTOR_CUSTOMER = "customer"
ACTOR_STAFF = "staff"
ACTOR_POS = "pos"
ACTOR_SYSTEM = "system"

# State Machine Transition Rules: from_status -> {to_status -> Set[allowed_actors]}
TRANSITIONS: Dict[str, Dict[str, Set[str]]] = {
    STATUS_PENDING_PAYMENT: {
        STATUS_CONFIRMED: {ACTOR_SYSTEM, ACTOR_CUSTOMER, ACTOR_STAFF},  # Paid webhook / checkout / staff confirm
        STATUS_CANCELLED: {ACTOR_CUSTOMER, ACTOR_STAFF, ACTOR_SYSTEM},
        STATUS_EXPIRED: {ACTOR_SYSTEM},  # Expired worker
    },
    STATUS_RESERVED: {
        STATUS_COMPLETED: {ACTOR_POS, ACTOR_STAFF},  # POS counter sale
        STATUS_CANCELLED: {ACTOR_CUSTOMER, ACTOR_STAFF, ACTOR_SYSTEM},
        STATUS_EXPIRED: {ACTOR_SYSTEM},
    },
    STATUS_CONFIRMED: {
        STATUS_PICKING: {ACTOR_STAFF},
        STATUS_READY_FOR_PICKUP: {ACTOR_STAFF},
        STATUS_OUT_FOR_DELIVERY: {ACTOR_STAFF},
        STATUS_COMPLETED: {ACTOR_STAFF},
        STATUS_CANCELLED: {ACTOR_CUSTOMER, ACTOR_STAFF},  # Customer can cancel before picking starts
    },
    STATUS_PICKING: {
        STATUS_READY_FOR_PICKUP: {ACTOR_STAFF},  # For pickup orders
        STATUS_OUT_FOR_DELIVERY: {ACTOR_STAFF},   # For delivery orders
        STATUS_COMPLETED: {ACTOR_STAFF},
        STATUS_CANCELLED: {ACTOR_STAFF},
    },
    STATUS_READY_FOR_PICKUP: {
        STATUS_COMPLETED: {ACTOR_STAFF},  # Customer picks up with 6-digit code
        STATUS_CANCELLED: {ACTOR_STAFF},
    },
    STATUS_OUT_FOR_DELIVERY: {
        STATUS_COMPLETED: {ACTOR_STAFF},  # Driver delivered
        STATUS_CANCELLED: {ACTOR_STAFF},  # Delivery failed -> return to stock
    },
    STATUS_EXPIRED: {
        STATUS_CONFIRMED: {ACTOR_SYSTEM},      # Late payment re-reserve succeeded
        STATUS_FAILED_STOCK: {ACTOR_SYSTEM},   # Late payment re-reserve failed
    },
    STATUS_CANCELLED: {},
    STATUS_COMPLETED: {},
    STATUS_FAILED_STOCK: {},
}


def generate_pickup_code() -> str:
    """Generates a secure 6-digit numeric pickup code."""
    return f"{secrets.randbelow(900000) + 100000}"


def transition_order(
    conn,
    *,
    order_id: str,
    to_status: str,
    actor_type: str,
    actor_id: Optional[str] = None,
    note: Optional[str] = None,
    pickup_code: Optional[str] = None,
    allow_override: bool = False,
    collected_mode: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Authoritative state machine transition runner (Invariant I7).
    Must be called within an active transaction.
    Locks the order row FOR UPDATE, validates the transition, executes inventory protocol side-effects,
    logs the event in orders.order_events, and emits outbox events to orders.outbox.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT
                id, tenant_id, store_id, customer_id, channel, fulfillment,
                status, subtotal_paise, delivery_fee_paise, total_paise,
                payment_status, razorpay_order_id, razorpay_payment_id,
                pickup_code
            FROM orders.orders
            WHERE id = %s
            FOR UPDATE;
            """,
            (order_id,),
        )
        order = cur.fetchone()
        if not order:
            raise PlatformError(f"Order '{order_id}' not found")
        order = dict(order)

    from_status = order["status"]
    tenant_id = order["tenant_id"]
    store_id = order["store_id"]

    # 1. Validate Transition
    if not allow_override:
        valid_destinations = TRANSITIONS.get(from_status, {})
        allowed_actors = valid_destinations.get(to_status)

        if not allowed_actors:
            raise ConflictError(
                f"Invalid order status transition from '{from_status}' to '{to_status}'"
            )
        if actor_type not in allowed_actors:
            raise ForbiddenError(
                f"Actor type '{actor_type}' is not authorized to transition order from '{from_status}' to '{to_status}'"
            )

    # 2. Handover validation for READY_FOR_PICKUP -> COMPLETED
    if from_status == STATUS_READY_FOR_PICKUP and to_status == STATUS_COMPLETED:
        expected_code = order.get("pickup_code")
        if expected_code and pickup_code and pickup_code.strip() != expected_code.strip():
            raise ConflictError("Invalid pickup verification code provided")

    # 3. Synchronous Reservation Protocol & Stock Deduction on Completion
    # On CONFIRMED: extend hold open-ended (hold_until: null)
    if to_status == STATUS_CONFIRMED:
        try:
            inventory_client.hold(conn, order_id=order_id, new_expires_at=None)
        except Exception as ex:
            logger.warning(f"Could not make reservation open-ended for order {order_id}: {ex}")

    # On COMPLETED or OUT_FOR_DELIVERY: Guarantee stock deduction and stock ledger recording
    if to_status in (STATUS_COMPLETED, STATUS_OUT_FOR_DELIVERY):
        try:
            from services.core.app.inventory.service import convert_reservations, record_movement
            from cartpilot_common.db import get_pool_for_role
            pool = get_pool_for_role("svc_inventory")
            inv_conn = pool.getconn()
            try:
                # 1. Convert active reservations
                convert_reservations(inv_conn, order_id=order_id, actor_type=actor_type, actor_id=actor_id)

                # 2. Guarantee stock deduction and ledger entry for all items in order
                with conn.cursor() as cur:
                    cur.execute(
                        "SELECT product_id, qty, unit_price_paise FROM orders.order_items WHERE order_id = %s;",
                        (order_id,),
                    )
                    order_items = cur.fetchall()

                for it in order_items:
                    pid = it["product_id"]
                    qty = int(it["qty"])
                    sale_key = f"order:{order_id}:{pid}:sale"
                    record_movement(
                        inv_conn,
                        tenant_id=tenant_id,
                        store_id=store_id,
                        product_id=pid,
                        qty_delta=-qty,
                        type="SALE_ONLINE",
                        idempotency_key=sale_key,
                        ref_type="order",
                        ref_id=order_id,
                        reason=f"Order #{order_id[-4:].upper()} completed",
                        actor_type=actor_type,
                        actor_id=actor_id,
                        allow_negative=True,
                    )
                inv_conn.commit()
            except Exception as e:
                inv_conn.rollback()
                logger.error(f"Failed to record inventory deduction for order {order_id}: {e}")
            finally:
                pool.putconn(inv_conn)
        except Exception as ex:
            logger.error(f"Error accessing inventory pool for order {order_id}: {ex}")
    elif to_status in (STATUS_CANCELLED, STATUS_EXPIRED):
        if from_status == STATUS_OUT_FOR_DELIVERY:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT product_id, qty FROM orders.order_items WHERE order_id = %s;",
                    (order_id,),
                )
                items = cur.fetchall()
            for it in items:
                inventory_client.record_movement(
                    conn,
                    tenant_id=tenant_id,
                    store_id=store_id,
                    product_id=it["product_id"],
                    qty_delta=it["qty"],
                    type="RETURN",
                    idempotency_key=f"ret:{order_id}:{it['product_id']}",
                    actor_type=actor_type,
                    actor_id=actor_id,
                    ref_type="order",
                    ref_id=order_id,
                    reason=f"Failed delivery return ({note or 'Order cancelled'})",
                )
        else:
            inventory_client.release(
                conn,
                order_id=order_id,
                to_status="expired" if to_status == STATUS_EXPIRED else "released",
                reason=note or f"Order transitioned to {to_status}",
            )

    # 4. Update Order Record
    updates = ["status = %s", "updated_at = now()"]
    params = [to_status]

    new_pickup_code = order.get("pickup_code")
    if to_status in (STATUS_CONFIRMED, STATUS_RESERVED) and not new_pickup_code:
        new_pickup_code = generate_pickup_code()
        updates.append("pickup_code = %s")
        params.append(new_pickup_code)

    if collected_mode:
        updates.append("collected_mode = %s")
        params.append(collected_mode)
        updates.append("payment_status = 'paid'")

    # Handle refund on online paid cancellation
    if (
        to_status == STATUS_CANCELLED
        and order.get("payment_status") == "paid"
        and order.get("razorpay_payment_id")
        and not collected_mode
    ):
        from services.orders.app.payments import refund_payment
        try:
            refund = refund_payment(
                payment_id=order["razorpay_payment_id"],
                amount_paise=int(order["total_paise"]),
                reason=note or "Order cancelled",
            )
            processed = str((refund or {}).get("status", "")).lower() == "processed"
            updates.append("payment_status = %s")
            params.append("refunded" if processed else "refund_pending")
        except Exception:
            updates.append("payment_status = 'refund_pending'")

    params.append(order_id)
    with conn.cursor() as cur:
        cur.execute(
            f"UPDATE orders.orders SET {', '.join(updates)} WHERE id = %s;",
            tuple(params),
        )

        # 5. Insert order_events log
        cur.execute(
            """
            INSERT INTO orders.order_events (order_id, tenant_id, store_id, from_status, to_status, actor_type, actor_id, note)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s);
            """,
            (order_id, tenant_id, store_id, from_status, to_status, actor_type, actor_id, note),
        )

        # Fetch items for outbox event payload
        cur.execute(
            "SELECT product_id, qty FROM orders.order_items WHERE order_id = %s;",
            (order_id,),
        )
        items_list = [dict(r) for r in cur.fetchall()]

    # 6. Emit Outbox Events to orders.outbox
    payload = {
        "order_id": order_id,
        "tenant_id": tenant_id,
        "store_id": store_id,
        "from_status": from_status,
        "old_status": from_status,
        "to_status": to_status,
        "new_status": to_status,
        "status": to_status,
        "actor_type": actor_type,
        "pickup_code": new_pickup_code,
        "total_paise": order.get("total_paise", 0),
        "items": items_list,
    }

    emit(
        conn,
        aggregate_type="order",
        aggregate_id=order_id,
        event_type="orders.order_status_changed",
        payload=payload,
        schema=OUTBOX_SCHEMA,
    )
    emit(
        conn,
        aggregate_type="order",
        aggregate_id=order_id,
        event_type="order.status_changed",
        payload=payload,
        schema=OUTBOX_SCHEMA,
    )
    emit(
        conn,
        aggregate_type="order",
        aggregate_id=order_id,
        event_type="order.changed",
        payload=payload,
        schema=OUTBOX_SCHEMA,
    )

    order["status"] = to_status
    if new_pickup_code:
        order["pickup_code"] = new_pickup_code
    if collected_mode:
        order["collected_mode"] = collected_mode
        order["payment_status"] = "paid"
    return order
