import argparse
import sys
from typing import Any, Dict, Optional

from cartpilot_common.db import system_transaction
from cartpilot_common.availability import compute_availability, normalize_pack_options
from psycopg2.extras import Json


def refresh_listing(conn, store_id: str, product_id: str) -> Optional[Dict[str, Any]]:
    """
    Idempotently refreshes the read model row in market.listing_search for (store_id, product_id).
    Calculates availability and visibility from active source tables.
    """
    with conn.cursor() as cur:
        # Load all metadata needed to compute availability
        cur.execute(
            """
            SELECT
                s.id as store_id,
                s.tenant_id,
                s.slug as store_slug,
                s.name as store_name,
                s.lat as store_lat,
                s.lng as store_lng,
                s.status as store_status,
                s.settings as store_settings,
                p.id as product_id,
                p.name as product_name,
                p.brand,
                p.unit,
                p.images,
                c.id as category_id,
                c.name as category_name,
                c.restricted,
                c.default_online_buffer,
                c.few_left_threshold,
                sp.price_paise,
                sp.mrp_paise,
                sp.online_price_paise,
                sp.listed,
                sp.active,
                sp.online_buffer,
                sp.max_online_qty,
                sp.pack_options,
                sp.price_unit_qty,
                COALESCE(sl.on_hand, 0) as on_hand,
                COALESCE(sl.reserved, 0) as reserved
            FROM store_products sp
            JOIN stores s ON s.id = sp.store_id
            JOIN products p ON p.id = sp.product_id
            JOIN categories c ON c.id = p.category_id
            LEFT JOIN stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
            WHERE sp.store_id = %s AND sp.product_id = %s;
            """,
            (store_id, product_id),
        )
        row = cur.fetchone()

        if not row:
            # If product is no longer linked to store, remove from search index
            cur.execute(
                "DELETE FROM market.listing_search WHERE store_id = %s AND product_id = %s;",
                (store_id, product_id),
            )
            return None

        # Compute authoritative availability & visibility
        avail = compute_availability(
            store={"status": row["store_status"], "settings": row["store_settings"]},
            store_product={
                "listed": row["listed"],
                "active": row["active"],
                "online_buffer": row["online_buffer"],
                "max_online_qty": row["max_online_qty"],
                "pack_options": row["pack_options"],
            },
            category={
                "restricted": row["restricted"],
                "default_online_buffer": row["default_online_buffer"],
                "few_left_threshold": row["few_left_threshold"],
            },
            stock_level={"on_hand": row["on_hand"], "reserved": row["reserved"]},
            product={"unit": row["unit"]},
        )

        effective_price = row["online_price_paise"] or row["price_paise"]
        image_url = None
        images = row.get("images")
        if images and isinstance(images, list) and len(images) > 0:
            image_url = images[0]

        # Upsert into market.listing_search read model
        cur.execute(
            """
            INSERT INTO market.listing_search (
                store_id,
                product_id,
                tenant_id,
                store_slug,
                store_name,
                store_lat,
                store_lng,
                store_status,
                product_name,
                brand,
                category_id,
                category_name,
                image_url,
                price_paise,
                mrp_paise,
                availability,
                available_qty,
                visible,
                unit,
                price_unit_qty,
                pack_options,
                search_tsv,
                updated_at
            ) VALUES (
                %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
                %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
                %s,
                setweight(to_tsvector('english', COALESCE(%s, '')), 'A') ||
                setweight(to_tsvector('english', COALESCE(%s, '')), 'B') ||
                setweight(to_tsvector('english', COALESCE(%s, '')), 'C'),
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
                updated_at = EXCLUDED.updated_at
            RETURNING store_id, product_id, available_qty, availability, visible;
            """,
            (
                row["store_id"],
                row["product_id"],
                row["tenant_id"],
                row["store_slug"],
                row["store_name"],
                row["store_lat"],
                row["store_lng"],
                row["store_status"],
                row["product_name"],
                row["brand"],
                row["category_id"],
                row["category_name"],
                image_url,
                effective_price,
                row["mrp_paise"],
                avail.state,
                avail.available_qty,
                avail.visible,
                row["unit"],
                row["price_unit_qty"] or 1,
                Json(normalize_pack_options(row["pack_options"])) if row["unit"] in ("g", "ml") else None,
                row["product_name"],
                row["brand"] or "",
                row["category_name"],
            ),
        )
        upserted = cur.fetchone()
        return dict(upserted)


def rebuild_index(store_id: Optional[str] = None) -> int:
    """Rebuilds the entire market.listing_search read model."""
    print("🔄 [INDEX] Starting market.listing_search rebuild...")
    total = 0
    with system_transaction() as conn:
        with conn.cursor() as cur:
            if store_id:
                cur.execute("SELECT DISTINCT store_id, product_id FROM store_products WHERE store_id = %s;", (store_id,))
            else:
                cur.execute("SELECT DISTINCT store_id, product_id FROM store_products;")
            pairs = cur.fetchall()

        for p in pairs:
            refresh_listing(conn, p["store_id"], p["product_id"])
            total += 1

    print(f"✅ [INDEX] Rebuilt {total} listing_search index rows.")
    return total
