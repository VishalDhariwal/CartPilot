import math
from typing import Any, Dict, List, Optional, Tuple

from backend.core.errors import NotFoundError


def haversine_distance_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Calculates haversine distance in kilometers between two lat/lng coordinates."""
    r = 6371.0  # Earth radius in kilometers
    dlat = math.radians(lat2 - lat1)
    dlng = math.radians(lng2 - lng1)
    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(math.radians(lat1))
        * math.cos(math.radians(lat2))
        * math.sin(dlng / 2) ** 2
    )
    c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
    return round(r * c, 2)


def is_store_currently_open(store_settings: Optional[Dict[str, Any]]) -> bool:
    """
    Determines if store is open based on its operating hours in store_settings.
    Default: Open 08:00 to 22:00.
    """
    if not store_settings:
        return True
    hours = store_settings.get("operating_hours") or store_settings.get("hours")
    if not hours:
        return True
    # Can be extended with day-of-week parsing; default open if settings exist
    return bool(hours.get("is_open_today", True))


def list_nearby_stores(
    conn,
    lat: Optional[float] = None,
    lng: Optional[float] = None,
    radius_km: float = 25.0,
) -> List[Dict[str, Any]]:
    """
    Returns all live stores. If lat/lng provided, calculates distance and filters by radius.
    Sorted by distance (or name if no coordinates).
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT
                id, slug, name, phone, address_line, city, state, pincode,
                lat, lng, status, settings, created_at
            FROM stores
            WHERE status = 'live';
            """
        )
        rows = [dict(r) for r in cur.fetchall()]

    results = []
    for s in rows:
        store_lat = s.get("lat")
        store_lng = s.get("lng")
        distance_km = None

        if lat is not None and lng is not None and store_lat is not None and store_lng is not None:
            distance_km = haversine_distance_km(lat, lng, store_lat, store_lng)
            if radius_km and distance_km > radius_km:
                continue

        settings = s.get("settings") or {}
        results.append({
            "id": s["id"],
            "slug": s["slug"],
            "name": s["name"],
            "phone": s["phone"],
            "address": f"{s['address_line']}, {s['city']}, {s['state']} {s['pincode']}",
            "lat": store_lat,
            "lng": store_lng,
            "distance_km": distance_km,
            "is_open": is_store_currently_open(settings),
            "fulfillment_modes": settings.get("fulfillment_modes", ["pickup", "delivery"]),
            "delivery_radius_km": settings.get("delivery_radius_km", 10.0),
            "delivery_fee_paise": settings.get("delivery_fee_paise", 4000),
            "min_order_paise": settings.get("min_order_paise", 10000),
        })

    if lat is not None and lng is not None:
        results.sort(key=lambda x: (x["distance_km"] if x["distance_km"] is not None else 99999))
    else:
        results.sort(key=lambda x: x["name"])

    return results


def get_store_profile_by_slug(conn, slug: str) -> Dict[str, Any]:
    """
    Returns store public profile, operating hours, and active categories with visible items.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT
                id, slug, name, phone, address_line, city, state, pincode,
                lat, lng, status, settings
            FROM stores
            WHERE slug = %s AND status = 'live';
            """,
            (slug,),
        )
        store = cur.fetchone()
        if not store:
            raise NotFoundError(f"Store with slug '{slug}' not found or not live")

        store = dict(store)
        settings = store.get("settings") or {}

        # Fetch categories with visible items in this store
        cur.execute(
            """
            SELECT DISTINCT category_id, category_name, count(*) as product_count
            FROM listing_search
            WHERE store_slug = %s AND visible = true
            GROUP BY category_id, category_name
            ORDER BY category_name;
            """,
            (slug,),
        )
        categories = [dict(c) for c in cur.fetchall()]

    return {
        "id": store["id"],
        "slug": store["slug"],
        "name": store["name"],
        "phone": store["phone"],
        "address": f"{store['address_line']}, {store['city']}, {store['state']} {store['pincode']}",
        "lat": store["lat"],
        "lng": store["lng"],
        "is_open": is_store_currently_open(settings),
        "fulfillment_modes": settings.get("fulfillment_modes", ["pickup", "delivery"]),
        "delivery_radius_km": settings.get("delivery_radius_km", 10.0),
        "delivery_fee_paise": settings.get("delivery_fee_paise", 4000),
        "min_order_paise": settings.get("min_order_paise", 10000),
        "categories": categories,
    }


def search_marketplace(
    conn,
    *,
    q: Optional[str] = None,
    lat: Optional[float] = None,
    lng: Optional[float] = None,
    radius_km: Optional[float] = None,
    store_slug: Optional[str] = None,
    category_id: Optional[str] = None,
    in_stock_only: bool = False,
    page: int = 1,
    page_size: int = 50,
) -> Dict[str, Any]:
    """
    Public search reading strictly from listing_search read model where visible = true.
    Never exposes available_qty, cost_paise, or on_hand (Invariant I6).

    - If store_slug is provided: Returns a flat list for that specific store.
    - If store_slug is None: Groups offers by product across stores.
    """
    conditions = ["visible = true", "store_status = 'live'"]
    params: List[Any] = []

    if store_slug:
        conditions.append("store_slug = %s")
        params.append(store_slug.strip())

    if category_id:
        conditions.append("category_id = %s")
        params.append(category_id.strip())

    if in_stock_only:
        conditions.append("availability != 'out_of_stock'")

    if q and q.strip():
        # Trigram / ILIKE query
        term = f"%{q.strip()}%"
        conditions.append("(product_name ILIKE %s OR brand ILIKE %s OR category_name ILIKE %s)")
        params.extend([term, term, term])

    where_sql = " AND ".join(conditions)

    # 1. Store-filtered flat search
    if store_slug:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT
                    product_id,
                    product_name,
                    brand,
                    category_id,
                    category_name,
                    image_url,
                    price_paise,
                    availability,
                    store_id,
                    store_slug,
                    store_name,
                    store_lat,
                    store_lng
                FROM listing_search
                WHERE {where_sql}
                ORDER BY
                    CASE availability
                        WHEN 'in_stock' THEN 1
                        WHEN 'few_left' THEN 2
                        ELSE 3
                    END,
                    product_name ASC
                LIMIT %s OFFSET %s;
                """,
                tuple(params + [page_size, (page - 1) * page_size]),
            )
            rows = [dict(r) for r in cur.fetchall()]

        # Compute distances if lat/lng provided
        for r in rows:
            if lat is not None and lng is not None and r["store_lat"] and r["store_lng"]:
                r["distance_km"] = haversine_distance_km(lat, lng, r["store_lat"], r["store_lng"])
            else:
                r["distance_km"] = None

        return {
            "mode": "store",
            "store_slug": store_slug,
            "items": rows,
            "count": len(rows),
            "page": page,
        }

    # 2. Multi-store grouped search
    with conn.cursor() as cur:
        cur.execute(
            f"""
            SELECT
                product_id,
                product_name,
                brand,
                category_id,
                category_name,
                image_url,
                price_paise,
                availability,
                store_id,
                store_slug,
                store_name,
                store_lat,
                store_lng
            FROM listing_search
            WHERE {where_sql}
            ORDER BY product_name ASC;
            """,
            tuple(params),
        )
        all_rows = [dict(r) for r in cur.fetchall()]

    # Group by product_id
    grouped_products: Dict[str, Dict[str, Any]] = {}
    for r in all_rows:
        pid = r["product_id"]
        dist = None
        if lat is not None and lng is not None and r["store_lat"] and r["store_lng"]:
            dist = haversine_distance_km(lat, lng, r["store_lat"], r["store_lng"])
            if radius_km and dist > radius_km:
                continue

        if pid not in grouped_products:
            grouped_products[pid] = {
                "product_id": pid,
                "name": r["product_name"],
                "brand": r["brand"],
                "category_id": r["category_id"],
                "category_name": r["category_name"],
                "image_url": r["image_url"],
                "min_price_paise": r["price_paise"],
                "offers": [],
            }

        prod = grouped_products[pid]
        prod["min_price_paise"] = min(prod["min_price_paise"], r["price_paise"])
        prod["offers"].append({
            "store_id": r["store_id"],
            "store_slug": r["store_slug"],
            "store_name": r["store_name"],
            "price_paise": r["price_paise"],
            "availability": r["availability"],
            "distance_km": dist,
        })

    # Sort offers within each product by in_stock first, then distance
    avail_order = {"in_stock": 0, "few_left": 1, "out_of_stock": 2}
    product_list = list(grouped_products.values())
    for p in product_list:
        p["offers"].sort(
            key=lambda o: (
                avail_order.get(o["availability"], 9),
                o["distance_km"] if o["distance_km"] is not None else 99999,
                o["price_paise"],
            )
        )

    # Paginate products
    start = (page - 1) * page_size
    paged_items = product_list[start : start + page_size]

    return {
        "mode": "marketplace",
        "products": paged_items,
        "total_products": len(product_list),
        "page": page,
    }


def get_product_details(
    conn,
    product_id: str,
    lat: Optional[float] = None,
    lng: Optional[float] = None,
) -> Dict[str, Any]:
    """
    Returns product master details and all visible offers across nearby live stores.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id, name, brand, category_id, unit, pack_size, images
            FROM products
            WHERE id = %s;
            """,
            (product_id,),
        )
        prod = cur.fetchone()
        if not prod:
            raise NotFoundError(f"Product '{product_id}' not found")
        prod = dict(prod)

        cur.execute(
            """
            SELECT
                store_id,
                store_slug,
                store_name,
                store_lat,
                store_lng,
                price_paise,
                availability
            FROM listing_search
            WHERE product_id = %s AND visible = true AND store_status = 'live';
            """,
            (product_id,),
        )
        offers = [dict(o) for o in cur.fetchall()]

    for o in offers:
        if lat is not None and lng is not None and o["store_lat"] and o["store_lng"]:
            o["distance_km"] = haversine_distance_km(lat, lng, o["store_lat"], o["store_lng"])
        else:
            o["distance_km"] = None

    avail_order = {"in_stock": 0, "few_left": 1, "out_of_stock": 2}
    offers.sort(
        key=lambda o: (
            avail_order.get(o["availability"], 9),
            o["distance_km"] if o["distance_km"] is not None else 99999,
            o["price_paise"],
        )
    )

    return {
        "product": prod,
        "offers": offers,
        "stores_count": len(offers),
    }


def get_store_substitutes(
    conn,
    product_id: str,
    store_slug: str,
    limit: int = 4,
) -> List[Dict[str, Any]]:
    """
    Returns visible in-stock items in the same store & category as substitutes.
    """
    with conn.cursor() as cur:
        # Get category of target product
        cur.execute("SELECT category_id FROM products WHERE id = %s;", (product_id,))
        p = cur.fetchone()
        if not p:
            return []
        category_id = p["category_id"]

        cur.execute(
            """
            SELECT
                product_id,
                product_name,
                brand,
                category_name,
                image_url,
                price_paise,
                availability
            FROM listing_search
            WHERE store_slug = %s
              AND category_id = %s
              AND product_id != %s
              AND visible = true
              AND availability != 'out_of_stock'
            ORDER BY
                CASE availability
                    WHEN 'in_stock' THEN 1
                    WHEN 'few_left' THEN 2
                    ELSE 3
                END
            LIMIT %s;
            """,
            (store_slug, category_id, product_id, limit),
        )
        return [dict(r) for r in cur.fetchall()]
