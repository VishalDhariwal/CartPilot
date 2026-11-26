import time
import os
import re
from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field

from fastapi import HTTPException
from cartpilot_common.availability import LOOSE_UNITS
from cartpilot_common.db import public_transaction
from .search import haversine_distance_km, search_marketplace, sellable_pack_options
from .config import get_settings


# --- In-Memory Rate Limiter (20 requests per minute per IP) ---
_ip_request_timestamps: Dict[str, List[float]] = {}

def check_rate_limit(ip: str, limit: int = 20, window_seconds: float = 60.0):
    now = time.time()
    timestamps = _ip_request_timestamps.get(ip, [])
    # Filter timestamps within window
    timestamps = [t for t in timestamps if now - t < window_seconds]
    if len(timestamps) >= limit:
        _ip_request_timestamps[ip] = timestamps
        raise HTTPException(
            status_code=429,
            detail="Too many assistant requests. Please wait a moment before trying again."
        )
    timestamps.append(now)
    _ip_request_timestamps[ip] = timestamps


# --- Schemas ---

class ChatHistoryTurn(BaseModel):
    role: str
    content: str

class CartItemContext(BaseModel):
    product_id: str
    qty: int
    pack_qty: Optional[int] = None  # loose goods: grams/ml per pack

class CartContext(BaseModel):
    store_slug: Optional[str] = None
    items: List[CartItemContext] = []

class AssistantChatRequest(BaseModel):
    message: str
    history: List[ChatHistoryTurn] = []
    store_slug: Optional[str] = None
    lat: Optional[float] = None
    lng: Optional[float] = None
    cart: Optional[CartContext] = None

class LLMBasketLine(BaseModel):
    product_id: str
    qty: int = 1

class LLMAssistantOutput(BaseModel):
    reply: str
    recommended_product_ids: List[str] = Field(default_factory=list)
    basket_store_slug: Optional[str] = None
    basket_items: List[LLMBasketLine] = Field(default_factory=list)
    budget_paise: Optional[int] = None
    clarifying_question: Optional[str] = None
    clarifying_options: List[str] = Field(default_factory=list)


# --- Helper to format listing_search row into product card ---

def _build_listing_card(row: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    unit = row.get("unit") or "piece"
    avail_qty = row.get("available_qty")
    packs = sellable_pack_options(unit, row.get("pack_options"), avail_qty)
    if row.get("availability") == "out_of_stock" or (unit in LOOSE_UNITS and not packs):
        return None
    return {
        "product_id": row["product_id"],
        "product_name": row["product_name"],
        "name": row["product_name"],
        "brand": row["brand"],
        "price_paise": row["price_paise"],
        "mrp_paise": row["mrp_paise"],
        "availability": row["availability"],
        "available_qty": avail_qty,
        "unit": unit,
        "price_unit_qty": row.get("price_unit_qty") or 1,
        "pack_options": packs,
        "image_url": row["image_url"],
        "store_id": row.get("store_id"),
        "store_slug": row["store_slug"],
        "store_name": row["store_name"],
        "store": {
            "slug": row["store_slug"],
            "name": row["store_name"],
        }
    }


# --- Grounded Retrieval ---

def retrieve_candidate_items(
    message: str,
    store_slug: Optional[str] = None,
    lat: Optional[float] = None,
    lng: Optional[float] = None,
    limit: int = 25
) -> List[Dict[str, Any]]:
    """
    Retrieves grounded candidate items from listing_search read model where visible = true.
    """
    clean_msg = message.strip()
    # Strip common conversational phrases to get search terms
    search_query = re.sub(
        r'\b(i want|i need|can you give me|suggest|show me|find|buy|looking for|under|budget|rupees|rs|inr|please|help me with)\b',
        '', clean_msg, flags=re.I
    ).strip()
    if not search_query:
        search_query = clean_msg

    with public_transaction() as conn:
        res = search_marketplace(
            conn,
            q=search_query,
            lat=lat,
            lng=lng,
            store_slug=store_slug,
            in_stock_only=True,
            page=1,
            page_size=limit,
        )
        return res.get("items", [])


# --- Main Assistant Processor ---

def process_assistant_chat(req: AssistantChatRequest, client_ip: str) -> Dict[str, Any]:
    """
    Processes chat requests with strict grounding against listing_search read model.
    """
    check_rate_limit(client_ip)
    message = req.message.strip()
    if not message:
        return {
            "reply": "How can I help you with your shopping today?",
            "blocks": [],
        }

    # 1. Retrieve candidates
    candidates = retrieve_candidate_items(
        message=message,
        store_slug=req.store_slug,
        lat=req.lat,
        lng=req.lng,
        limit=20
    )

    # 2. Check for matching products in db
    with public_transaction() as conn:
        with conn.cursor() as cur:
            if candidates:
                pids = [c["product_id"] for c in candidates]
                cur.execute(
                    """
                    SELECT
                        ls.product_id, ls.product_name, ls.brand, ls.price_paise,
                        ls.mrp_paise, ls.availability, ls.available_qty, ls.unit,
                        ls.price_unit_qty, ls.pack_options, ls.image_url,
                        ls.store_id, ls.store_slug, ls.store_name
                    FROM listing_search ls
                    WHERE ls.product_id = ANY(%s)
                      AND ls.visible = true
                      AND ls.store_status = 'live'
                      AND ls.availability != 'out_of_stock';
                    """,
                    (pids,)
                )
                raw_rows = cur.fetchall()
            else:
                raw_rows = []

    verified_db_rows: Dict[str, Dict[str, Any]] = {}
    for r in raw_rows:
        d = dict(r)
        verified_db_rows[d["product_id"]] = d
        verified_db_rows[f"{d['product_id']}:{d['store_slug']}"] = d

    # 3. Build response blocks
    blocks: List[Dict[str, Any]] = []

    cards = []
    for c in candidates[:8]:
        pid = c["product_id"]
        if pid in verified_db_rows:
            built = _build_listing_card(verified_db_rows[pid])
            if built:
                cards.append(built)

    if cards:
        blocks.append({
            "type": "products",
            "title": "Recommended Items",
            "items": cards,
        })

    # If user asked for basket or combo
    is_basket_request = bool(re.search(r'\b(basket|combo|buy all|under|pack|kit)\b', message, re.I))
    target_store = req.store_slug
    if not target_store and cards:
        target_store = cards[0]["store"]["slug"]

    if is_basket_request and target_store and cards:
        basket_lines = []
        subtotal_paise = 0
        store_name = cards[0]["store"]["name"]
        for card in cards[:4]:
            if card["store"]["slug"] == target_store and card["availability"] != "out_of_stock":
                unit = card.get("unit") or "piece"
                packs = card.get("pack_options") or []
                if unit in LOOSE_UNITS and packs:
                    unit_qty = card.get("price_unit_qty") or 1000
                    line_price = round((packs[0] * card["price_paise"]) / max(1, unit_qty))
                else:
                    line_price = card["price_paise"]
                basket_lines.append({
                    "product": card,
                    "qty": 1,
                })
                subtotal_paise += line_price

        if basket_lines:
            blocks.append({
                "type": "basket",
                "store_slug": target_store,
                "store_name": store_name,
                "lines": basket_lines,
                "subtotal_paise": subtotal_paise,
            })

    # Summary reply
    if cards:
        item_count = len(cards)
        reply = f"Found {item_count} item{'s' if item_count != 1 else ''} matching your search."
    else:
        reply = "I couldn't find any in-stock items matching that. Try searching for milk, bread, snacks, or daily essentials."

    return {
        "reply": reply,
        "blocks": blocks,
    }
