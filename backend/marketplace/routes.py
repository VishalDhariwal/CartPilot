from typing import Any, Dict, Optional
from fastapi import APIRouter, Query, Path

from backend.core.db import transaction
from backend.marketplace.search import (
    list_nearby_stores,
    get_store_profile_by_slug,
    search_marketplace,
    get_product_details,
    get_store_substitutes,
)

router = APIRouter(prefix="/api/market", tags=["Marketplace Public"])


@router.get("/stores")
def get_nearby_stores(
    lat: Optional[float] = Query(None, description="Customer latitude"),
    lng: Optional[float] = Query(None, description="Customer longitude"),
    radius_km: float = Query(25.0, ge=1.0, le=100.0, description="Search radius in kilometers"),
):
    """
    Public listing of live stores sorted by distance.
    Returns open/closed status and supported fulfillment modes.
    """
    with transaction(bypass_rls=True) as conn:
        stores = list_nearby_stores(conn, lat=lat, lng=lng, radius_km=radius_km)
    return {"stores": stores, "count": len(stores)}


@router.get("/stores/{slug}")
def get_store_profile(
    slug: str = Path(..., description="Store unique URL slug"),
):
    """
    Store public profile, location, operating hours, and active categories with visible item counts.
    """
    with transaction(bypass_rls=True) as conn:
        profile = get_store_profile_by_slug(conn, slug)
    return profile


@router.get("/search")
def search_catalog(
    q: Optional[str] = Query(None, description="Search keywords"),
    lat: Optional[float] = Query(None, description="Customer latitude"),
    lng: Optional[float] = Query(None, description="Customer longitude"),
    radius_km: Optional[float] = Query(None, description="Filter radius"),
    store: Optional[str] = Query(None, description="Optional store slug for single-store flat list"),
    category: Optional[str] = Query(None, description="Filter by category ID"),
    in_stock_only: bool = Query(False, description="Filter out of stock products"),
    page: int = Query(1, ge=1),
):
    """
    Public search endpoint powered by listing_search read model.
    Never leaks on_hand, cost_paise, or available_qty (Invariant I6).
    """
    with transaction(bypass_rls=True) as conn:
        results = search_marketplace(
            conn,
            q=q,
            lat=lat,
            lng=lng,
            radius_km=radius_km,
            store_slug=store,
            category_id=category,
            in_stock_only=in_stock_only,
            page=page,
        )
    return results


@router.get("/products/{product_id}")
def get_product(
    product_id: str = Path(...),
    lat: Optional[float] = Query(None),
    lng: Optional[float] = Query(None),
):
    """
    Product details and all store offers sorted by availability and distance.
    """
    with transaction(bypass_rls=True) as conn:
        res = get_product_details(conn, product_id, lat=lat, lng=lng)
    return res


@router.get("/products/{product_id}/substitutes")
def get_substitutes(
    product_id: str = Path(...),
    store: str = Query(..., description="Store slug for in-store substitutes"),
):
    """
    Suggested in-stock substitute products in the same store and category.
    """
    with transaction(bypass_rls=True) as conn:
        subs = get_store_substitutes(conn, product_id, store_slug=store)
    return {"substitutes": subs, "count": len(subs)}
