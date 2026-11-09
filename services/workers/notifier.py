"""
Notifier Worker (Spec 16 §5.2 & Track 4).
Consumes order, issue, and approval events from Redis Streams (cp.events)
and sends Web Push notifications to store staff.
"""

import json
import logging
import time
from typing import Any, Dict
import psycopg2

from .base import is_running, record_heartbeat
from .config import get_worker_settings
from .consumer import StreamConsumer
from services.storeops.app.storeapp.push import send_store_push_notification

logger = logging.getLogger("cartpilot.workers.notifier")


def handle_notifier_event(
    conn: psycopg2.extensions.connection,
    event_type: str,
    payload: Dict[str, Any],
    msg_id: str,
    fields: Dict[str, Any],
) -> None:
    """
    Handles event notifications by triggering web push alerts for store staff.
    """
    # 1. New Order Placed / Confirmed
    if event_type in ("order.placed", "order.status_changed"):
        status = payload.get("status")
        store_id = payload.get("store_id")

        if store_id and (event_type == "order.placed" or status in ("CONFIRMED", "RESERVED")):
            total_paise = payload.get("total_amount_paise") or payload.get("total_paise", 0)
            rupees = round(total_paise / 100.0)
            cust = str(payload.get("customer_name", "Customer")).split()[0]
            channel = str(payload.get("channel", "Online")).capitalize()
            items = payload.get("item_count", 1)

            title = f"New order ₹{rupees}"
            body = f"{cust} · {channel} · {items} items"
            url = "/store-admin/orders?tab=new"

            sent = send_store_push_notification(store_id, title, body, url)
            logger.info(f"Sent order push to {sent} devices for store {store_id}")

    # 2. Problem / Order Issue Created
    elif event_type in ("order_issue.created", "issue.created"):
        store_id = payload.get("store_id")
        if store_id:
            cust = payload.get("customer_name", "Customer")
            code = payload.get("order_code", "")
            kind = payload.get("kind", "issue").replace("_", " ")

            title = f"Problem reported: {kind}"
            body = f"{cust} reported an issue on #{code}" if code else f"{cust} reported an issue"
            url = "/store-admin/orders?tab=issues"

            sent = send_store_push_notification(store_id, title, body, url)
            logger.info(f"Sent issue push to {sent} devices for store {store_id}")

    # 3. Approval Requested
    elif event_type == "approval.requested":
        store_id = payload.get("store_id")
        if store_id:
            action_type = payload.get("action_type", "action").replace("_", " ")
            requested_by = payload.get("requested_by_name", "Staff")

            title = "Approval required"
            body = f"{requested_by} requested approval for {action_type}"
            url = "/store-admin/approvals"

            sent = send_store_push_notification(store_id, title, body, url)
            logger.info(f"Sent approval push to {sent} devices for store {store_id}")


def run_notifier_loop() -> None:
    """
    Main loop for Notifier worker.
    """
    settings = get_worker_settings()
    logger.info("🚀 CartPilot Notifier Worker Started")

    consumer = StreamConsumer(
        consumer_name="notifier_1",
        group_name=settings.notifier_group,
        stream_name=settings.events_stream,
        db_url=settings.database_core_url,
        handler=handle_notifier_event,
    )

    last_heartbeat = 0.0
    total_processed = 0

    while is_running():
        now = time.time()
        count = consumer.process_batch(count=50, block_ms=1000)
        total_processed += count

        if now - last_heartbeat >= settings.heartbeat_interval_seconds:
            record_heartbeat(
                worker_name="notifier",
                details={"total_notifications_evaluated": total_processed},
                db_url=settings.database_core_url,
            )
            last_heartbeat = now

    logger.info("🛑 CartPilot Notifier Worker Stopped cleanly.")


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    run_notifier_loop()
