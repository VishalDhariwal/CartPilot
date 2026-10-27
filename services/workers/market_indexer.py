"""
Market Indexer Worker (Spec 16 §5.2 & Track 4).
Consumes store, listing, and order events from Redis Streams (cp.events)
and maintains market.listing_search, market.store_directory, and market.ratable_orders read models.
"""

import json
import logging
import time
from typing import Any, Dict
import psycopg2
from psycopg2.extras import Json

from .base import is_running, record_heartbeat
from .config import get_worker_settings
from .consumer import StreamConsumer

logger = logging.getLogger("cartpilot.workers.market_indexer")


def handle_market_event(
    conn: psycopg2.extensions.connection,
    event_type: str,
    payload: Dict[str, Any],
    msg_id: str,
    fields: Dict[str, Any],
) -> None:
    """
    Idempotent event dispatcher for Marketplace read models.
    """
    with conn.cursor() as cur:
        # 1. Store updates
        if event_type in ("store.updated", "store.status_changed"):
            store_id = payload.get("store_id") or payload.get("id")
            if not store_id:
                return

            tenant_id = payload.get("tenant_id", "ten_default")
            name = payload.get("name", "Store")
            slug = payload.get("slug", store_id)
            status = payload.get("status", "live")
            timezone_str = payload.get("timezone", "Asia/Kolkata")
            opening_hours = payload.get("opening_hours")
            fulfillment_modes = payload.get("fulfillment_modes", ["pickup", "delivery"])
            radius_km = payload.get("delivery_radius_km", 25.0)
            fee_paise = payload.get("delivery_fee_paise", 0)
            min_order_paise = payload.get("min_order_paise", 0)
            rating_avg = payload.get("rating_avg")
            rating_count = payload.get("rating_count", 0)

            cur.execute(
                """
                INSERT INTO market.store_directory (
                    store_id, tenant_id, name, slug, status, timezone,
                    opening_hours, fulfillment_modes, delivery_radius_km,
                    delivery_fee_paise, min_order_paise, rating_avg, rating_count, updated_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now())
                ON CONFLICT (store_id) DO UPDATE SET
                    name = EXCLUDED.name,
                    slug = EXCLUDED.slug,
                    status = EXCLUDED.status,
                    timezone = EXCLUDED.timezone,
                    opening_hours = EXCLUDED.opening_hours,
                    fulfillment_modes = EXCLUDED.fulfillment_modes,
                    delivery_radius_km = EXCLUDED.delivery_radius_km,
                    delivery_fee_paise = EXCLUDED.delivery_fee_paise,
                    min_order_paise = EXCLUDED.min_order_paise,
                    rating_avg = EXCLUDED.rating_avg,
                    rating_count = EXCLUDED.rating_count,
                    updated_at = now();
                """,
                (
                    store_id,
                    tenant_id,
                    name,
                    slug,
                    status,
                    timezone_str,
                    Json(opening_hours) if opening_hours else None,
                    Json(fulfillment_modes) if fulfillment_modes else Json(["pickup"]),
                    radius_km,
                    fee_paise,
                    min_order_paise,
                    rating_avg,
                    rating_count,
                ),
            )

            # Update store metadata in listing_search
            cur.execute(
                """
                UPDATE market.listing_search
                SET store_slug = %s, store_name = %s, updated_at = now()
                WHERE store_id = %s;
                """,
                (slug, name, store_id),
            )

        # 2. Listing snapshot (from Core or rebuild)
        elif event_type == "listing.snapshot":
            store_id = payload.get("store_id")
            product_id = payload.get("product_id")
            if not store_id or not product_id:
                return

            p_name = payload.get("product_name", "")
            brand = payload.get("brand", "")
            cat_name = payload.get("category_name", "")

            cur.execute(
                """
                INSERT INTO market.listing_search (
                    store_id, product_id, tenant_id, store_slug, store_name,
                    store_lat, store_lng, store_status, product_name, brand,
                    category_id, category_name, image_url, price_paise, mrp_paise,
                    availability, available_qty, visible, unit, price_unit_qty,
                    pack_options, search_tsv, updated_at
                )
                VALUES (
                    %s, %s, %s, %s, %s,
                    %s, %s, %s, %s, %s,
                    %s, %s, %s, %s, %s,
                    %s, %s, %s, %s, %s,
                    %s,
                    to_tsvector('english', coalesce(%s, '') || ' ' || coalesce(%s, '') || ' ' || coalesce(%s, '')),
                    now()
                )
                ON CONFLICT (store_id, product_id) DO UPDATE SET
                    tenant_id = EXCLUDED.tenant_id,
                    store_slug = EXCLUDED.store_slug,
                    store_name = EXCLUDED.store_name,
                    store_lat = EXCLUDED.store_lat,
                    store_lng = EXCLUDED.store_lng,
                    store_status = EXCLUDED.store_status,
                    product_name = EXCLUDED.product_name,
                    brand = EXCLUDED.brand,
                    category_id = EXCLUDED.category_id,
                    category_name = EXCLUDED.category_name,
                    image_url = EXCLUDED.image_url,
                    price_paise = EXCLUDED.price_paise,
                    mrp_paise = EXCLUDED.mrp_paise,
                    availability = EXCLUDED.availability,
                    available_qty = EXCLUDED.available_qty,
                    visible = EXCLUDED.visible,
                    unit = EXCLUDED.unit,
                    price_unit_qty = EXCLUDED.price_unit_qty,
                    pack_options = EXCLUDED.pack_options,
                    search_tsv = EXCLUDED.search_tsv,
                    updated_at = now();
                """,
                (
                    store_id,
                    product_id,
                    payload.get("tenant_id", "ten_default"),
                    payload.get("store_slug", store_id),
                    payload.get("store_name", store_id),
                    payload.get("store_lat"),
                    payload.get("store_lng"),
                    payload.get("store_status", "live"),
                    p_name,
                    brand,
                    payload.get("category_id", "cat_general"),
                    cat_name,
                    payload.get("image_url"),
                    payload.get("price_paise", 0),
                    payload.get("mrp_paise"),
                    payload.get("availability", "out_of_stock"),
                    payload.get("available_qty", 0),
                    payload.get("visible", False),
                    payload.get("unit", "piece"),
                    payload.get("price_unit_qty", 1),
                    Json(payload.get("pack_options", [])),
                    p_name,
                    brand,
                    cat_name,
                ),
            )

        # 3. Listing removed
        elif event_type == "listing.removed":
            store_id = payload.get("store_id")
            product_id = payload.get("product_id")
            if store_id and product_id:
                cur.execute(
                    "DELETE FROM market.listing_search WHERE store_id = %s AND product_id = %s;",
                    (store_id, product_id),
                )

        # 4. Order completed -> ratable orders
        elif event_type == "order.completed":
            order_id = payload.get("order_id") or payload.get("id")
            store_id = payload.get("store_id")
            customer_id = payload.get("customer_id")
            if order_id and store_id:
                cur.execute(
                    """
                    INSERT INTO market.ratable_orders (order_id, store_id, customer_id, completed_at)
                    VALUES (%s, %s, %s, now())
                    ON CONFLICT (order_id) DO NOTHING;
                    """,
                    (order_id, store_id, customer_id),
                )

        # 5. Legacy/Transitional event compatibility (stock.changed, listing.changed, store.changed)
        elif event_type in ("stock.changed", "listing.changed"):
            store_id = payload.get("store_id")
            product_id = payload.get("product_id")
            if store_id and product_id:
                from services.market.app.listing_index import refresh_listing
                refresh_listing(conn, store_id, product_id)

        elif event_type == "store.changed":
            store_id = payload.get("store_id")
            if store_id:
                from services.market.app.listing_index import refresh_store_listings
                refresh_store_listings(conn, store_id)


def run_market_indexer_loop() -> None:
    """
    Main loop for Market Indexer worker.
    """
    settings = get_worker_settings()
    logger.info("🚀 CartPilot Market Indexer Worker Started")

    consumer = StreamConsumer(
        consumer_name="market_indexer_1",
        group_name=settings.market_indexer_group,
        stream_name=settings.events_stream,
        db_url=settings.database_market_url,
        handler=handle_market_event,
    )

    last_heartbeat = 0.0
    total_indexed = 0

    while is_running():
        now = time.time()
        count = consumer.process_batch(count=50, block_ms=1000)
        total_indexed += count

        if now - last_heartbeat >= settings.heartbeat_interval_seconds:
            record_heartbeat(
                worker_name="market_indexer",
                details={"total_events_processed": total_indexed},
                db_url=settings.database_market_url,
            )
            last_heartbeat = now

    logger.info("🛑 CartPilot Market Indexer Worker Stopped cleanly.")


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    run_market_indexer_loop()
