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

                    elif event_type == "order.changed":
                        # Push notification for store members on new order
                        new_status = payload.get("status")
                        store_id = payload.get("store_id")
                        if new_status in ("CONFIRMED", "RESERVED") and store_id:
                            order_id = payload.get("order_id") or aggregate_id
                            cur.execute(
                                """
                                SELECT o.total_amount_paise, o.channel, o.order_code,
                                       COALESCE(c.name, 'Customer') AS customer_name,
                                       (SELECT count(*) FROM order_items WHERE order_id = o.id) AS item_count
                                FROM orders o
                                LEFT JOIN customers c ON c.id = o.customer_id
                                WHERE o.id = %s;
                                """,
                                (order_id,),
                            )
                            ord_info = cur.fetchone()
                            if ord_info:
                                rupees = round(ord_info["total_amount_paise"] / 100.0)
                                cust = ord_info["customer_name"].split()[0]
                                channel = ord_info["channel"].capitalize()
                                items = ord_info["item_count"]
                                title = f"New order ₹{rupees}"
                                body = f"{cust} · {channel} · {items} items"
                                from backend.storeapp.push import send_store_push_notification
                                send_store_push_notification(store_id, title, body, "/store-admin/orders?tab=new")

                    elif event_type == "issue.created":
                        store_id = payload.get("store_id")
                        if store_id:
                            cust = payload.get("customer_name", "Customer")
                            code = payload.get("order_code", "")
                            kind = payload.get("kind", "issue").replace("_", " ")
                            title = f"Problem reported: {kind}"
                            body = f"{cust} reported an issue on #{code}"
                            from backend.storeapp.push import send_store_push_notification
                            send_store_push_notification(store_id, title, body, "/store-admin/orders?tab=issues")

                    elif event_type == "rating.created":
                        store_id = payload.get("store_id")
                        stars = payload.get("stars", 5)
                        if store_id and stars <= 2:
                            cust = payload.get("customer_name", "Customer")
                            comment = payload.get("comment", "")
                            title = f"Low rating received: {stars}★"
                            body = f"{cust}: {comment[:60] if comment else 'Needs attention'}"
                            from backend.storeapp.push import send_store_push_notification
                            send_store_push_notification(store_id, title, body, "/store-admin/orders?tab=ratings")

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
