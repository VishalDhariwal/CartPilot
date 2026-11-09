"""
services.inventory.app.sweeper
30-Second Background Reservation Sweeper (Spec 17 §4.2, Track C1)

Finds active reservations whose expires_at deadline has passed, releases their
stock reservations, and emits reservation.expired to outbox so Orders can
transition order status to EXPIRED.
"""

import asyncio
import logging
from typing import Dict, List
import psycopg2

from cartpilot_common.db import system_transaction
from cartpilot_common.outbox import emit

logger = logging.getLogger("cartpilot.inventory.sweeper")


def sweep_expired_reservations(batch_size: int = 200) -> int:
    """
    Releases active reservations whose expires_at deadline has passed.
    Uses FOR UPDATE SKIP LOCKED to prevent duplicate concurrent processing.
    Emits reservation.expired {order_id, store_id, tenant_id} into outbox.
    Returns the count of orders whose reservations were swept.
    """
    try:
        with system_transaction() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT id, order_id, store_id, tenant_id, product_id, qty
                    FROM reservations
                    WHERE status = 'active' AND expires_at < now()
                    ORDER BY id ASC
                    LIMIT %s
                    FOR UPDATE SKIP LOCKED;
                    """,
                    (batch_size,),
                )
                expired_rows = cur.fetchall()
                if not expired_rows:
                    return 0

                orders_map: Dict[str, List[dict]] = {}
                for r in expired_rows:
                    oid = r["order_id"]
                    orders_map.setdefault(oid, []).append(r)

                for order_id, rows in orders_map.items():
                    store_id = rows[0]["store_id"]
                    tenant_id = rows[0]["tenant_id"]

                    for r in rows:
                        cur.execute(
                            """
                            UPDATE stock_levels
                            SET reserved = GREATEST(0, reserved - %s), version = version + 1, updated_at = now()
                            WHERE store_id = %s AND product_id = %s;
                            """,
                            (r["qty"], r["store_id"], r["product_id"]),
                        )
                        cur.execute(
                            """
                            UPDATE reservations
                            SET status = 'expired', updated_at = now()
                            WHERE id = %s;
                            """,
                            (r["id"],),
                        )

                    # Emit reservation.expired event to inventory.outbox
                    emit(
                        conn,
                        "reservation",
                        order_id,
                        "reservation.expired",
                        {
                            "order_id": order_id,
                            "store_id": store_id,
                            "tenant_id": tenant_id,
                            "expired_items": [{"product_id": r["product_id"], "qty": r["qty"]} for r in rows],
                        },
                        schema="inventory",
                    )

                return len(orders_map)
    except Exception as e:
        logger.error(f"Sweeper execution error: {e}")
        return 0


async def run_sweeper_loop(interval_seconds: int = 30) -> None:
    """Asynchronous background loop running inside the Inventory service."""
    logger.info(f"Inventory reservation sweeper started (interval: {interval_seconds}s)")
    while True:
        try:
            swept = sweep_expired_reservations()
            if swept > 0:
                logger.info(f"Sweeper released reservations for {swept} expired orders")
        except asyncio.CancelledError:
            logger.info("Sweeper loop cancelled; shutting down")
            break
        except Exception as e:
            logger.error(f"Unexpected error in sweeper loop: {e}")
        await asyncio.sleep(interval_seconds)
