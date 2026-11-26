import json
import logging
import math
import time
import zoneinfo
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple
from psycopg2.extras import RealDictCursor

from cartpilot_common.availability import LOOSE_UNITS, normalize_pack_options
from cartpilot_common.errors import NotFoundError
from cartpilot_common.typesense_client import search_typesense_listings
from cartpilot_common.ai_search import generate_embedding
from cartpilot_common.recipes import find_recipe_intent

logger = logging.getLogger("cartpilot.market.search")


def sellable_pack_options(
    unit: Optional[str],
    pack_options: Any,
    available_qty: Optional[int] = None,
) -> Optional[List[int]]:
    """Return online pack sizes (grams/ml) allowed by store configuration and current available stock."""
    if unit not in LOOSE_UNITS:
        return None
    packs = normalize_pack_options(pack_options)
    if available_qty is not None:
        if available_qty <= 0:
            return []
        packs = [p for p in packs if p <= int(available_qty)]
    return packs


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
    (radius set and store location known).
    Returns (modes_shown_to_customers, delivery_fee_paise or None when delivery is not offered).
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
    """Backward-compatible boolean open check."""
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
    Returns all live stores reading strictly from store_directory read model (Spec 16 §2.1 & §4.3).
    """
    where_clauses = ["status = 'live'"]
    params: List[Any] = []
    clean_q = q.strip() if q else None
    if clean_q:
        where_clauses.append("(name ILIKE %s OR similarity(name, %s) >= 0.25)")
        params.extend([f"%{clean_q}%", clean_q])

    where_sql = " AND ".join(where_clauses)

    with conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            f"""
            SELECT
                store_id as id, slug, name, phone, address_line, city, state, pincode,
                lat, lng, status, settings, timezone, opening_hours,
                fulfillment_modes, delivery_radius_km, delivery_fee_paise, min_order_paise,
                rating_avg, rating_count,
                updated_at as created_at
            FROM store_directory
            WHERE {where_sql};
            """,
            tuple(params),
        )
        rows = [dict(r) for r in cur.fetchall()]

    results = []
    for s in rows:
        store_lat = float(s["lat"]) if s.get("lat") is not None else None
        store_lng = float(s["lng"]) if s.get("lng") is not None else None
        distance_km = None

        if lat is not None and lng is not None and store_lat is not None and store_lng is not None:
            distance_km = haversine_distance_km(lat, lng, store_lat, store_lng)
            if radius_km and distance_km > radius_km:
                continue

        modes = s.get("fulfillment_modes")
        if isinstance(modes, str):
            try:
                modes = json.loads(modes)
            except Exception:
                modes = ["pickup"]
        elif not isinstance(modes, list):
            modes = ["pickup"]

        deliv_radius = float(s["delivery_radius_km"]) if s.get("delivery_radius_km") is not None else None
        modes, delivery_fee_paise = _delivery_terms(modes, deliv_radius, store_lat, store_lng, s.get("delivery_fee_paise"))
        min_order_paise = int(s.get("min_order_paise") or 0)

        is_open, hours_status = is_open_at(s.get("opening_hours"), s.get("timezone", "Asia/Kolkata"))

        results.append({
            "id": s["id"],
            "slug": s["slug"],
            "name": s["name"],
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

    # If strict distance radius eliminated all stores, show all live stores sorted by distance
    if not results and rows:
        for s in rows:
            store_lat = float(s["lat"]) if s.get("lat") is not None else None
            store_lng = float(s["lng"]) if s.get("lng") is not None else None
            distance_km = None
            if lat is not None and lng is not None and store_lat is not None and store_lng is not None:
                distance_km = haversine_distance_km(lat, lng, store_lat, store_lng)

            modes = s.get("fulfillment_modes")
            if isinstance(modes, str):
                try:
                    modes = json.loads(modes)
                except Exception:
                    modes = ["pickup"]
            elif not isinstance(modes, list):
                modes = ["pickup"]

            deliv_radius = float(s["delivery_radius_km"]) if s.get("delivery_radius_km") is not None else None
            modes, delivery_fee_paise = _delivery_terms(modes, deliv_radius, store_lat, store_lng, s.get("delivery_fee_paise"))
            min_order_paise = int(s.get("min_order_paise") or 0)
            is_open, hours_status = is_open_at(s.get("opening_hours"), s.get("timezone", "Asia/Kolkata"))

            results.append({
                "id": s["id"],
                "slug": s["slug"],
                "name": s["name"],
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

    # Sort stores: open stores first, then by distance (if provided), then by name
    results.sort(
        key=lambda x: (
            0 if x["is_open"] else 1,
            x["distance_km"] if x["distance_km"] is not None else 99999,
            x["name"],
        )
    )
    return results


def get_store_profile_by_slug(conn, slug: str) -> Dict[str, Any]:
    """
    Returns store public profile reading strictly from store_directory and listing_search.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT
                store_id as id, slug, name, phone, address_line, city, state, pincode,
                lat, lng, status, settings, timezone, opening_hours,
                fulfillment_modes, delivery_radius_km, delivery_fee_paise, min_order_paise,
                rating_avg, rating_count
            FROM store_directory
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

    store_lat = float(store["lat"]) if store.get("lat") is not None else None
    store_lng = float(store["lng"]) if store.get("lng") is not None else None
    deliv_radius = float(store["delivery_radius_km"]) if store.get("delivery_radius_km") is not None else None
    modes, delivery_fee_paise = _delivery_terms(modes, deliv_radius, store_lat, store_lng, store.get("delivery_fee_paise"))
    min_order_paise = int(store.get("min_order_paise") or 0)

    is_open, hours_status = is_open_at(store.get("opening_hours"), store.get("timezone", "Asia/Kolkata"))

    return {
        "id": store["id"],
        "slug": store["slug"],
        "name": store["name"],
        "phone": store["phone"],
        "address": f"{store['address_line']}, {store['city']}, {store['state']} {store['pincode']}",
        "lat": store_lat,
        "lng": store_lng,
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


def search_marketplace_typesense(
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
) -> Optional[Dict[str, Any]]:
    """
    Ultra-low latency, in-memory fuzzy & vector search via Typesense.
    Supports native Indian language scripts, Hinglish, typo tolerance, and intent queries.
    """
    clean_q = q.strip() if q else None

    # Base filters
    filters = ["visible:=true", "store_status:=live"]
    if store_slug:
        filters.append(f"store_slug:={store_slug}")
    if category_id:
        filters.append(f"category_id:={category_id}")
    if in_stock_only:
        filters.append("availability:!=[out_of_stock]")
    if min_price_paise is not None:
        filters.append(f"price_paise:>={min_price_paise}")
    if max_price_paise is not None:
        filters.append(f"price_paise:<={max_price_paise}")
    if brands:
        escaped_brands = [b.replace(",", "\\,") for b in brands]
        filters.append(f"brand:=[{','.join(escaped_brands)}]")
    if lat is not None and lng is not None and radius_km is not None and radius_km > 0:
        filters.append(f"store_location:({lat}, {lng}, {radius_km} km)")

    filter_by = " && ".join(filters)

    # Sorting
    if sort == "price_asc":
        sort_by = "price_paise:asc"
    elif sort == "price_desc":
        sort_by = "price_paise:desc"
    elif clean_q:
        sort_by = "_text_match:desc,updated_at:desc"
    else:
        sort_by = "updated_at:desc"

    recipe = find_recipe_intent(clean_q) if clean_q else None
    search_query_str = clean_q if clean_q else "*"

    query_weights = "5,4,3,4,4,3,3,3,3,3,3,5,2" if recipe else "5,4,3,4,4,3,3,3,3,3,3,3,2"

    search_params: Dict[str, Any] = {
        "q": search_query_str,
        "query_by": "product_name,brand,category_name,tags_hi,tags_hinglish,tags_ta,tags_te,tags_mr,tags_bn,tags_gu,tags_kn,intent_keywords,description",
        "query_by_weights": query_weights,
        "prefix": "true",
        "num_typos": "2",
        "filter_by": filter_by,
        "sort_by": sort_by,
        "facet_by": "brand,category_id,category_name",
        "max_facet_values": 30,
        "page": page,
        "per_page": page_size,
    }

    if not store_slug:
        search_params["group_by"] = "product_id"
        search_params["group_limit"] = 10

    # Hybrid Search via Dense BGE-M3 Embeddings (when query is non-empty and not a pure recipe intent)
    if clean_q and not recipe:
        try:
            emb = generate_embedding(clean_q)
            if emb:
                search_params["vector_query"] = f"embedding:([{','.join(map(str, emb))}], k:100, alpha:0.6)"
        except Exception as e:
            logger.debug("Failed generating embedding for query '%s': %s", clean_q, e)

    res = search_typesense_listings(search_params)
    if not res or ("hits" not in res and "grouped_hits" not in res):
        return None

    # Process Facets
    KNOWN_CATEGORIES = {
        "cat_stationery": "Stationery & Office",
        "cat_electronics": "Electronics Accessories",
        "cat_pharma": "Pharma",
        "cat_tobacco": "Tobacco & Pan",
        "cat_alcohol": "Alcohol",
        "cat_grocery": "Grocery & Staples",
        "cat_dairy": "Dairy & Breakfast",
        "cat_beverages": "Beverages",
        "cat_snacks": "Snacks & Munchies",
        "cat_personal_care": "Personal Care",
        "cat_household": "Household Care",
        "cat_baby_care": "Baby Care",
        "cat_atta_flour": "Atta, Flours & Sooji",
        "cat_rice": "Rice & Poha",
        "cat_dals": "Dals & Pulses",
        "cat_oils_ghee": "Oils & Ghee",
        "cat_spices": "Masala & Spices",
        "cat_dry_fruits": "Dry Fruits & Nuts",
        "cat_instant": "Noodles, Breakfast & Ready to Eat",
        "cat_bakery": "Bread & Bakery",
        "cat_biscuits": "Biscuits & Cookies",
        "cat_frozen": "Frozen & Ice Cream",
        "cat_home_kitchen": "Home, Kitchen & Pooja",
    }
    brand_facets = []
    cat_map = {}
    for fc in res.get("facet_counts", []):
        fn = fc.get("field_name")
        if fn == "brand":
            brand_facets = [{"brand": c["value"], "cnt": c["count"]} for c in fc.get("counts", []) if c.get("value")]
        elif fn == "category_id":
            for c in fc.get("counts", []):
                val = c["value"]
                disp_name = KNOWN_CATEGORIES.get(val) or val.replace("cat_", "").replace("_", " ").title()
                cat_map[val] = {"id": val, "name": disp_name, "cnt": c["count"]}
        elif fn == "category_name":
            for c in fc.get("counts", []):
                cname = c["value"]
                # Match name if available
                for k in cat_map:
                    if k.endswith(cname.lower().replace(" ", "_").replace("&", "and")):
                        cat_map[k]["name"] = cname

    category_facets = list(cat_map.values())

    # Build Items
    items_out = []
    if store_slug:
        total_items = res.get("found", 0)
        for hit in res.get("hits", []):
            doc = hit["document"]
            dist_km = None
            loc = doc.get("store_location")
            if lat is not None and lng is not None and loc and len(loc) == 2:
                dist_km = haversine_distance_km(lat, lng, loc[0], loc[1])

            items_out.append({
                "product_id": doc["product_id"],
                "product_name": doc["product_name"],
                "name": doc["product_name"],
                "brand": doc.get("brand"),
                "category_id": doc["category_id"],
                "category_name": doc["category_name"],
                "image_url": doc.get("image_url"),
                "unit": doc.get("unit", "piece"),
                "price_paise": doc["price_paise"],
                "mrp_paise": doc.get("mrp_paise"),
                "availability": doc["availability"],
                "store_id": doc["store_id"],
                "store_slug": doc["store_slug"],
                "store_name": doc["store_name"],
                "distance_km": dist_km,
                "best_store": {
                    "id": doc["store_id"],
                    "slug": doc["store_slug"],
                    "name": doc["store_name"],
                    "distance_km": dist_km,
                },
                "all_offers": [{
                    "store_id": doc["store_id"],
                    "store_slug": doc["store_slug"],
                    "store_name": doc["store_name"],
                    "price_paise": doc["price_paise"],
                    "availability": doc["availability"],
                    "distance_km": dist_km,
                }],
                "stores_count": 1,
            })
    else:
        grouped = res.get("grouped_hits", [])
        total_items = res.get("found", len(grouped))
        for g in grouped:
            hits = g.get("hits", [])
            if not hits:
                continue
            primary_doc = hits[0]["document"]
            all_offers = []
            for h in hits:
                d = h["document"]
                dist_km = None
                loc = d.get("store_location")
                if lat is not None and lng is not None and loc and len(loc) == 2:
                    dist_km = haversine_distance_km(lat, lng, loc[0], loc[1])
                d_unit = d.get("unit", "piece")
                d_avail_qty = d.get("available_qty")
                d_packs = sellable_pack_options(d_unit, d.get("pack_options"), d_avail_qty)
                d_avail = (
                    "out_of_stock"
                    if (d_unit in LOOSE_UNITS and not d_packs)
                    else d["availability"]
                )
                all_offers.append({
                    "store_id": d["store_id"],
                    "store_slug": d["store_slug"],
                    "store_name": d["store_name"],
                    "price_paise": d["price_paise"],
                    "availability": d_avail,
                    "available_qty": d_avail_qty,
                    "unit": d_unit,
                    "price_unit_qty": d.get("price_unit_qty", 1),
                    "pack_options": d_packs,
                    "distance_km": dist_km,
                })

            best_dist = None
            best_loc = primary_doc.get("store_location")
            if lat is not None and lng is not None and best_loc and len(best_loc) == 2:
                best_dist = haversine_distance_km(lat, lng, best_loc[0], best_loc[1])

            p_unit = primary_doc.get("unit", "piece")
            p_avail_qty = primary_doc.get("available_qty")
            p_packs = sellable_pack_options(p_unit, primary_doc.get("pack_options"), p_avail_qty)
            p_avail = (
                "out_of_stock"
                if (p_unit in LOOSE_UNITS and not p_packs)
                else primary_doc["availability"]
            )
            if in_stock_only and p_avail == "out_of_stock":
                continue

            items_out.append({
                "product_id": primary_doc["product_id"],
                "product_name": primary_doc["product_name"],
                "name": primary_doc["product_name"],
                "brand": primary_doc.get("brand"),
                "category_id": primary_doc["category_id"],
                "category_name": primary_doc["category_name"],
                "image_url": primary_doc.get("image_url"),
                "unit": p_unit,
                "price_unit_qty": primary_doc.get("price_unit_qty", 1),
                "pack_options": p_packs,
                "available_qty": p_avail_qty,
                "price_paise": primary_doc["price_paise"],
                "mrp_paise": primary_doc.get("mrp_paise"),
                "availability": p_avail,
                "store_id": primary_doc["store_id"],
                "store_slug": primary_doc["store_slug"],
                "store_name": primary_doc["store_name"],
                "distance_km": best_dist,
                "best_store": {
                    "id": primary_doc["store_id"],
                    "slug": primary_doc["store_slug"],
                    "name": primary_doc["store_name"],
                    "distance_km": best_dist,
                },
                "all_offers": all_offers,
                "stores_count": len(all_offers),
            })

    total_pages = math.ceil(total_items / page_size) if total_items else 0
    return {
        "items": items_out,
        "total": total_items,
        "page": page,
        "page_size": page_size,
        "pages": total_pages,
        "facets": {
            "brands": brand_facets,
            "categories": category_facets,
            "price_range": {
                "min_paise": 0,
                "max_paise": 0,
            },
        },
        "recipe": recipe,
        "is_recipe_search": bool(recipe),
        "search_engine": "typesense_hybrid"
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
    Public search reading from Typesense RAM engine with PostgreSQL fallback.
    """
    cache_key = f"search:{q}:{lat}:{lng}:{radius_km}:{store_slug}:{category_id}:{in_stock_only}:{sort}:{min_price_paise}:{max_price_paise}:{brands}:{page}:{page_size}"
    cached = search_cache.get(cache_key)
    if cached is not None:
        return cached

    # Attempt Typesense Hybrid & Fuzzy Search first
    try:
        ts_result = search_marketplace_typesense(
            q=q,
            lat=lat,
            lng=lng,
            radius_km=radius_km,
            store_slug=store_slug,
            category_id=category_id,
            in_stock_only=in_stock_only,
            sort=sort,
            min_price_paise=min_price_paise,
            max_price_paise=max_price_paise,
            brands=brands,
            page=page,
            page_size=page_size,
        )
        if ts_result is not None and ts_result.get("total", 0) > 0:
            search_cache.set(cache_key, ts_result)
            return ts_result
    except Exception as e:
        logger.warning("Typesense search failed, falling back to PostgreSQL: %s", e)


    clean_q = q.strip() if q else None

    # Base WHERE clause: only visible listings from live stores
    where_clauses = ["ls.visible = true", "ls.store_status = 'live'"]
    params: List[Any] = []

    if store_slug:
        where_clauses.append("ls.store_slug = %s")
        params.append(store_slug)

    if category_id:
        where_clauses.append("ls.category_id = %s")
        params.append(category_id)

    if in_stock_only:
        where_clauses.append("ls.availability != 'out_of_stock'")

    if min_price_paise is not None:
        where_clauses.append("ls.price_paise >= %s")
        params.append(min_price_paise)

    if max_price_paise is not None:
        where_clauses.append("ls.price_paise <= %s")
        params.append(max_price_paise)

    if brands:
        placeholders = ", ".join(["%s"] * len(brands))
        where_clauses.append(f"ls.brand IN ({placeholders})")
        params.extend(brands)

    # Text search
    score_expr = "0.0"
    recipe = find_recipe_intent(clean_q) if clean_q else None
    if clean_q:
        if recipe:
            rec_conditions = ["ls.product_name ILIKE %s" for _ in recipe["search_terms"][:8]]
            where_clauses.append(
                f"(ls.search_tsv @@ plainto_tsquery('english', %s) OR ls.product_name ILIKE %s OR ({' OR '.join(rec_conditions)}))"
            )
            params.append(clean_q)
            params.append(f"%{clean_q}%")
            for term in recipe["search_terms"][:8]:
                params.append(f"%{term}%")
            score_expr = "1.0"
        else:
            where_clauses.append(
                "(ls.search_tsv @@ plainto_tsquery('english', %s) OR ls.product_name ILIKE %s OR similarity(ls.product_name, %s) >= 0.2)"
            )
            pattern = f"%{clean_q}%"
            params.extend([clean_q, pattern, clean_q])
            score_expr = f"""(
                ts_rank_cd(ls.search_tsv, plainto_tsquery('english', %s)) * 2.0 +
                similarity(ls.product_name, %s)
            )"""

    where_sql = " AND ".join(where_clauses)

    facet_params = list(params)
    if clean_q:
        facet_params = list(params)

    with conn.cursor() as cur:
        # Pre-filter Facets: Brands & Categories
        cur.execute(
            f"""
            SELECT ls.brand, COUNT(*) as cnt
            FROM listing_search ls
            WHERE {where_sql} AND ls.brand IS NOT NULL AND ls.brand != ''
            GROUP BY ls.brand
            ORDER BY cnt DESC
            LIMIT 30;
            """,
            tuple(facet_params),
        )
        brand_facets = [dict(r) for r in cur.fetchall()]

        cur.execute(
            f"""
            SELECT ls.category_id as id, ls.category_name as name, COUNT(*) as cnt
            FROM listing_search ls
            WHERE {where_sql}
            GROUP BY ls.category_id, ls.category_name
            ORDER BY cnt DESC;
            """,
            tuple(facet_params),
        )
        category_facets = [dict(r) for r in cur.fetchall()]

        # Price range bounds
        cur.execute(
            f"""
            SELECT MIN(ls.price_paise) as min_price, MAX(ls.price_paise) as max_price
            FROM listing_search ls
            WHERE {where_sql};
            """,
            tuple(facet_params),
        )
        price_bounds = cur.fetchone() or {"min_price": 0, "max_price": 0}

    # Query Execution with Grouping
    query_params: List[Any] = []
    if clean_q:
        query_params.extend([clean_q, clean_q])
    query_params.extend(params)

    if store_slug:
        # Flat item-by-item search for single store view
        count_params = list(params)
        with conn.cursor() as cur:
            cur.execute(
                f"SELECT COUNT(*) AS total FROM listing_search ls WHERE {where_sql};",
                tuple(count_params),
            )
            total_items = cur.fetchone()["total"]

        order_by_sql = "ls.product_name ASC"
        if sort == "price_asc":
            order_by_sql = "ls.price_paise ASC, ls.product_name ASC"
        elif sort == "price_desc":
            order_by_sql = "ls.price_paise DESC, ls.product_name ASC"
        elif clean_q and sort == "relevance":
            order_by_sql = "score DESC, ls.product_name ASC"

        flat_params = list(query_params)
        flat_params.extend([page_size, (page - 1) * page_size])

        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT
                    ls.store_id, ls.store_slug, ls.store_name, ls.store_lat, ls.store_lng,
                    ls.product_id, ls.product_name, ls.brand, ls.category_id, ls.category_name,
                    ls.image_url, ls.price_paise, ls.mrp_paise, ls.availability, ls.available_qty, ls.unit,
                    ls.price_unit_qty, ls.pack_options, {score_expr} AS score
                FROM listing_search ls
                WHERE {where_sql}
                ORDER BY {order_by_sql}
                LIMIT %s OFFSET %s;
                """,
                tuple(flat_params),
            )
            raw_items = [dict(r) for r in cur.fetchall()]

        items_out = []
        for r in raw_items:
            r_unit = r["unit"]
            r_avail_qty = r.get("available_qty")
            r_packs = sellable_pack_options(r_unit, r.get("pack_options"), r_avail_qty)
            r_avail = (
                "out_of_stock"
                if (r_unit in LOOSE_UNITS and not r_packs)
                else r["availability"]
            )
            if in_stock_only and r_avail == "out_of_stock":
                continue
            items_out.append({
                "product_id": r["product_id"],
                "product_name": r["product_name"],
                "name": r["product_name"],
                "brand": r["brand"],
                "category_id": r["category_id"],
                "category_name": r["category_name"],
                "image_url": r["image_url"],
                "unit": r_unit,
                "price_unit_qty": r.get("price_unit_qty", 1),
                "pack_options": r_packs,
                "available_qty": r_avail_qty,
                "price_paise": r["price_paise"],
                "mrp_paise": r["mrp_paise"],
                "availability": r_avail,
                "store_id": r["store_id"],
                "store_slug": r["store_slug"],
                "store_name": r["store_name"],
                "distance_km": None,
                "best_store": {
                    "id": r["store_id"],
                    "slug": r["store_slug"],
                    "name": r["store_name"],
                    "distance_km": None,
                },
                "all_offers": [{
                    "store_id": r["store_id"],
                    "store_slug": r["store_slug"],
                    "store_name": r["store_name"],
                    "price_paise": r["price_paise"],
                    "availability": r_avail,
                    "available_qty": r_avail_qty,
                    "unit": r_unit,
                    "price_unit_qty": r.get("price_unit_qty", 1),
                    "pack_options": r_packs,
                }],
                "stores_count": 1,
            })

        out = {
            "items": items_out,
            "total": total_items,
            "page": page,
            "page_size": page_size,
            "pages": math.ceil(total_items / page_size) if total_items else 0,
            "facets": {
                "brands": brand_facets,
                "categories": category_facets,
                "price_range": {
                    "min_paise": price_bounds["min_price"] or 0,
                    "max_paise": price_bounds["max_price"] or 0,
                },
            },
            "recipe": recipe,
            "is_recipe_search": bool(recipe),
        }
        search_cache.set(cache_key, out)
        return out

    # Grouped Marketplace View (by product_id)
    with conn.cursor() as cur:
        cur.execute(
            f"""
            SELECT COUNT(DISTINCT ls.product_id) AS total
            FROM listing_search ls
            WHERE {where_sql};
            """,
            tuple(params),
        )
        total_products = cur.fetchone()["total"]

    order_by_sql = "best_score DESC, product_name ASC"
    if sort == "price_asc":
        order_by_sql = "min_price_paise ASC, product_name ASC"
    elif sort == "price_desc":
        order_by_sql = "min_price_paise DESC, product_name ASC"

    paged_params = list(query_params)
    paged_params.extend([page_size, (page - 1) * page_size])

    with conn.cursor() as cur:
        cur.execute(
            f"""
            WITH filtered_offers AS (
                SELECT
                    ls.product_id, ls.product_name, ls.brand, ls.category_id, ls.category_name,
                    ls.image_url, ls.unit, ls.price_unit_qty, ls.pack_options, ls.price_paise, ls.mrp_paise, ls.availability, ls.available_qty,
                    ls.store_id, ls.store_slug, ls.store_name, ls.store_lat, ls.store_lng,
                    {score_expr} AS score
                FROM listing_search ls
                WHERE {where_sql}
            ),
            ranked_offers AS (
                SELECT
                    fo.*,
                    ROW_NUMBER() OVER(
                        PARTITION BY fo.product_id
                        ORDER BY
                            CASE fo.availability WHEN 'in_stock' THEN 1 WHEN 'few_left' THEN 2 ELSE 3 END ASC,
                            fo.price_paise ASC
                    ) AS rnk
                FROM filtered_offers fo
            ),
            best_offers AS (
                SELECT
                    ro.product_id, ro.product_name, ro.brand, ro.category_id, ro.category_name,
                    ro.image_url, ro.unit, ro.price_unit_qty, ro.pack_options, ro.price_paise, ro.mrp_paise, ro.availability, ro.available_qty,
                    ro.store_id, ro.store_slug, ro.store_name, ro.store_lat, ro.store_lng,
                    COUNT(*) OVER(PARTITION BY ro.product_id) AS stores_count,
                    MIN(ro.price_paise) OVER(PARTITION BY ro.product_id) AS min_price_paise,
                    MAX(ro.score) OVER(PARTITION BY ro.product_id) AS best_score
                FROM ranked_offers ro
                WHERE ro.rnk = 1
            )
            SELECT *
            FROM best_offers
            ORDER BY {order_by_sql}
            LIMIT %s OFFSET %s;
            """,
            tuple(paged_params),
        )
        page_prods = [dict(r) for r in cur.fetchall()]

    items_out = []
    if page_prods:
        pids = [p["product_id"] for p in page_prods]
        offer_params = [pids] + list(params)
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT
                    ls.product_id, ls.store_id, ls.store_slug, ls.store_name,
                    ls.store_lat, ls.store_lng, ls.price_paise, ls.availability,
                    ls.available_qty, ls.unit, ls.price_unit_qty, ls.pack_options
                FROM listing_search ls
                WHERE ls.product_id = ANY(%s) AND {where_sql}
                ORDER BY
                    CASE ls.availability WHEN 'in_stock' THEN 1 WHEN 'few_left' THEN 2 ELSE 3 END ASC,
                    ls.price_paise ASC;
                """,
                tuple(offer_params),
            )
            all_offers_list = cur.fetchall()

        offers_by_pid: Dict[str, List[Dict[str, Any]]] = {}
        for o in all_offers_list:
            pid = o["product_id"]
            if pid not in offers_by_pid:
                offers_by_pid[pid] = []

            dist_km = None
            if lat is not None and lng is not None and o["store_lat"] and o["store_lng"]:
                dist_km = haversine_distance_km(lat, lng, o["store_lat"], o["store_lng"])

            o_unit = o.get("unit", "piece")
            o_avail_qty = o.get("available_qty")
            o_packs = sellable_pack_options(o_unit, o.get("pack_options"), o_avail_qty)
            o_avail = (
                "out_of_stock"
                if (o_unit in LOOSE_UNITS and not o_packs)
                else o["availability"]
            )
            offers_by_pid[pid].append({
                "store_id": o["store_id"],
                "store_slug": o["store_slug"],
                "store_name": o["store_name"],
                "price_paise": o["price_paise"],
                "availability": o_avail,
                "available_qty": o_avail_qty,
                "unit": o_unit,
                "price_unit_qty": o.get("price_unit_qty", 1),
                "pack_options": o_packs,
                "distance_km": dist_km,
            })

        for p in page_prods:
            pid = p["product_id"]
            best_dist = None
            if lat is not None and lng is not None and p["store_lat"] and p["store_lng"]:
                best_dist = haversine_distance_km(lat, lng, p["store_lat"], p["store_lng"])

            p_unit = p["unit"]
            p_avail_qty = p.get("available_qty")
            p_packs = sellable_pack_options(p_unit, p.get("pack_options"), p_avail_qty)
            p_avail = (
                "out_of_stock"
                if (p_unit in LOOSE_UNITS and not p_packs)
                else p["availability"]
            )
            if in_stock_only and p_avail == "out_of_stock":
                continue

            items_out.append({
                "product_id": pid,
                "product_name": p["product_name"],
                "name": p["product_name"],
                "brand": p["brand"],
                "category_id": p["category_id"],
                "category_name": p["category_name"],
                "image_url": p["image_url"],
                "unit": p_unit,
                "price_unit_qty": p.get("price_unit_qty", 1),
                "pack_options": p_packs,
                "available_qty": p_avail_qty,
                "price_paise": p["price_paise"],
                "mrp_paise": p["mrp_paise"],
                "availability": p_avail,
                "store_id": p["store_id"],
                "store_slug": p["store_slug"],
                "store_name": p["store_name"],
                "distance_km": best_dist,
                "best_store": {
                    "id": p["store_id"],
                    "slug": p["store_slug"],
                    "name": p["store_name"],
                    "distance_km": best_dist,
                },
                "all_offers": offers_by_pid.get(pid, []),
                "stores_count": p["stores_count"],
            })

    out = {
        "items": items_out,
        "total": total_products,
        "page": page,
        "page_size": page_size,
        "pages": math.ceil(total_products / page_size) if total_products else 0,
        "facets": {
            "brands": brand_facets,
            "categories": category_facets,
            "price_range": {
                "min_paise": price_bounds["min_price"] or 0,
                "max_paise": price_bounds["max_price"] or 0,
            },
        },
        "recipe": recipe,
        "is_recipe_search": bool(recipe),
    }
    search_cache.set(cache_key, out)
    return out


def list_marketplace_categories(
    conn,
    lat: Optional[float] = None,
    lng: Optional[float] = None,
    radius_km: float = 25.0,
    store_slug: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    Returns category tree with visible in-stock product counts aggregated from listing_search.
    """
    cache_key = f"categories:{lat}:{lng}:{radius_km}:{store_slug or 'all'}"
    cached = search_cache.get(cache_key)
    if cached is not None:
        return cached

    query = """
        SELECT 
            ls.category_id AS id,
            ls.category_name AS name,
            NULL AS parent_id,
            COUNT(DISTINCT ls.product_id) AS product_count
        FROM listing_search ls
        WHERE ls.visible = true AND ls.store_status = 'live' AND ls.availability != 'out_of_stock'
    """
    params: Dict[str, Any] = {}
    if store_slug:
        query += " AND ls.store_slug = %(store_slug)s "
        params["store_slug"] = store_slug

    query += """
        GROUP BY ls.category_id, ls.category_name
        HAVING COUNT(DISTINCT ls.product_id) > 0
        ORDER BY product_count DESC, ls.category_name ASC;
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
    Fast autocomplete suggestions across products, brands, categories, and stores.
    """
    clean_q = q.strip()
    if not clean_q or len(clean_q) < 2:
        return []

    cache_key = f"suggest:{clean_q.lower()}:{limit}"
    cached = search_cache.get(cache_key)
    if cached is not None:
        return cached

    pattern = f"%{clean_q}%"
    results: List[Dict[str, Any]] = []

    # 0. Recipe Intent Suggestions (e.g. "halwa", "biryani", "poha")
    recipe_match = find_recipe_intent(clean_q)
    if recipe_match:
        results.append({
            "type": "recipe",
            "label": f"🥘 {recipe_match['name']} ({', '.join(recipe_match['ingredients'][:3])}...)",
            "id_or_slug": recipe_match["matched_alias"],
            "recipe": recipe_match,
        })

    # 1. Product suggestions via Typesense Fast Prefix & Multilingual Match
    try:
        ts_params = {
            "q": clean_q,
            "query_by": "product_name,tags_hi,tags_hinglish,tags_ta,tags_te,tags_mr,tags_bn,tags_gu,tags_kn,brand",
            "prefix": "true",
            "num_typos": "2",
            "filter_by": "visible:=true && store_status:=live",
            "per_page": 4,
        }
        ts_res = search_typesense_listings(ts_params)
        seen_pids = set()
        for hit in ts_res.get("hits", []):
            doc = hit["document"]
            pid = doc["product_id"]
            if pid not in seen_pids:
                seen_pids.add(pid)
                results.append({
                    "type": "product",
                    "label": doc["product_name"],
                    "id_or_slug": pid,
                })
    except Exception as e:
        logger.debug("Typesense autocomplete fallback: %s", e)

    with conn.cursor() as cur:
        # Fallback to SQL if Typesense had no product matches
        if not results:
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
            SELECT DISTINCT category_id AS id, category_name AS name
            FROM listing_search
            WHERE visible = true AND store_status = 'live' AND category_name ILIKE %s
            ORDER BY category_name ASC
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

        # 4. Store suggestions (max 3)
        cur.execute(
            """
            SELECT slug, name, rating_avg, rating_count
            FROM store_directory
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
            SELECT
                product_id as id,
                product_name as name,
                brand,
                category_id,
                category_name,
                image_url,
                unit,
                price_paise,
                mrp_paise,
                availability,
                store_id,
                store_slug,
                store_name,
                store_lat,
                store_lng,
                price_unit_qty,
                pack_options,
                available_qty
            FROM listing_search
            WHERE product_id = %s AND visible = true AND store_status = 'live';
            """,
            (product_id,),
        )
        rows = [dict(r) for r in cur.fetchall()]
        if not rows:
            raise NotFoundError(f"Product '{product_id}' not found or not currently listed")

        first = rows[0]
        prod = {
            "id": first["id"],
            "name": first["name"],
            "brand": first["brand"],
            "category_id": first["category_id"],
            "category_name": first["category_name"],
            "unit": first["unit"],
            "price_unit_qty": first.get("price_unit_qty", 1),
            "images": [first["image_url"]] if first.get("image_url") else [],
        }

        offers = []
        for o in rows:
            dist_km = None
            if lat is not None and lng is not None and o.get("store_lat") and o.get("store_lng"):
                dist_km = haversine_distance_km(lat, lng, o["store_lat"], o["store_lng"])

            o_unit = o["unit"]
            o_avail_qty = o.get("available_qty")
            o_packs = sellable_pack_options(o_unit, o.get("pack_options"), o_avail_qty)
            o_avail = (
                "out_of_stock"
                if (o_unit in LOOSE_UNITS and not o_packs)
                else o["availability"]
            )
            offers.append({
                "store_id": o["store_id"],
                "store_slug": o["store_slug"],
                "store_name": o["store_name"],
                "store_lat": o["store_lat"],
                "store_lng": o["store_lng"],
                "price_paise": o["price_paise"],
                "mrp_paise": o["mrp_paise"],
                "availability": o_avail,
                "available_qty": o_avail_qty,
                "unit": o_unit,
                "price_unit_qty": o["price_unit_qty"],
                "pack_options": o_packs,
                "distance_km": dist_km,
            })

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
        cur.execute(
            """
            SELECT category_id
            FROM listing_search
            WHERE product_id = %s
            LIMIT 1;
            """,
            (product_id,),
        )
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
                image_url,
                price_paise,
                mrp_paise,
                availability,
                available_qty,
                unit,
                price_unit_qty,
                pack_options,
                store_id,
                store_slug,
                store_name
            FROM listing_search
            WHERE store_slug = %s AND category_id = %s AND product_id != %s
              AND visible = true AND availability != 'out_of_stock'
            ORDER BY availability ASC, price_paise ASC
            LIMIT %s;
            """,
            (store_slug, category_id, product_id, limit),
        )
        out = []
        for row in cur.fetchall():
            r = dict(row)
            r_packs = sellable_pack_options(r.get("unit"), r.get("pack_options"), r.get("available_qty"))
            if r.get("unit") in LOOSE_UNITS and not r_packs:
                continue
            r["pack_options"] = r_packs
            r["name"] = r["product_name"]
            out.append(r)
        return out
