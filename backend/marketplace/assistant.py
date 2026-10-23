import time
import os
import re
from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field

from fastapi import HTTPException
from backend.core.db import transaction
from backend.marketplace.search import haversine_distance_km, search_marketplace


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


def _is_checkout_intent(text: str) -> bool:
    t = text.lower().strip()
    patterns = [
        r"\b(check\s*out|place\s*order|buy\s*now|complete\s*order|pay\s*now|finish\s*order|order\s*it|order\s*now)\b"
    ]
    for p in patterns:
        if re.search(p, t):
            return True
    return False


def _get_candidate_listings(
    conn,
    keywords: List[str],
    store_slug: Optional[str] = None,
    lat: Optional[float] = None,
    lng: Optional[float] = None,
    limit: int = 30,
) -> List[Dict[str, Any]]:
    """Fetch visible items in live stores matching the keywords."""
    clauses = ["visible = true", "store_status = 'live'", "availability != 'out_of_stock'"]
    params: List[Any] = []

    if store_slug:
        clauses.append("store_slug = %s")
        params.append(store_slug.strip())

    if keywords:
        kw_conditions = []
        for kw in keywords[:5]:
            term = f"%{kw}%"
            kw_conditions.append("(product_name ILIKE %s OR brand ILIKE %s OR category_name ILIKE %s)")
            params.extend([term, term, term])
        if kw_conditions:
            clauses.append("(" + " OR ".join(kw_conditions) + ")")

    where_sql = " AND ".join(clauses)
    query = f"""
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
        WHERE {where_sql}
        ORDER BY price_paise ASC
        LIMIT %s;
    """
    params.append(limit)

    with conn.cursor() as cur:
        cur.execute(query, tuple(params))
        rows = [dict(r) for r in cur.fetchall()]

    for r in rows:
        if lat is not None and lng is not None and r.get("store_lat") and r.get("store_lng"):
            r["distance_km"] = haversine_distance_km(lat, lng, r["store_lat"], r["store_lng"])
        else:
            r["distance_km"] = None

    return rows


def _build_listing_card(r: Dict[str, Any], dist: Optional[float] = None) -> Dict[str, Any]:
    distance = dist if dist is not None else r.get("distance_km")
    return {
        "product_id": r["product_id"],
        "name": r["product_name"],
        "product_name": r["product_name"],
        "brand": r.get("brand") or "",
        "category_id": r.get("category_id") or "",
        "category_name": r.get("category_name") or "",
        "image_url": r.get("image_url") or "",
        "price_paise": r["price_paise"],
        "mrp_paise": r.get("mrp_paise"),
        "availability": r.get("availability") or "in_stock",
        "store_id": r.get("store_id") or "",
        "store_slug": r.get("store_slug") or "",
        "store_name": r.get("store_name") or "",
        "distance_km": distance,
        "offers": [{
            "store_id": r.get("store_id") or "",
            "store_slug": r.get("store_slug") or "",
            "store_name": r.get("store_name") or "",
            "price_paise": r["price_paise"],
            "mrp_paise": r.get("mrp_paise"),
            "availability": r.get("availability") or "in_stock",
            "distance_km": distance,
        }],
    }


def process_assistant_chat(
    req: AssistantChatRequest,
    client_ip: str = "127.0.0.1",
) -> Dict[str, Any]:
    """
    Handles AI assistant shopping requests.
    Strictly follows:
    - Never checks out or writes orders/reservations.
    - Prices and listings are 100% database-verified.
    - Basket must be single-store.
    - Falls back to regular search if LLM fails or is unavailable.
    """
    check_rate_limit(client_ip)

    message = req.message.strip()
    if not message:
        return {
            "reply": "How can I help you shop today? You can ask for a recipe basket, budget groceries, or search for products.",
            "blocks": [],
        }

    # 1. Check for checkout / order intent (C16)
    if _is_checkout_intent(message):
        cart_has_items = bool(req.cart and req.cart.items)
        if not cart_has_items:
            return {
                "reply": "Your cart is empty.",
                "blocks": [],
            }
        # Authoritative re-pricing from database (C16)
        cart_pids = [it.product_id for it in req.cart.items]
        prices: Dict[str, int] = {}
        with transaction(bypass_rls=True) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT sp.product_id, sp.price_paise, sp.online_price_paise, sp.price_unit_qty,
                           sp.pack_options, p.unit
                    FROM store_products sp
                    JOIN stores s ON s.id = sp.store_id
                    JOIN products p ON p.id = sp.product_id
                    WHERE sp.product_id = ANY(%s) AND (%s::text IS NULL OR s.slug = %s);
                    """,
                    (cart_pids, req.cart.store_slug, req.cart.store_slug),
                )
                prices = {r["product_id"]: dict(r) for r in cur.fetchall()}

        from backend.core.pricing import line_total as _line_total
        from backend.inventory.availability import normalize_pack_options

        cart_total = 0
        total_items_qty = 0
        for it in req.cart.items:
            pr = prices.get(it.product_id)
            if not pr:
                continue
            price = int(pr["online_price_paise"] or pr["price_paise"])
            unit_qty = int(pr["price_unit_qty"] or 1)
            if pr["unit"] in ("g", "ml"):
                packs = normalize_pack_options(pr["pack_options"])
                pack = it.pack_qty or (packs[0] if packs else 0)
                cart_total += it.qty * _line_total(pack, price, unit_qty)
            else:
                cart_total += _line_total(it.qty, price, unit_qty)
            total_items_qty += it.qty

        return {
            "reply": f"Your cart has {total_items_qty} item{'s' if total_items_qty != 1 else ''} (₹{cart_total/100:.2f}). Review and check out from the cart.",
            "blocks": [
                {
                    "type": "choices",
                    "question": "Ready to place your order?",
                    "options": ["Review Cart & Checkout", "Keep Shopping"]
                }
            ],
        }

    # 2. Extract keywords from message
    tokens = [w.strip(".,!?'\"").lower() for w in message.split() if len(w.strip(".,!?'\"")) >= 2]
    stop_words = {"what", "give", "find", "show", "items", "some", "want", "need", "like", "under", "with", "from", "near"}
    keywords = [w for w in tokens if w not in stop_words]

    with transaction(bypass_rls=True) as conn:
        candidates = _get_candidate_listings(
            conn,
            keywords=keywords,
            store_slug=req.store_slug,
            lat=req.lat,
            lng=req.lng,
            limit=35,
        )

        # If candidates are empty and keywords had stop words stripped, try broader search
        if not candidates and tokens:
            candidates = _get_candidate_listings(
                conn,
                keywords=tokens[:3],
                store_slug=req.store_slug,
                lat=req.lat,
                lng=req.lng,
                limit=25,
            )

        # Fallback if no candidate inventory found at all
        if not candidates:
            # Try plain marketplace search
            plain_res = search_marketplace(
                conn,
                q=message,
                lat=req.lat,
                lng=req.lng,
                store_slug=req.store_slug,
                page_size=6,
            )
            items = plain_res.get("items", [])
            if items:
                return {
                    "reply": f"Here's what I found for '{message}'.",
                    "blocks": [
                        {"type": "products", "title": "Matching Products", "items": items}
                    ]
                }
            return {
                "reply": f"I couldn't find any in-stock items matching '{message}'. Try browsing our categories or asking for popular groceries.",
                "blocks": [
                    {
                        "type": "choices",
                        "question": "Try searching for:",
                        "options": ["Dairy & Eggs", "Fresh Fruits", "Snacks & Munchies", "Daily Staples"]
                    }
                ],
            }

        # 3. Call LLM for smart basket building / recommendation
        catalog_summary = []
        candidate_by_id = {}
        for c in candidates:
            cid = c["product_id"]
            candidate_by_id[cid] = c
            catalog_summary.append(
                f"- ID: {cid} | Name: {c['product_name']} | Brand: {c['brand']} | Price: ₹{c['price_paise']/100:.0f} "
                f"({c['price_paise']} paise) | Store: {c['store_slug']} ({c['store_name']}) | Avail: {c['availability']}"
            )

        catalog_text = "\n".join(catalog_summary[:30])
        history_text = "\n".join([f"{h.role}: {h.content}" for h in req.history[-6:]])

        prompt = f"""You are the CartPilot shopping assistant.
A customer is asking for recommendations or a shopping basket.

Available inventory candidates (STRICT REQUIREMENT: you MUST ONLY use product IDs from this list!):
{catalog_text}

Conversation history:
{history_text}

Customer's current message: "{message}"
Target store slug (if any): {req.store_slug or 'Any nearby store'}

Instructions:
1. Provide a friendly, concise, natural reply (1-2 sentences). Do NOT invent prices; refer to them accurately.
2. If the user asked for a set of items, meal, or basket (e.g. "breakfast for 4", "party snacks under 500"):
   - Pick relevant product IDs from the candidates above.
   - All basket items MUST come from the SAME store (`basket_store_slug`). Pick the store that has the best matching candidates.
   - Specify recommended quantities in `basket_items`.
3. If the user is just browsing or asking for recommendations:
   - Provide up to 6 `recommended_product_ids` from the list.
4. If relevant, include a clarifying question and 2-3 quick tap options (e.g. Veg only? / Under 500?).
"""
        system_prompt = (
            "You are an e-commerce grocery shopping assistant for CartPilot. "
            "Never invent product IDs or prices. Only use IDs listed in available candidates. "
            "All items in a basket must belong to a single store."
        )

        llm_output: Optional[LLMAssistantOutput] = None
        try:
            from backend.engine.llm import call_llm_structured
            llm_output = call_llm_structured(
                prompt=prompt,
                schema=LLMAssistantOutput,
                system_prompt=system_prompt,
                max_retries=1,
            )
        except Exception as e:
            # Fallback when LLM is unavailable or fails
            llm_output = None

        # 4. Process and DB-verify the response
        if not llm_output:
            # Plain fallback response using database candidates
            sample_items = [_build_listing_card(c) for c in candidates[:6]]
            return {
                "reply": f"Here is what I found for '{message}'.",
                "blocks": [
                    {"type": "products", "title": "Matching items", "items": sample_items}
                ],
            }

        # Strict DB Verification:
        # Re-fetch candidate IDs from database where visible = true and store_status = 'live'
        all_requested_ids = list(set(llm_output.recommended_product_ids + [b.product_id for b in llm_output.basket_items]))
        verified_db_rows: Dict[str, Dict[str, Any]] = {}

        if all_requested_ids:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT 
                        product_id, product_name, brand, category_id, category_name,
                        image_url, price_paise, mrp_paise, availability,
                        store_id, store_slug, store_name, store_lat, store_lng
                    FROM listing_search
                    WHERE product_id = ANY(%s) AND visible = true AND store_status = 'live';
                    """,
                    (all_requested_ids,),
                )
                for r in cur.fetchall():
                    row = dict(r)
                    if req.lat is not None and req.lng is not None and row.get("store_lat") and row.get("store_lng"):
                        row["distance_km"] = haversine_distance_km(req.lat, req.lng, row["store_lat"], row["store_lng"])
                    else:
                        row["distance_km"] = None
                    # Group by product_id or (product_id, store_slug)
                    key = f"{row['product_id']}:{row['store_slug']}"
                    verified_db_rows[key] = row
                    if row["product_id"] not in verified_db_rows:
                        verified_db_rows[row["product_id"]] = row

        blocks: List[Dict[str, Any]] = []

        # Product carousel block
        verified_product_cards = []
        for pid in llm_output.recommended_product_ids:
            if pid in verified_db_rows:
                verified_product_cards.append(_build_listing_card(verified_db_rows[pid]))

        if verified_product_cards:
            blocks.append({
                "type": "products",
                "title": "Recommended Items",
                "items": verified_product_cards[:10],
            })

        # Proposed basket block (Strictly Single Store)
        if llm_output.basket_items:
            # Determine target store: LLM specified, or request specified, or best available store
            target_store_slug = req.store_slug or llm_output.basket_store_slug
            
            # If no target store, find store with most candidate matches
            if not target_store_slug:
                store_counts: Dict[str, int] = {}
                for bi in llm_output.basket_items:
                    for k, row in verified_db_rows.items():
                        if row["product_id"] == bi.product_id:
                            s = row["store_slug"]
                            store_counts[s] = store_counts.get(s, 0) + 1
                if store_counts:
                    target_store_slug = max(store_counts.keys(), key=lambda s: store_counts[s])

            basket_lines = []
            subtotal_paise = 0
            store_name = ""

            for bi in llm_output.basket_items:
                # Find matching row for target_store_slug
                row = verified_db_rows.get(f"{bi.product_id}:{target_store_slug}")
                if not row and bi.product_id in verified_db_rows:
                    fallback_row = verified_db_rows[bi.product_id]
                    if fallback_row["store_slug"] == target_store_slug:
                        row = fallback_row

                if row and row.get("availability") != "out_of_stock":
                    qty = max(1, min(bi.qty, 20))
                    price = row["price_paise"]
                    subtotal_paise += price * qty
                    store_name = row["store_name"]
                    card = _build_listing_card(row)
                    basket_lines.append({
                        "product": card,
                        "qty": qty,
                    })

            # Budget fitting and verified total alignment (C16)
            budget_paise = llm_output.budget_paise
            if budget_paise is None:
                b_match = re.search(r"\b(?:under|budget|below|within)\s+(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)\b", message, re.I)
                if b_match:
                    try:
                        budget_paise = int(float(b_match.group(1)) * 100)
                    except Exception:
                        pass

            budget_exceeded = False
            if budget_paise and subtotal_paise > budget_paise:
                fitted_lines = []
                fitted_subtotal = 0
                for line in basket_lines:
                    line_cost = line["product"]["price_paise"] * line["qty"]
                    if fitted_subtotal + line_cost <= budget_paise:
                        fitted_lines.append(line)
                        fitted_subtotal += line_cost
                if fitted_lines:
                    basket_lines = fitted_lines
                    subtotal_paise = fitted_subtotal
                else:
                    basket_lines = []
                    subtotal_paise = 0
                    budget_exceeded = True

            if basket_lines and target_store_slug:
                blocks.append({
                    "type": "basket",
                    "store_slug": target_store_slug,
                    "store_name": store_name,
                    "lines": basket_lines,
                    "subtotal_paise": subtotal_paise,
                })

        # Clarifying choices block
        if llm_output.clarifying_question and llm_output.clarifying_options:
            blocks.append({
                "type": "choices",
                "question": llm_output.clarifying_question,
                "options": llm_output.clarifying_options[:4],
            })

        # Format verified reply without LLM hallucinated totals (C16)
        raw_reply = llm_output.reply.strip() if llm_output.reply else "Here are my recommendations based on available stock."
        # Strip hallucinated rupee / price amounts from LLM text
        clean_reply = re.sub(r'₹\s*\d+(?:[\.,]\d+)?', '', raw_reply).strip()
        clean_reply = re.sub(r'(?:rs\.?|inr)\s*\d+(?:[\.,]\d+)?', '', clean_reply, flags=re.I).strip()
        clean_reply = re.sub(r'\s{2,}', ' ', clean_reply)

        if any(b.get("type") == "basket" for b in blocks):
            basket_blk = next(b for b in blocks if b.get("type") == "basket")
            total_str = f"₹{basket_blk['subtotal_paise']/100:.2f}"
            n_items = len(basket_blk["lines"])
            item_str = f"{n_items} item" if n_items == 1 else f"{n_items} items"
            s_name = basket_blk.get("store_name") or target_store_slug or "store"
            reply = f"{clean_reply} Total {total_str} at {s_name} ({item_str})."
        elif budget_exceeded and budget_paise:
            reply = f"{clean_reply} (Could not fit items within your budget of ₹{budget_paise/100:.2f})."
        else:
            reply = clean_reply if clean_reply else "Here are my recommendations based on available stock."

        return {
            "reply": reply,
            "blocks": blocks,
        }
