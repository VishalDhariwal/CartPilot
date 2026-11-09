import json
import math
import time
import zoneinfo
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from cartpilot_common.errors import NotFoundError


class SimpleTtlCache:
    def __init__(self, ttl_seconds: float = 60.0, max_entries: int = 500):
        self.ttl = ttl_seconds
        self.max_entries = max_entries
        self.cache: Dict[str, Tuple[Any, float]] = {}

    def get(self, key: str) -> Optional[Any]:
        now = time.time()
        if key in self.cache:
            val, expiry = self.cache[key]
            if now < expiry:
                return val
            del self.cache[key]
        return None

    def set(self, key: str, val: Any) -> None:
        now = time.time()
        if len(self.cache) >= self.max_entries:
            oldest_key = min(self.cache.keys(), key=lambda k: self.cache[k][1])
            del self.cache[oldest_key]
        self.cache[key] = (val, now + self.ttl)

    def clear(self) -> None:
        self.cache.clear()


search_cache = SimpleTtlCache(ttl_seconds=60.0, max_entries=500)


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



def _delivery_terms(modes, radius_km, lat, lng, fee_paise):
    """
    Delivery is only real when the store enabled it AND it can actually be fulfilled
    (radius set and store location known) -- the same rules orders/service.py enforces.
    Returns (modes_shown_to_customers, delivery_fee_paise or None when delivery is not offered).
    A fee of 0 on a store that really delivers means free delivery; None means "no delivery".
    """
    modes = list(modes or [])
    deliverable = "delivery" in modes and radius_km is not None and lat is not None and lng is not None
    if not deliverable:
        return [m for m in modes if m != "delivery"], None
    return modes, int(fee_paise or 0)


def is_open_at(
    opening_hours: Optional[Any],
    timezone_str: Optional[str] = "Asia/Kolkata",
    now_utc: Optional[datetime] = None,
) -> Tuple[bool, str]:
    """
    Evaluates whether a store is currently open based on operating_hours and timezone (C4).
    Supports:
    - Empty or missing: (False, "Hours not set")
    - Array format: {"mon": [["08:00", "22:00"]], ...}
    - Object format: {"monday": {"open": "07:00", "close": "23:00"}, ...}
    - Overnight spans: e.g. "20:00" to "02:00"
    """
    if not opening_hours or not isinstance(opening_hours, dict) or len(opening_hours) == 0:
        return False, "Hours not set"

    try:
        tz = zoneinfo.ZoneInfo(timezone_str or "Asia/Kolkata")
    except Exception:
        tz = zoneinfo.ZoneInfo("Asia/Kolkata")

    if now_utc is None:
        now_utc = datetime.now(timezone.utc)
    elif now_utc.tzinfo is None:
        now_utc = now_utc.replace(tzinfo=timezone.utc)

    local_dt = now_utc.astimezone(tz)
    cur_time_str = local_dt.strftime("%H:%M")

    day_abbrs = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
    day_fulls = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]

    dow_idx = local_dt.weekday()  # 0 = Monday
    today_abbr = day_abbrs[dow_idx]
    today_full = day_fulls[dow_idx]

    yesterday_idx = (dow_idx - 1) % 7
    yest_abbr = day_abbrs[yesterday_idx]
    yest_full = day_fulls[yesterday_idx]

    def _extract_intervals(day_key1: str, day_key2: str) -> List[Tuple[str, str]]:
        raw = opening_hours.get(day_key1) or opening_hours.get(day_key2) or opening_hours.get(day_key1.capitalize()) or opening_hours.get(day_key2.capitalize())
        if not raw:
            return []
        intervals = []
        if isinstance(raw, list):
            for item in raw:
                if isinstance(item, (list, tuple)) and len(item) == 2:
                    intervals.append((str(item[0]), str(item[1])))
                elif isinstance(item, dict) and "open" in item and "close" in item:
                    intervals.append((str(item["open"]), str(item["close"])))
        elif isinstance(raw, dict) and "open" in raw and "close" in raw:
            intervals.append((str(raw["open"]), str(raw["close"])))
        return intervals

    today_intervals = _extract_intervals(today_abbr, today_full)
    yest_intervals = _extract_intervals(yest_abbr, yest_full)

    # 1. Check yesterday's overnight spans (open > close, e.g. 20:00 to 02:00)
    for op, cl in yest_intervals:
        if op > cl and cur_time_str < cl:
            return True, f"Open until {cl}"

    # 2. Check today's intervals
    for op, cl in today_intervals:
        if op <= cl:
            if op <= cur_time_str < cl:
                return True, f"Open until {cl}"
        else:  # Overnight starting today
            if cur_time_str >= op:
                return True, f"Open until {cl} tomorrow"

    # If not open, find today's upcoming opening time if any
    if today_intervals:
        for op, cl in today_intervals:
            if cur_time_str < op:
                return False, f"Closed · Opens today at {op}"

    return False, "Closed"


def is_store_currently_open(store_data: Optional[Dict[str, Any]]) -> bool:
    """
    Backward-compatible boolean open check.
    """
    if not store_data:
        return False

    hours = store_data.get("opening_hours")
    tz = store_data.get("timezone", "Asia/Kolkata")
    if hours:
        is_op, _ = is_open_at(hours, tz)
        return is_op

    settings = store_data.get("settings") if isinstance(store_data.get("settings"), dict) else store_data
    if isinstance(settings, dict):
        hours = settings.get("opening_hours") or settings.get("hours")
        if hours:
            is_op, _ = is_open_at(hours, tz)
            return is_op

    return False


def list_nearby_stores(
    conn,
    lat: Optional[float] = None,
    lng: Optional[float] = None,
    radius_km: float = 25.0,
    q: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    Returns all live stores reading strictly from store table columns (C3 & C4).
    If q provided, matches store name via ILIKE or trigram similarity.
    If lat/lng provided, calculates distance and filters by radius.
    """
    where_clauses = ["status = 'live'"]
    params: List[Any] = []
    clean_q = q.strip() if q else None
    if clean_q:
        where_clauses.append("(name ILIKE %s OR similarity(name, %s) >= 0.25)")
        params.extend([f"%{clean_q}%", clean_q])

    where_sql = " AND ".join(where_clauses)

    with conn.cursor() as cur:
        cur.execute(
            f"""
            SELECT
                id, slug, name, phone, address_line, city, state, pincode,
                lat, lng, status, settings, timezone, opening_hours,
                fulfillment_modes, delivery_radius_km, delivery_fee_paise, min_order_paise,
                rating_avg, rating_count,
                created_at
            FROM stores
            WHERE {where_sql};
            """,
            tuple(params),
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

        # Parse fulfillment modes
        modes = s.get("fulfillment_modes")
        if isinstance(modes, str):
            try:
                modes = json.loads(modes)
            except Exception:
                modes = ["pickup"]
        elif not isinstance(modes, list):
            modes = ["pickup"]

        deliv_radius = float(s["delivery_radius_km"]) if s.get("delivery_radius_km") is not None else None
        modes, delivery_fee_paise = _delivery_terms(modes, deliv_radius, s.get("lat"), s.get("lng"), s.get("delivery_fee_paise"))
        min_order_paise = int(s.get("min_order_paise") or 0)

        is_open, hours_status = is_open_at(s.get("opening_hours"), s.get("timezone", "Asia/Kolkata"))

        results.append({
            "id": s["id"],
            "slug": s["slug"],
            "name": s["name"],
            "phone": s["phone"],
            "address": f"{s['address_line']}, {s['city']}, {s['state']} {s['pincode']}",
            "lat": store_lat,
            "lng": store_lng,
            "distance_km": distance_km,
            "is_open": is_open,
            "hours_status": hours_status,
            "fulfillment_modes": modes,
            "delivery_radius_km": deliv_radius,
            "delivery_fee_paise": delivery_fee_paise,
            "min_order_paise": min_order_paise,
            "rating_avg": float(s["rating_avg"]) if s.get("rating_avg") is not None else None,
            "rating_count": int(s.get("rating_count") or 0),
        })

    if lat is not None and lng is not None:
        results.sort(key=lambda x: (x["distance_km"] if x["distance_km"] is not None else 99999))
    else:
        results.sort(key=lambda x: x["name"])

    return results


def get_store_profile_by_slug(conn, slug: str) -> Dict[str, Any]:
    """
    Returns store public profile, operating hours, and active categories with visible items (C3 & C4).
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT
                id, slug, name, phone, address_line, city, state, pincode,
                lat, lng, status, settings, timezone, opening_hours,
                fulfillment_modes, delivery_radius_km, delivery_fee_paise, min_order_paise,
                rating_avg, rating_count
            FROM stores
            WHERE slug = %s AND status = 'live';
            """,
            (slug,),
        )
        store = cur.fetchone()
        if not store:
            raise NotFoundError(f"Store with slug '{slug}' not found or not live")

        store = dict(store)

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

    modes = store.get("fulfillment_modes")
    if isinstance(modes, str):
        try:
            modes = json.loads(modes)
        except Exception:
            modes = ["pickup"]
    elif not isinstance(modes, list):
        modes = ["pickup"]

    deliv_radius = float(store["delivery_radius_km"]) if store.get("delivery_radius_km") is not None else None
    modes, delivery_fee_paise = _delivery_terms(modes, deliv_radius, store.get("lat"), store.get("lng"), store.get("delivery_fee_paise"))
    min_order_paise = int(store.get("min_order_paise") or 0)

    is_open, hours_status = is_open_at(store.get("opening_hours"), store.get("timezone", "Asia/Kolkata"))

    return {
        "id": store["id"],
        "slug": store["slug"],
        "name": store["name"],
        "phone": store["phone"],
        "address": f"{store['address_line']}, {store['city']}, {store['state']} {store['pincode']}",
        "lat": store["lat"],
        "lng": store["lng"],
        "is_open": is_open,
        "hours_status": hours_status,
        "fulfillment_modes": modes,
        "delivery_radius_km": deliv_radius,
        "delivery_fee_paise": delivery_fee_paise,
        "min_order_paise": min_order_paise,
        "rating_avg": float(store["rating_avg"]) if store.get("rating_avg") is not None else None,
        "rating_count": int(store.get("rating_count") or 0),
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
    sort: str = "relevance",
    min_price_paise: Optional[int] = None,
    max_price_paise: Optional[int] = None,
    brands: Optional[List[str]] = None,
    page: int = 1,
    page_size: int = 24,
) -> Dict[str, Any]:
    """
    Public search reading strictly from listing_search read model where visible = true.
    Never exposes available_qty, cost_paise, or on_hand (Invariant I6).
    Supports sorting, price range, brand filters, pagination, and pre-filter facets.
    """
    page_size = max(1, min(page_size, 60))
    page = max(1, page)

    # 0. Check in-process TTL cache (60s) for non-store multi-store queries
    cache_key = None
    if not store_slug:
        rlat = round(lat, 2) if lat is not None else None
        rlng = round(lng, 2) if lng is not None else None
        b_str = ",".join(sorted(brands or []))
        cache_key = f"srch:{q}:{rlat}:{rlng}:{radius_km}:{category_id}:{in_stock_only}:{sort}:{min_price_paise}:{max_price_paise}:{b_str}:{page}:{page_size}"
        cached = search_cache.get(cache_key)
        if cached is not None:
            return cached

    # 1. Base conditions (before brand and price filters, for facets)
    base_conditions = ["visible = true", "store_status = 'live'"]
    base_params: List[Any] = []

    if store_slug:
        base_conditions.append("store_slug = %s")
        base_params.append(store_slug.strip())

    if category_id:
        base_conditions.append("category_id = %s")
        base_params.append(category_id.strip())

    if in_stock_only:
        base_conditions.append("availability != 'out_of_stock'")

    if q and q.strip():
        term = f"%{q.strip()}%"
        base_conditions.append("(product_name ILIKE %s OR brand ILIKE %s OR category_name ILIKE %s)")
        base_params.extend([term, term, term])

    base_where_sql = " AND ".join(base_conditions)

    # 2. Compute Facets over the base filtered set
    facets: Dict[str, Any] = {
        "brands": [],
        "categories": [],
        "price": {"min_paise": 0, "max_paise": 1000000},
    }
    with conn.cursor() as cur:
        # Brands facet
        cur.execute(
            f"""
            SELECT brand, COUNT(DISTINCT product_id) AS cnt
            FROM listing_search
            WHERE {base_where_sql} AND brand IS NOT NULL AND brand != ''
            GROUP BY brand
            ORDER BY cnt DESC, brand ASC
            LIMIT 40;
            """,
            tuple(base_params),
        )
        facets["brands"] = [{"name": r["brand"], "count": r["cnt"]} for r in cur.fetchall()]

        # Categories facet
        cur.execute(
            f"""
            SELECT category_id, category_name, COUNT(DISTINCT product_id) AS cnt
            FROM listing_search
            WHERE {base_where_sql}
            GROUP BY category_id, category_name
            ORDER BY cnt DESC
            LIMIT 30;
            """,
            tuple(base_params),
        )
        facets["categories"] = [
            {"id": r["category_id"], "name": r["category_name"], "count": r["cnt"]}
            for r in cur.fetchall()
        ]

        # Price bounds facet
        cur.execute(
            f"""
            SELECT MIN(price_paise) AS min_p, MAX(price_paise) AS max_p
            FROM listing_search
            WHERE {base_where_sql};
            """,
            tuple(base_params),
        )
        p_row = cur.fetchone()
        if p_row and p_row["min_p"] is not None:
            facets["price"] = {
                "min_paise": p_row["min_p"],
                "max_paise": p_row["max_p"],
            }

    # 3. Add brand and price filters for actual items query
    item_conditions = list(base_conditions)
    item_params = list(base_params)

    if brands:
        clean_brands = [b.strip() for b in brands if b.strip()]
        if clean_brands:
            item_conditions.append("brand = ANY(%s)")
            item_params.append(clean_brands)

    if min_price_paise is not None:
        item_conditions.append("price_paise >= %s")
        item_params.append(min_price_paise)

    if max_price_paise is not None:
        item_conditions.append("price_paise <= %s")
        item_params.append(max_price_paise)

    item_where_sql = " AND ".join(item_conditions)

    # 4. Sorting expression
    sort_sql = """
        CASE availability
            WHEN 'in_stock' THEN 1
            WHEN 'few_left' THEN 2
            ELSE 3
        END,
        product_name ASC
    """
    if sort == "price_asc":
        sort_sql = "price_paise ASC, product_name ASC"
    elif sort == "price_desc":
        sort_sql = "price_paise DESC, product_name ASC"
    elif sort == "newest":
        sort_sql = "updated_at DESC"

    # 5. Store-filtered flat search
    if store_slug:
        with conn.cursor() as cur:
            # Count total
            cur.execute(
                f"SELECT COUNT(*) AS total FROM listing_search WHERE {item_where_sql};",
                tuple(item_params),
            )
            total_count = cur.fetchone()["total"]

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
                    mrp_paise,
                    availability,
                    unit,
                    price_unit_qty,
                    pack_options,
                    store_id,
                    store_slug,
                    store_name,
                    store_lat,
                    store_lng
                FROM listing_search
                WHERE {item_where_sql}
                ORDER BY {sort_sql}
                LIMIT %s OFFSET %s;
                """,
                tuple(item_params + [page_size, (page - 1) * page_size]),
            )
            rows = [dict(r) for r in cur.fetchall()]

        for r in rows:
            if lat is not None and lng is not None and r.get("store_lat") and r.get("store_lng"):
                r["distance_km"] = haversine_distance_km(lat, lng, r["store_lat"], r["store_lng"])
            else:
                r["distance_km"] = None

        if sort == "distance" and lat is not None and lng is not None:
            rows.sort(key=lambda x: (x["distance_km"] if x["distance_km"] is not None else 99999))

        return {
            "mode": "store",
            "store_slug": store_slug,
            "items": rows,
            "products": rows,
            "total": total_count,
            "count": len(rows),
            "page": page,
            "page_size": page_size,
            "facets": facets,
        }

    # 6. Multi-store grouped search with SQL bounding box, haversine, best-offer ranking, and pagination
    has_coords = lat is not None and lng is not None
    distance_select = "NULL::numeric"
    distance_args: List[Any] = []

    if has_coords:
        distance_select = """
            ROUND((6371.0 * 2.0 * ASIN(SQRT(
                POWER(SIN(RADIANS(store_lat - %s) / 2.0), 2) +
                COS(RADIANS(%s)) * COS(RADIANS(store_lat)) *
                POWER(SIN(RADIANS(store_lng - %s) / 2.0), 2)
            )))::numeric, 2)
        """
        distance_args = [lat, lat, lng]

    # Bounding box filter when radius_km and coords are given
    if has_coords and radius_km:
        lat_delta = radius_km / 111.0
        lng_delta = radius_km / (111.0 * max(0.001, math.cos(math.radians(lat))))
        item_conditions.append("store_lat BETWEEN %s AND %s")
        item_params.extend([lat - lat_delta, lat + lat_delta])
        item_conditions.append("store_lng BETWEEN %s AND %s")
        item_params.extend([lng - lng_delta, lng + lng_delta])

    item_where_sql = " AND ".join(item_conditions)

    # Order By SQL on grouped products
    if sort == "price_asc":
        grouped_order_by = "min_price_paise ASC, product_name ASC"
    elif sort == "price_desc":
        grouped_order_by = "min_price_paise DESC, product_name ASC"
    elif sort == "distance" and has_coords:
        grouped_order_by = "distance_km ASC NULLS LAST, product_name ASC"
    else:
        grouped_order_by = "avail_rank ASC, distance_km ASC NULLS LAST, product_name ASC"

    # Query for best offer per product and total count
    offset = (page - 1) * page_size
    query_params = distance_args + item_params
    radius_filter = ""
    if has_coords and radius_km:
        radius_filter = f"WHERE fo.distance_km <= {float(radius_km)}"

    with conn.cursor() as cur:
        sql = f"""
        WITH filtered_offers AS (
            SELECT
                product_id,
                product_name,
                brand,
                category_id,
                category_name,
                image_url,
                price_paise,
                mrp_paise,
                availability,
                unit,
                price_unit_qty,
                pack_options,
                store_id,
                store_slug,
                store_name,
                store_lat,
                store_lng,
                {distance_select} AS distance_km,
                CASE availability
                    WHEN 'in_stock' THEN 1
                    WHEN 'few_left' THEN 2
                    ELSE 3
                END AS avail_rank
            FROM listing_search
            WHERE {item_where_sql}
        ),
        ranked_offers AS (
            SELECT
                fo.*,
                ROW_NUMBER() OVER (
                    PARTITION BY fo.product_id
                    ORDER BY fo.avail_rank ASC, fo.distance_km ASC NULLS LAST, fo.price_paise ASC
                ) AS rn,
                COUNT(*) OVER (PARTITION BY fo.product_id) AS offer_count,
                MIN(fo.price_paise) OVER (PARTITION BY fo.product_id) AS min_price_paise
            FROM filtered_offers fo
            {radius_filter}
        ),
        best_offers AS (
            SELECT
                ro.*,
                COUNT(*) OVER () AS total_count
            FROM ranked_offers ro
            WHERE ro.rn = 1
        )
        SELECT *
        FROM best_offers
        ORDER BY {grouped_order_by}
        LIMIT %s OFFSET %s;
        """
        cur.execute(sql, tuple(query_params + [page_size, offset]))
        page_rows = [dict(r) for r in cur.fetchall()]

        total_count = page_rows[0]["total_count"] if page_rows else 0

        # Now fetch top 3 offers for the products on this page
        offers_by_pid: Dict[str, List[Dict[str, Any]]] = {}
        if page_rows:
            pids = [r["product_id"] for r in page_rows]
            offers_sql = f"""
            WITH page_offers AS (
                SELECT
                    product_id,
                    store_id,
                    store_slug,
                    store_name,
                    price_paise,
                    mrp_paise,
                    availability,
                    pack_options,
                    {distance_select} AS distance_km,
                    ROW_NUMBER() OVER (
                        PARTITION BY product_id
                        ORDER BY (CASE availability WHEN 'in_stock' THEN 1 WHEN 'few_left' THEN 2 ELSE 3 END) ASC,
                                 {distance_select} ASC NULLS LAST,
                                 price_paise ASC
                    ) AS rn
                FROM listing_search
                WHERE product_id = ANY(%s) AND visible = true AND store_status = 'live'
            )
            SELECT product_id, store_id, store_slug, store_name, price_paise, mrp_paise, availability, pack_options, distance_km
            FROM page_offers
            WHERE rn <= 3;
            """
            cur.execute(offers_sql, tuple(distance_args + distance_args + [pids]))
            for o in cur.fetchall():
                pid = o["product_id"]
                offers_by_pid.setdefault(pid, []).append({
                    "store_id": o["store_id"],
                    "store_slug": o["store_slug"],
                    "store_name": o["store_name"],
                    "price_paise": o["price_paise"],
                    "mrp_paise": o.get("mrp_paise"),
                    "availability": o["availability"],
                    "pack_options": o.get("pack_options"),
                    "distance_km": float(o["distance_km"]) if o.get("distance_km") is not None else None,
                })

    # Assemble response items
    items = []
    for r in page_rows:
        pid = r["product_id"]
        dist = float(r["distance_km"]) if r.get("distance_km") is not None else None
        best = {
            "store_id": r["store_id"],
            "store_slug": r["store_slug"],
            "store_name": r["store_name"],
            "price_paise": r["price_paise"],
            "mrp_paise": r.get("mrp_paise"),
            "availability": r["availability"],
            "pack_options": r.get("pack_options"),
            "distance_km": dist,
        }
        prod_offers = offers_by_pid.get(pid, [best])
        items.append({
            "product_id": pid,
            "name": r["product_name"],
            "product_name": r["product_name"],
            "brand": r["brand"],
            "category_id": r["category_id"],
            "category_name": r["category_name"],
            "image_url": r["image_url"],
            "price_paise": r["price_paise"],
            "mrp_paise": r.get("mrp_paise"),
            "min_price_paise": r["min_price_paise"],
            "availability": r["availability"],
            "unit": r.get("unit") or "piece",
            "price_unit_qty": r.get("price_unit_qty") or 1,
            "pack_options": r.get("pack_options"),
            "store_id": r["store_id"],
            "store_slug": r["store_slug"],
            "store_name": r["store_name"],
            "distance_km": dist,
            "best_offer": best,
            "offers": prod_offers,
        })

    result = {
        "mode": "marketplace",
        "items": items,
        "products": items,
        "total": total_count,
        "count": len(items),
        "page": page,
        "page_size": page_size,
        "facets": facets,
    }

    if cache_key:
        search_cache.set(cache_key, result)

    return result


def list_marketplace_categories(
    conn,
    lat: Optional[float] = None,
    lng: Optional[float] = None,
    radius_km: float = 25.0,
    store_slug: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    Returns the category tree with count of visible items. Hides empty categories.
    Cached for 60s.
    """
    cache_key = f"cat:{round(lat, 2) if lat is not None else None}:{round(lng, 2) if lng is not None else None}:{radius_km}:{store_slug or 'all'}"
    cached = search_cache.get(cache_key)
    if cached is not None:
        return cached

    query = """
        SELECT 
            c.id,
            c.name,
            c.parent_id,
            COUNT(DISTINCT ls.product_id) AS product_count
        FROM categories c
        JOIN listing_search ls ON ls.category_id = c.id
        WHERE ls.visible = true AND ls.store_status = 'live' AND ls.availability != 'out_of_stock'
    """
    params: Dict[str, Any] = {}
    if store_slug:
        query += " AND ls.store_slug = %(store_slug)s "
        params["store_slug"] = store_slug

    query += """
        GROUP BY c.id, c.name, c.parent_id
        HAVING COUNT(DISTINCT ls.product_id) > 0
        ORDER BY product_count DESC, c.name ASC;
    """

    with conn.cursor() as cur:
        cur.execute(query, params)
        rows = [dict(r) for r in cur.fetchall()]
        search_cache.set(cache_key, rows)
        return rows


def suggest_autocomplete(
    conn,
    q: str,
    lat: Optional[float] = None,
    lng: Optional[float] = None,
    limit: int = 8,
) -> List[Dict[str, Any]]:
    """
    Fast (<150ms) autocomplete suggestions across products, categories, brands, and stores.
    Cached for 60s.
    """
    clean_q = (q or "").strip()
    if not clean_q or len(clean_q) < 2:
        return []

    cache_key = f"sug:{clean_q.lower()}:{limit}"
    cached = search_cache.get(cache_key)
    if cached is not None:
        return cached

    pattern = f"%{clean_q}%"
    results: List[Dict[str, Any]] = []

    with conn.cursor() as cur:
        # 1. Product suggestions (max 4)
        cur.execute(
            """
            SELECT DISTINCT product_id, product_name
            FROM listing_search
            WHERE visible = true AND store_status = 'live' AND product_name ILIKE %s
            ORDER BY product_name ASC
            LIMIT 4;
            """,
            (pattern,)
        )
        for r in cur.fetchall():
            results.append({
                "type": "product",
                "label": r["product_name"],
                "id_or_slug": r["product_id"],
            })

        # 2. Brand suggestions (max 2)
        cur.execute(
            """
            SELECT DISTINCT brand
            FROM listing_search
            WHERE visible = true AND store_status = 'live' AND brand IS NOT NULL AND brand != '' AND brand ILIKE %s
            ORDER BY brand ASC
            LIMIT 2;
            """,
            (pattern,)
        )
        for r in cur.fetchall():
            results.append({
                "type": "brand",
                "label": r["brand"],
                "id_or_slug": r["brand"],
            })

        # 3. Category suggestions (max 2)
        cur.execute(
            """
            SELECT id, name
            FROM categories
            WHERE name ILIKE %s
            ORDER BY name ASC
            LIMIT 2;
            """,
            (pattern,)
        )
        for r in cur.fetchall():
            results.append({
                "type": "category",
                "label": r["name"],
                "id_or_slug": r["id"],
            })

        # 4. Store suggestions (max 3, includes rating)
        cur.execute(
            """
            SELECT slug, name, rating_avg, rating_count
            FROM stores
            WHERE status = 'live' AND (name ILIKE %s OR similarity(name, %s) >= 0.25)
            ORDER BY similarity(name, %s) DESC, name ASC
            LIMIT 3;
            """,
            (pattern, clean_q, clean_q)
        )
        for r in cur.fetchall():
            results.append({
                "type": "store",
                "label": r["name"],
                "id_or_slug": r["slug"],
                "rating_avg": float(r["rating_avg"]) if r.get("rating_avg") is not None else None,
                "rating_count": int(r.get("rating_count") or 0),
            })

    out = results[:limit]
    search_cache.set(cache_key, out)
    return out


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
                availability,
                unit,
                price_unit_qty,
                pack_options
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
                availability,
                unit,
                price_unit_qty,
                pack_options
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
