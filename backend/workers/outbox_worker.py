import logging
import traceback
from typing import Optional

from backend.core.db import transaction
from backend.marketplace.listing_index import refresh_listing, refresh_store_listings

logger = logging.getLogger("cartpilot.worker.outbox")


def process_outbox_batch(batch_size: int = 100) -> int:
    """
    Processes a batch of unprocessed events from the outbox table.
    Uses FOR UPDATE SKIP LOCKED for safe concurrent worker execution.
    Dispatches by event_type.
    """
    processed_count = 0

    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, aggregate_type, aggregate_id, event_type, payload, attempts
                FROM outbox
                WHERE processed_at IS NULL AND attempts < 10
                ORDER BY id ASC
                LIMIT %s
                FOR UPDATE SKIP LOCKED;
                """,
                (batch_size,),
            )
            events = cur.fetchall()

            for event in events:
                event_id = event["id"]
                event_type = event["event_type"]
                payload = event["payload"]
                aggregate_id = event["aggregate_id"]

                try:
                    if event_type in ("stock.changed", "listing.changed"):
                        store_id = payload.get("store_id")
                        product_id = payload.get("product_id")
                        if not store_id and ":" in aggregate_id:
                            store_id, product_id = aggregate_id.split(":", 1)
                        if store_id and product_id:
                            refresh_listing(conn, store_id, product_id)

                    elif event_type == "store.changed":
                        store_id = payload.get("store_id") or aggregate_id
                        if store_id:
                            refresh_store_listings(conn, store_id)

                    elif event_type == "product.changed":
                        product_id = payload.get("product_id") or aggregate_id
                        cur.execute("SELECT store_id FROM store_products WHERE product_id = %s;", (product_id,))
                        stores = [r["store_id"] for r in cur.fetchall()]
                        for s_id in stores:
                            refresh_listing(conn, s_id, product_id)

                    # Mark event as processed
                    cur.execute(
                        "UPDATE outbox SET processed_at = now() WHERE id = %s;",
                        (event_id,),
                    )
                    processed_count += 1

                except Exception as e:
                    logger.error(f"Error processing outbox event {event_id} ({event_type}): {e}")
                    cur.execute(
                        """
                        UPDATE outbox
                        SET attempts = attempts + 1, last_error = %s
                        WHERE id = %s;
                        """,
                        (str(e) + "\n" + traceback.format_exc(), event_id),
                    )

    return processed_count
