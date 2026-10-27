"""
services.workers.catalog_consumer
Catalog Event Ingestion & Cost Synchronization Consumer (Spec 17 §4.5, Track C2)

Consumes business events from Redis Streams (cp.events) and updates Catalog tables:
- procurement.goods_received -> updates store_products cost_paise and cost_unit_qty
"""

import logging
import time
from typing import Any, Dict
import psycopg2

from .base import is_running, record_heartbeat
from .config import get_worker_settings
from .consumer import StreamConsumer

logger = logging.getLogger("cartpilot.workers.catalog_consumer")


def handle_catalog_event(
    conn: psycopg2.extensions.connection,
    event_type: str,
    payload: Dict[str, Any],
    msg_id: str,
    fields: Dict[str, Any],
) -> None:
    """
    Idempotent event consumer updating Catalog tables.
    """
    with conn.cursor() as cur:
        # -------------------------------------------------------------------
        # 1. Procurement Goods Received: procurement.goods_received
        # -------------------------------------------------------------------
        if event_type == "procurement.goods_received":
            store_id = payload.get("store_id")
            tenant_id = payload.get("tenant_id")
            lines = payload.get("lines", [])

            for line in lines:
                product_id = line.get("product_id")
                unit_cost = line.get("unit_cost_paise")
                cost_qty = int(line.get("cost_unit_qty") or 1)

                if store_id and product_id and unit_cost is not None:
                    cur.execute(
                        """
                        UPDATE catalog.store_products
                        SET cost_paise = %s, cost_unit_qty = %s, updated_at = now()
                        WHERE store_id = %s AND product_id = %s;
                        """,
                        (unit_cost, cost_qty, store_id, product_id),
                    )
                    logger.debug(
                        f"Updated cost for product {product_id} at store {store_id} to {unit_cost} paise"
                    )


def run_catalog_consumer_loop() -> None:
    """
    Main loop for the Catalog Event Consumer.
    Consumes events from Redis Stream cp.events and updates Catalog tables.
    """
    settings = get_worker_settings()
    logger.info("🚀 CartPilot Catalog Event Consumer Started")

    consumer = StreamConsumer(
        consumer_name="worker_catalog_consumer",
        group_name=settings.catalog_consumer_group,
        stream_name=settings.events_stream,
        db_url=settings.database_catalog_url,
        handler=handle_catalog_event,
    )

    last_heartbeat = 0.0

    while is_running():
        now = time.time()
        try:
            consumer.process_batch(count=50, block_ms=1000)
        except Exception as e:
            logger.error(f"Error in catalog consumer batch: {e}")
            time.sleep(1.0)

        if now - last_heartbeat >= settings.heartbeat_interval_seconds:
            record_heartbeat(
                worker_name="catalog_consumer",
                details={"status": "healthy"},
                db_url=settings.database_catalog_url,
            )
            last_heartbeat = now
