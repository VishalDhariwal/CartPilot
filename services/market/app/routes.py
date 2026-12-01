from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, Query, Path, Request

from cartpilot_common.db import public_transaction
from cartpilot_common.errors import NotFoundError
from .auth import CustomerContext, require_customer_access
from .search import (
    list_nearby_stores,
    get_store_profile_by_slug,
    search_marketplace,
    list_marketplace_categories,
    suggest_autocomplete,
    get_product_details,
    get_store_substitutes,
)
from .assistant import AssistantChatRequest, process_assistant_chat

router = APIRouter(prefix="/api/market", tags=["Marketplace Public"])


@router.get("/stores")
def get_nearby_stores(
    q: Optional[str] = Query(None, description="Search store name"),
    lat: Optional[float] = Query(None, description="Customer latitude"),
    lng: Optional[float] = Query(None, description="Customer longitude"),
    radius_km: float = Query(25.0, ge=1.0, le=100.0, description="Search radius in kilometers"),
):
    """
    Public listing of live stores sorted by distance.
    Returns open/closed status, rating, and supported fulfillment modes.
    """
    with public_transaction() as conn:
        stores = list_nearby_stores(conn, lat=lat, lng=lng, radius_km=radius_km, q=q)
    return {"stores": stores, "count": len(stores)}


@router.get("/stores/{slug}")
def get_store_profile(
    slug: str = Path(..., description="Store unique URL slug"),
):
    """
    Store public profile, location, operating hours, rating, and active categories with visible item counts.
    """
    with public_transaction() as conn:
        profile = get_store_profile_by_slug(conn, slug)
    return profile


@router.get("/categories")
def get_marketplace_categories(
    lat: Optional[float] = Query(None, description="Customer latitude"),
    lng: Optional[float] = Query(None, description="Customer longitude"),
    radius_km: float = Query(25.0, ge=1.0, le=100.0),
    store: Optional[str] = Query(None, description="Optional store slug"),
):
    """
    Top-level category tree with visible, in-stock item counts.
    Hides empty categories. When store is specified, counts items only in that store.
    """
    with public_transaction() as conn:
        categories = list_marketplace_categories(conn, lat=lat, lng=lng, radius_km=radius_km, store_slug=store)
    return {"categories": categories, "count": len(categories)}


@router.get("/suggest")
def get_search_suggestions(
    q: str = Query(..., min_length=2, description="Search prefix / term"),
    lat: Optional[float] = Query(None),
    lng: Optional[float] = Query(None),
    limit: int = Query(8, ge=1, le=20),
):
    """
    Fast (<150ms) autocomplete suggestions across products, categories, brands, and stores.
    """
    with public_transaction() as conn:
        suggestions = suggest_autocomplete(conn, q=q, lat=lat, lng=lng, limit=limit)
    return {"suggestions": suggestions}


@router.get("/search")
def search_catalog(
    q: Optional[str] = Query(None, description="Search keywords"),
    lat: Optional[float] = Query(None, description="Customer latitude"),
    lng: Optional[float] = Query(None, description="Customer longitude"),
    radius_km: Optional[float] = Query(None, description="Filter radius"),
    store: Optional[str] = Query(None, description="Optional store slug for single-store flat list"),
    category: Optional[str] = Query(None, description="Filter by category ID"),
    in_stock_only: bool = Query(False, description="Filter out of stock products"),
    sort: str = Query("relevance", description="Sort order: relevance, price_asc, price_desc, distance, newest"),
    min_price_paise: Optional[int] = Query(None, ge=0),
    max_price_paise: Optional[int] = Query(None, ge=0),
    brand: Optional[List[str]] = Query(None, description="List of brand names to filter"),
    page: int = Query(1, ge=1),
    page_size: int = Query(24, ge=1, le=60),
):
    """
    Public search endpoint powered by listing_search read model.
    Never leaks on_hand, cost_paise, or available_qty (Invariant I6).
    Supports sorting, price range, brand filters, pagination, and pre-filter facets.
    """
    with public_transaction() as conn:
        results = search_marketplace(
            conn,
            q=q,
            lat=lat,
            lng=lng,
            radius_km=radius_km,
            store_slug=store,
            category_id=category,
            in_stock_only=in_stock_only,
            sort=sort,
            min_price_paise=min_price_paise,
            max_price_paise=max_price_paise,
            brands=brand,
            page=page,
            page_size=page_size,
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
    with public_transaction() as conn:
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
    with public_transaction() as conn:
        subs = get_store_substitutes(conn, product_id, store_slug=store)
    return {"substitutes": subs, "count": len(subs)}


@router.post("/assistant/chat")
def assistant_chat(
    req: AssistantChatRequest,
    request: Request,
    customer: CustomerContext = Depends(require_customer_access),
):
    """
    Store-aware AI shopping assistant endpoint (authenticated shoppers only).
    Strictly verifies all recommended items from listing_search where visible = true.
    Generates single-store baskets and clarifying questions.
    Never holds stock, reserves inventory, or places orders.
    """
    client_ip = request.client.host if request.client else "127.0.0.1"
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        client_ip = forwarded.split(",")[0].strip()

    return process_assistant_chat(req, client_ip=client_ip)
