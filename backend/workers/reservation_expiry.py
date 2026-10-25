import logging
from typing import Optional

from backend.core.db import system_transaction
from backend.inventory.service import release_reservations

logger = logging.getLogger("cartpilot.worker.reservation_expiry")


def process_expired_reservations(batch_size: int = 200) -> int:
    """
    Releases active reservations whose expires_at deadline has passed.
    Uses FOR UPDATE SKIP LOCKED to prevent duplicate processing.
    """
    expired_count = 0

    with system_transaction() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, order_id
                FROM reservations
                WHERE status = 'active' AND expires_at < now()
                LIMIT %s
                FOR UPDATE SKIP LOCKED;
                """,
                (batch_size,),
            )
            orders = list(dict.fromkeys(r["order_id"] for r in cur.fetchall()))

    from backend.orders.state_machine import transition_order, ACTOR_SYSTEM, STATUS_EXPIRED

    for order_id in orders:
        try:
            with system_transaction() as conn:
                # Check if order exists
                with conn.cursor() as cur:
                    cur.execute("SELECT id, status FROM orders WHERE id = %s;", (order_id,))
                    order_row = cur.fetchone()

                if order_row and order_row["status"] in ("PENDING_PAYMENT", "RESERVED"):
                    transition_order(
                        conn,
                        order_id=order_id,
                        to_status=STATUS_EXPIRED,
                        actor_type=ACTOR_SYSTEM,
                        note="Hold deadline reached; reservation expired",
                    )
                elif order_row and order_row["status"] in ("CONFIRMED", "PICKING", "READY_FOR_PICKUP"):
                    # Paid order still being handled: keep holding its stock. Releasing here would let the
                    # same goods be sold again and the final handover would never deduct stock.
                    from backend.inventory.service import extend_reservations
                    extend_reservations(conn, order_id=order_id, extend_by_minutes=1440)
                    logger.warning(f"Order {order_id} still {order_row['status']} after hold deadline; hold extended 24h")
                    continue
                else:
                    # Direct reservation release fallback
                    release_reservations(
                        conn,
                        order_id=order_id,
                        to_status="expired",
                        reason="Hold deadline reached",
                    )

            expired_count += 1
            logger.info(f"Released expired reservations for order {order_id}")
        except Exception as e:
            logger.error(f"Failed to release expired reservations for order {order_id}: {e}")

    return expired_count
