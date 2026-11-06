"""
Copilot Action Intents: Owner-approved write actions with RBAC.
Enables store Owners (and only Owners) to change product stock prices
with explicit confirmation and approval workflow.
"""

import re
import uuid
from typing import Any, Dict, List, Optional, Tuple
import psycopg2.extras
from psycopg2.extras import Json

from cartpilot_common.db import system_transaction
from cartpilot_common.errors import ForbiddenError, NotFoundError


# Global memory for pending actions awaiting approval per conversation
_pending_actions: Dict[str, Dict[str, Any]] = {}
# Global memory for active product discussed per conversation
_active_product_context: Dict[str, Dict[str, Any]] = {}

PRONOUNS = {
    "it", "this", "the item", "this item", "this product", "the product",
    "same", "same product", "is", "isko", "iska", "uski", "use", "item", "product"
}

SYNONYM_MAP = {
    # Hindi/Hinglish transliterations & common spellings
    "aata": "atta",
    "aatta": "atta",
    "tel": "oil",
    "doodh": "milk",
    "dudh": "milk",
    "chawal": "rice",
    "daal": "dal",
    "cheeni": "sugar",
    "chini": "sugar",
    "namak": "salt",
    "makhan": "butter",
    "sabun": "soap",
    # Common brand misspellings
    "ashirbad": "aashirvaad",
    "ashirwad": "aashirvaad",
    "aashirwad": "aashirvaad",
    "ashirbaad": "aashirvaad",
}

GENERIC_CATEGORIES = {
    "atta", "oil", "milk", "rice", "dal", "sugar", "salt", "ghee",
    "butter", "paneer", "bread", "tea", "coffee", "biscuit", "soap",
    "shampoo", "toothpaste", "detergent", "masala", "chips", "noodles",
    "tel", "doodh", "chawal", "daal", "chini"
}

RE_CONTEXT_PRICE = [
    # chnage/change it to 30, make it 30, set it to 30
    re.compile(
        r"^(?:please\s+)?(?:i\s+want\s+to\s+)?(?:change|chnage|update|set|make|revise|reduce|increase|lower|raise)\s+(?:(?:the\s+)?(?:selling\s+)?(?:price|rate)\s*(?:of\s+)?|\s*)?(?:it|this|this\s+item|this\s+product|the\s+item|the\s+product|same|same\s+product|is|isko|iska|uski|use)\s*(?:to|as|at|=|is)?\s*(?:rs\.?|inr|₹)?\s*(?P<price>\d+(?:\.\d+)?)\s*(?:rs|rupees|paise)?$",
        re.IGNORECASE,
    ),
    # change to 30, chnage to 30, set to 30, make to 30
    re.compile(
        r"^(?:please\s+)?(?:change|chnage|update|set|make)\s+(?:price|rate)?\s*(?:to|as|at|=|is)\s+(?:rs\.?|inr|₹)?\s*(?P<price>\d+(?:\.\d+)?)\s*(?:rs|rupees)?$",
        re.IGNORECASE,
    ),
    # isko 30 kardo, 30 kardo, 30 kar do
    re.compile(
        r"^(?:isko|use|iska|is)?\s*(?:rs\.?|inr|₹)?\s*(?P<price>\d+(?:\.\d+)?)\s*(?:rs|rupees)?\s*(?:kardo|kar\s*do|rakh\s*do|rakho|me\s*becho|becho)\b",
        re.IGNORECASE,
    ),
    # Just a number or currency amount like "30", "₹30", "30 rs", "rs 30"
    re.compile(
        r"^(?:rs\.?|inr|₹)?\s*(?P<price>\d+(?:\.\d+)?)\s*(?:rs|rupees)?$",
        re.IGNORECASE,
    ),
]

RE_PRICE_CHANGE = [
    # English: change/update/set price of X to Y
    re.compile(
        r"^(?:please\s+)?(?:i\s+want\s+to\s+)?(?:change|chnage|update|set|make|revise|reduce|increase|lower|raise)\s+(?:(?:the\s+)?(?:selling\s+)?(?:price|rate)\s*(?:of|for)?\s+)?(?P<product>.+?)\s+(?:to|as|at|=|is)\s+(?:rs\.?|inr|₹)?\s*(?P<price>\d+(?:\.\d+)?)\s*(?:rs|rupees|paise)?$",
        re.IGNORECASE,
    ),
    # English reverse: set X price to Y
    re.compile(
        r"^(?:please\s+)?(?:set|change|chnage|update|make)\s+(?P<product>.+?)\s+(?:selling\s+)?(?:price|rate)\s+(?:to|as|at|=|is)\s+(?:rs\.?|inr|₹)?\s*(?P<price>\d+(?:\.\d+)?)\s*(?:rs|rupees|paise)?$",
        re.IGNORECASE,
    ),
    # Hinglish: X ka price Y kardo / kar do / rakh do
    re.compile(
        r"^(?P<product>.+?)\s+(?:ka|ki)?\s*(?:selling\s+)?(?:price|rate|bhav|daam)\s+(?:rs\.?|inr|₹)?\s*(?P<price>\d+(?:\.\d+)?)\s*(?:rs|rupees)?\s*(?:kar\s*do|kardo|rakh\s*do|rakho|karna\s*hai|karo|bana\s*do)\b",
        re.IGNORECASE,
    ),
    # Hinglish: X ko Y me becho / bechna hai
    re.compile(
        r"^(?P<product>.+?)\s+ko\s+(?:rs\.?|inr|₹)?\s*(?P<price>\d+(?:\.\d+)?)\s*(?:rs|rupees)?\s*(?:me|mein)\s*(?:becho|bechna\s*hai|kardo|kar\s*do)\b",
        re.IGNORECASE,
    ),
    # Generic fallback: price of X to Y
    re.compile(
        r"^(?:price|rate)\s+(?:of|for)?\s+(?P<product>.+?)\s+(?:to|=|is)\s+(?:rs\.?|inr|₹)?\s*(?P<price>\d+(?:\.\d+)?)\b",
        re.IGNORECASE,
    ),
]

RE_PRICE_NO_PRICE = [
    # English without price: i want to change price of X / change price of X
    re.compile(
        r"^(?:please\s+)?(?:i\s+want\s+to\s+)?(?:change|chnage|update|set|revise|modify)\s+(?:the\s+)?(?:selling\s+)?(?:price|rate)?\s*(?:of|for)\s+(?P<product>.+?)(?:\s+please)?$",
        re.IGNORECASE,
    ),
    # Hinglish without price: X ka price change karna hai / X ka rate badalna hai
    re.compile(
        r"^(?P<product>.+?)\s+(?:ka|ki)?\s*(?:selling\s+)?(?:price|rate|bhav|daam)\s*(?:change\s*karna\s*hai|badalna\s*hai|update\s*karna\s*hai|badlo|karna\s*hai)\b",
        re.IGNORECASE,
    ),
    re.compile(
        r"^(?:change|chnage|update|set)\s+(?P<product>.+?)\s+(?:selling\s+)?(?:price|rate)$",
        re.IGNORECASE,
    ),
]

RE_APPROVAL = re.compile(
    r"^(?:yes|approve|confirm|proceed|ok|okay|ha|haan|kardo|ha\s*kardo|kar\s*do|update\s*it|do\s*it|theek\s*hai|approve\s*price\s*change|approve\s*purchase\s*order|approve\s*po)\b",
    re.IGNORECASE,
)

RE_DECLINE = re.compile(
    r"^(?:no|cancel|decline|reject|na|mat\s*karo|nahi|don't\s*do\s*it|leave\s*it)\b",
    re.IGNORECASE,
)

RE_PURCHASE_ORDER = [
    re.compile(
        r"^(?:please\s+)?(?:i\s+want\s+to\s+)?(?:create|make|generate|draft|place|raise|banao|bana\s*do)\s+(?:a\s+)?(?:new\s+)?(?:purchase\s+order|po)\b(?P<rest>.*)$",
        re.IGNORECASE,
    ),
    re.compile(
        r"^(?:purchase\s+order|po)\b(?P<rest>.*)\s+(?:bana\s*do|banao|create\s*kardo|generate\s*kardo|raise\s*kardo|kardo)\b",
        re.IGNORECASE,
    ),
    re.compile(
        r"^(?:please\s+)?(?:order|reorder)\s+(?P<product>.+?)\s+(?:from|se)\s+(?P<supplier>.+)$",
        re.IGNORECASE,
    ),
]



def normalize_search_token(word: str) -> str:
    w = word.strip().lower()
    return SYNONYM_MAP.get(w, w)


def find_matching_products(store_id: str, tenant_id: str, query: str):
    """
    Finds products matching the query in the store catalog.
    Returns: (candidates: List[Dict], is_ambiguous: bool)
    If the query is generic (e.g., 'atta', 'oil', 'milk') or matches multiple
    products with comparable relevance, is_ambiguous is True.
    """
    raw_words = re.findall(r"\w+", query.lower())
    stopwords = {"the", "of", "for", "please", "ka", "ki", "ke", "ko", "rate", "price", "selling", "item", "product"}
    clean_words = [w for w in raw_words if w not in stopwords]
    if not clean_words:
        clean_words = raw_words

    norm_words = [normalize_search_token(w) for w in clean_words]
    clean_query = " ".join(norm_words)

    with system_transaction(tenant_id=tenant_id, store_id=store_id) as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT sp.product_id, p.name, p.brand, p.unit, sp.price_paise, sp.mrp_paise, sp.cost_paise, sp.price_unit_qty
                FROM catalog.store_products sp
                JOIN catalog.products p ON p.id = sp.product_id
                WHERE sp.store_id = %s;
                """,
                (store_id,),
            )
            all_products = cur.fetchall()

    scored = []
    for p in all_products:
        name_lower = p["name"].lower()
        brand_lower = (p["brand"] or "").lower()
        full_text = f"{name_lower} {brand_lower}"
        p_tokens = set(re.findall(r"\w+", full_text))

        matches = 0
        for nw in norm_words:
            if nw in p_tokens or any(nw in pt for pt in p_tokens):
                matches += 1

        if matches == 0:
            continue

        score = matches * 20
        # If all query tokens matched
        if matches == len(norm_words):
            score += 100

        # Exact brand match
        if any(nw == brand_lower for nw in norm_words):
            score += 40

        # Substring in product name
        if clean_query in name_lower:
            score += 50

        # Non-loose packaged item preference
        if p["brand"]:
            score += 5

        scored.append((score, dict(p)))

    if not scored:
        return [], False

    scored.sort(key=lambda x: (x[0], -len(x[1]["name"])), reverse=True)

    top_score = scored[0][0]
    # Filter candidates with good score
    candidates = [s[1] for s in scored if s[0] >= top_score * 0.7 or s[0] >= 100]

    is_generic = any(w in GENERIC_CATEGORIES for w in norm_words) and len(norm_words) <= 2
    top_tied = len([s for s in scored if s[0] == top_score])

    is_ambiguous = len(candidates) > 1 and (is_generic or top_tied > 1 or len(norm_words) == 1)

    return candidates, is_ambiguous


def find_matching_product(store_id: str, tenant_id: str, query: str) -> Optional[Dict[str, Any]]:
    candidates, _ = find_matching_products(store_id, tenant_id, query)
    return candidates[0] if candidates else None


def execute_price_update(
    store_id: str,
    tenant_id: str,
    product_id: str,
    new_price_paise: int,
    actor_user_id: str,
    actor_name: str,
    role: str = "owner",
) -> Dict[str, Any]:
    """
    Executes a price update for a product in store_products.
    Strictly restricted to store owners via RBAC.
    """
    if role != "owner":
        raise ForbiddenError(
            f"Permission Denied (RBAC): Only the store Owner can update product prices. Current role: '{role}'."
        )

    with system_transaction(tenant_id=tenant_id, store_id=store_id) as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            # 1. Fetch current product and store_product row
            cur.execute(
                """
                SELECT sp.product_id, p.name, p.unit, sp.price_paise, sp.mrp_paise, sp.price_unit_qty
                FROM catalog.store_products sp
                JOIN catalog.products p ON p.id = sp.product_id
                WHERE sp.store_id = %s AND sp.product_id = %s
                FOR UPDATE;
                """,
                (store_id, product_id),
            )
            row = cur.fetchone()
            if not row:
                raise NotFoundError("Product not found in this store catalog.")

            mrp_paise = row.get("mrp_paise")
            old_price_paise = row.get("price_paise") or 0
            price_unit_qty = row.get("price_unit_qty") or 1
            product_name = row.get("name") or "Product"

            if mrp_paise and new_price_paise > mrp_paise:
                raise ValueError(
                    f"Selling price ₹{new_price_paise/100:.2f} cannot exceed Maximum Retail Price (MRP: ₹{mrp_paise/100:.2f})"
                )

            # 2. Record price history
            cur.execute(
                """
                INSERT INTO catalog.price_history (
                    tenant_id, store_id, product_id, price_paise, price_unit_qty, valid_from
                ) VALUES (%s, %s, %s, %s, %s, now());
                """,
                (tenant_id, store_id, product_id, new_price_paise, price_unit_qty),
            )

            # 3. Update store_products
            cur.execute(
                """
                UPDATE catalog.store_products
                SET price_paise = %s, updated_at = now()
                WHERE store_id = %s AND product_id = %s;
                """,
                (new_price_paise, store_id, product_id),
            )

            # 4. Update market.listing_search read model
            cur.execute(
                """
                UPDATE market.listing_search
                SET price_paise = %s, updated_at = now()
                WHERE store_id = %s AND product_id = %s;
                """,
                (new_price_paise, store_id, product_id),
            )

            # 5. Log storeops.store_activity
            act_id = f"act_{uuid.uuid4().hex[:24]}"
            summary = (
                f"Owner changed price of {product_name} from ₹{old_price_paise/100:.2f} to ₹{new_price_paise/100:.2f} via Copilot"
            )
            cur.execute(
                """
                INSERT INTO storeops.store_activity (
                    id, tenant_id, store_id, actor_user_id, actor_name, actor_role, action,
                    entity_type, entity_id, summary, amount_paise, details, created_at
                ) VALUES (%s, %s, %s, %s, %s, 'owner', 'price_change', 'product', %s, %s, %s, %s, now());
                """,
                (
                    act_id,
                    tenant_id,
                    store_id,
                    actor_user_id,
                    actor_name,
                    product_id,
                    summary,
                    new_price_paise,
                    Json({
                        "old_price_paise": old_price_paise,
                        "new_price_paise": new_price_paise,
                        "source": "copilot_approval",
                    }),
                ),
            )

    return {
        "ok": True,
        "success": True,
        "product_id": product_id,
        "product_name": product_name,
        "old_price_paise": old_price_paise,
        "new_price_paise": new_price_paise,
        "new_price_rupees": new_price_paise / 100.0,
        "message": f"Successfully updated price of {product_name} to ₹{new_price_paise/100:.2f}",
    }


def execute_po_creation(
    store_id: str,
    tenant_id: str,
    supplier_id: str,
    items: List[Dict[str, Any]],
    notes: Optional[str] = None,
    actor_user_id: str = "usr_unknown",
    actor_name: str = "Store Admin",
    role: str = "owner",
) -> Dict[str, Any]:
    """
    Executes creation of a draft purchase order with human approval.
    Enforces RBAC: Only store Owner or Manager can create purchase orders.
    """
    if role not in ("owner", "manager"):
        raise ForbiddenError(
            f"Permission Denied (RBAC): Only the store Owner or Manager can create purchase orders. Current role: '{role}'."
        )

    from services.procurement.app.service import create_purchase_order

    po_items_req = [
        {
            "product_id": it["product_id"],
            "order_qty": int(it["order_qty"]),
            "unit_cost_paise": int(it["unit_cost_paise"]),
        }
        for it in items
    ]

    with system_transaction(tenant_id=tenant_id, store_id=store_id) as conn:
        po_res = create_purchase_order(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            supplier_id=supplier_id,
            items=po_items_req,
            created_by_user_id=actor_user_id,
            notes=notes or "Created via CartPilot Copilot with human approval",
        )
        po_id = po_res["id"]
        po_number = po_res["po_number"]
        total_paise = po_res.get("total_cost_paise", 0)

        # Audit log in storeops.store_activity
        act_id = f"act_{uuid.uuid4().hex[:24]}"
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO storeops.store_activity (
                    id, tenant_id, store_id, actor_user_id, actor_name, actor_role, action,
                    entity_type, entity_id, summary, amount_paise, details, created_at
                ) VALUES (%s, %s, %s, %s, %s, %s, 'po_created', 'purchase_order', %s, %s, %s, %s, now());
                """,
                (
                    act_id,
                    tenant_id,
                    store_id,
                    actor_user_id,
                    actor_name,
                    role,
                    po_id,
                    f"Created Purchase Order {po_number} (₹{total_paise/100:.2f}) via Copilot",
                    total_paise,
                    Json({"po_number": po_number, "source": "copilot_approval"}),
                ),
            )

    return {
        "ok": True,
        "success": True,
        "po_id": po_id,
        "po_number": po_number,
        "status": "draft",
        "total_cost_paise": total_paise,
        "total_cost_rupees": total_paise / 100.0,
        "message": f"Successfully created Purchase Order {po_number} (₹{total_paise/100:.2f}) in draft status.",
    }


def extract_items_and_qtys(text: str, products: List[Dict[str, Any]]) -> List[Tuple[Dict[str, Any], int]]:
    """
    Extracts (product, quantity) pairs from user input when the user explicitly provides order quantities.
    If no quantity is specified, returns [] (allowing LLM to reason and ask for quantity).
    """
    if not re.search(r"\d+", text):
        return []

    parts = re.split(r"\b(?:and|aur|plus|&|,)\b", text, flags=re.IGNORECASE)
    matched_lines = []
    seen_products = set()

    for part in parts:
        part_clean = part.strip()
        m_qty = re.search(r"\b(?P<qty>\d+)\s*(?:pcs|packets|pkt|units|dabba|bottles|boxes|packs|bori)?\b", part_clean)
        if not m_qty:
            continue
        try:
            qty_val = int(m_qty.group("qty"))
            if qty_val <= 0 or qty_val > 50000:
                continue
        except (ValueError, TypeError):
            continue

        item_text = re.sub(r"\b" + re.escape(m_qty.group(0)) + r"\b", "", part_clean)
        item_text = re.sub(
            r"\b(?:order|create|po|purchase|packets|pcs|pkt|units|of|from|ka|ke|mangwa|mangwana|kardo|packet|pack|bana|bana do)\b",
            "",
            item_text,
            flags=re.IGNORECASE,
        ).strip()
        if not item_text:
            continue

        tokens = set(re.findall(r"\w+", item_text.lower()))
        tokens = {
            t for t in tokens
            if t not in {"the", "a", "an", "please", "me", "in", "ki", "ko", "distributors", "distributor", "distributers", "agency", "suppliers", "supplier"}
        }
        if not tokens:
            continue

        best_p = None
        best_score = 0
        for p in products:
            if p["product_id"] in seen_products:
                continue
            p_name_lower = p["name"].lower()
            p_tokens = set(re.findall(r"\w+", p_name_lower))
            common = tokens & p_tokens
            score = len(common) * 15
            if p.get("brand") and p["brand"].lower() in tokens:
                score += 20
            for t in tokens:
                if len(t) >= 4 and t in p_name_lower:
                    score += 25
            for sz in ("1l", "1", "500ml", "500", "1kg", "400g", "200g", "100g"):
                if sz in tokens and (sz in p_tokens or sz in p_name_lower):
                    score += 15
            if score > best_score and score >= 20:
                best_score = score
                best_p = p

        if best_p:
            seen_products.add(best_p["product_id"])
            matched_lines.append((best_p, qty_val))

    return matched_lines


def try_match_purchase_selection(
    question: str,
    store_id: str,
    tenant_id: str,
    role: str,
    conversation_id: Optional[str] = None,
    user_id: str = "usr_unknown",
    user_name: str = "Store Admin",
) -> Optional[Dict[str, Any]]:
    """
    Constructs an interactive Purchase Item Selection Card ('select_purchase_items'):
    - If user specifies quantities (e.g. 'Order 25 packets of Amul Taaza 1L and 20 packets of Cow Milk'),
      those quantities are pre-filled in the card, total cost is computed, and lines are queued for instant chat approval.
    - If user asks to create a PO or order items without quantities (e.g. 'create a purchase order of milk from arora distributers', 'order milk'),
      candidate products from the matching supplier are presented with quantities set to 0, allowing the user to select
      which ones to buy and enter the amounts.
    - Strict RBAC: Only store Owner or Manager can access this.
    """
    q_lower = question.lower().strip()

    # Skip reporting / read inquiries (e.g. "how many purchase orders are pending?", "last purchase order")
    is_inquiry = bool(re.search(
        r"^(?:how many|kitne|kitna|show|list|view|what is|which|kya|details)\b|\b(?:pending po|pending purchase|po status|po history|all po|all purchase|online order|online orders)\b",
        q_lower
    ))
    has_creation_verb = bool(re.search(r"\b(?:create|make|banao|bana do|generate|place|mangwa|mangwana)\b", q_lower))
    if is_inquiry and not has_creation_verb:
        return None

    # Check for purchase / order action intent
    has_po_intent = bool(re.search(
        r"\b(?:purchase order|po|order|purchase|mangwa|mangwana|kharid|kharidna|buy|procure)\b",
        q_lower
    ))
    if not has_po_intent:
        return None

    # Strict RBAC check: only owner or manager can create purchase orders
    if role not in ("owner", "manager"):
        return {
            "answer": {
                "text": (
                    f"⛔ **Permission Denied (RBAC)**: Only the store **Owner** or **Manager** has permission to create purchase orders. "
                    f"You are currently signed in as **{role.title()}**."
                ),
                "big_value": "Manager Only",
                "language": "en",
            },
            "action": None,
            "table": None,
            "chart": None,
            "how": {
                "plan": f"RBAC Policy check: Action 'create_purchase_order' requires role 'owner' or 'manager' (current: '{role}').",
                "views_used": [],
                "row_count": 0,
                "duration_ms": 1,
                "source": "rbac_guardrail",
                "sql": None,
            },
            "suggestions": ["Sales today", "Items running low on stock"],
        }

    try:
        with system_transaction(tenant_id=tenant_id, store_id=store_id) as conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(
                    """
                    SELECT sp.product_id, p.name, p.brand, p.unit, sp.cost_paise,
                           COALESCE(sl.on_hand, 0) as in_stock_qty,
                           s.id as supplier_id, s.name as supplier_name
                    FROM procurement.supplier_products sp
                    JOIN catalog.products p ON p.id = sp.product_id
                    JOIN procurement.suppliers s ON s.id = sp.supplier_id
                    LEFT JOIN inventory.stock_levels sl ON sl.store_id = %s AND sl.product_id = sp.product_id
                    WHERE sp.tenant_id = %s AND s.active = true
                    ORDER BY s.name ASC, p.name ASC;
                    """,
                    (store_id, tenant_id),
                )
                all_supplier_products = cur.fetchall()

                cur.execute(
                    "SELECT id, name FROM procurement.suppliers WHERE tenant_id = %s AND active = true;",
                    (tenant_id,),
                )
                all_suppliers = cur.fetchall()
    except Exception as e:
        print(f"[copilot-po] error fetching supplier products: {e}")
        return None

    if not all_supplier_products or not all_suppliers:
        return None

    # Try extracting products and quantities if provided
    matches = extract_items_and_qtys(question, all_supplier_products)

    # Detect if user mentioned a supplier name (e.g. "arora", "dilli dairy", "modern bakery")
    mentioned_supplier = None
    for s in all_suppliers:
        s_tokens = [
            w for w in re.findall(r"\w+", s["name"].lower())
            if len(w) > 3 and w not in (
                "distributors", "distributers", "agency", "wholesale", "depot",
                "traders", "supplies", "needs", "personal", "baby"
            )
        ]
        if any(w in q_lower for w in s_tokens):
            mentioned_supplier = s
            break

    # Clean question to extract product keywords (excluding supplier name tokens and common command words)
    tokens_to_exclude = {
        "create", "make", "banao", "bana", "do", "purchase", "order", "po", "from", "of", "for",
        "ka", "ki", "ke", "ko", "se", "distributors", "distributers", "agency", "packets", "packet",
        "pcs", "units", "box", "boxes", "pkt", "dabba", "mangwa", "mangwana", "kharid", "kharidna",
        "buy", "procure", "please", "the", "and", "aur", "some", "few", "kardo", "in", "with",
        "who", "are", "you", "what", "which", "how", "can", "tell", "show", "give", "help",
        "hello", "hey", "namaste", "hi"
    }
    if mentioned_supplier:
        tokens_to_exclude.update(re.findall(r"\w+", mentioned_supplier["name"].lower()))

    clean_words = [
        w for w in re.findall(r"\w+", q_lower)
        if len(w) >= 3 and not w.isdigit() and w not in tokens_to_exclude
    ]

    def _matches_keywords(p_item: Dict[str, Any], kws: List[str]) -> bool:
        p_name = p_item["name"].lower()
        p_brand = (p_item.get("brand") or "").lower()
        for kw in kws:
            pattern = r"\b" + re.escape(kw) + r"\b"
            if re.search(pattern, p_name) or (p_brand and re.search(pattern, p_brand)):
                return True
        return False

    target_supplier = None
    supplier_note = None

    if matches:
        # Group matched products by supplier
        s_counts: Dict[str, int] = {}
        for p, _ in matches:
            sid = p["supplier_id"]
            s_counts[sid] = s_counts.get(sid, 0) + 1
        top_sid = max(s_counts, key=s_counts.get)
        target_supplier = next((s for s in all_suppliers if s["id"] == top_sid), None)

        if mentioned_supplier and target_supplier and mentioned_supplier["id"] != target_supplier["id"]:
            supplier_note = (
                f"Notice: {mentioned_supplier['name']} does not supply these items. "
                f"They are supplied by {target_supplier['name']}, so we've selected {target_supplier['name']}."
            )
    else:
        # User didn't specify explicit quantities. Resolve supplier and products based on prompt keywords.
        if mentioned_supplier and clean_words:
            # Check if mentioned supplier carries products matching the keywords
            sup_prods = [p for p in all_supplier_products if p["supplier_id"] == mentioned_supplier["id"]]
            matching_sup_prods = [p for p in sup_prods if _matches_keywords(p, clean_words)]
            if matching_sup_prods:
                target_supplier = mentioned_supplier
            else:
                # Find supplier that DOES supply these keywords
                other_matching = [p for p in all_supplier_products if _matches_keywords(p, clean_words)]
                if other_matching:
                    top_sid = other_matching[0]["supplier_id"]
                    target_supplier = next((s for s in all_suppliers if s["id"] == top_sid), None)
                    kw_str = ", ".join(clean_words)
                    supplier_note = (
                        f"Notice: {mentioned_supplier['name']} does not supply {kw_str}. "
                        f"They are supplied by {target_supplier['name']}, so we've selected {target_supplier['name']}."
                    )
                else:
                    target_supplier = mentioned_supplier
        elif mentioned_supplier:
            target_supplier = mentioned_supplier
        elif clean_words:
            # Find supplier with the most products matching the keywords
            matching_prods = [p for p in all_supplier_products if _matches_keywords(p, clean_words)]
            if matching_prods:
                s_counts = {}
                for p in matching_prods:
                    sid = p["supplier_id"]
                    s_counts[sid] = s_counts.get(sid, 0) + 1
                top_sid = max(s_counts, key=s_counts.get)
                target_supplier = next((s for s in all_suppliers if s["id"] == top_sid), None)

    if not target_supplier:
        return None

    # Get all products for the target supplier
    target_sup_prods = [p for p in all_supplier_products if p["supplier_id"] == target_supplier["id"]]
    if not target_sup_prods:
        return None

    # Filter/rank candidate products:
    # 1. Matched products (with quantity > 0)
    matched_map = {p["product_id"]: qty for p, qty in matches if p["supplier_id"] == target_supplier["id"]}
    top_items = [p for p in target_sup_prods if p["product_id"] in matched_map]

    # 2. Rank other products from this supplier using keyword relevance
    other_items = [p for p in target_sup_prods if p["product_id"] not in matched_map]
    def score_candidate(p):
        name_lower = p["name"].lower()
        score = 0
        for w in clean_words:
            if w in name_lower:
                score += 10
            if w in ("milk", "bread", "atta", "oil", "tea", "soap", "detergent", "rice", "dal", "biscuit", "ghee") and w in name_lower:
                score += 20
            if p.get("brand") and w == p["brand"].lower():
                score += 2
        return score

    sorted_others = sorted(other_items, key=score_candidate, reverse=True)
    candidate_prods = (top_items + sorted_others)[:10]

    # Build products payload for PurchaseItemSelectionCard
    prod_items = [
        {
            "product_id": p["product_id"],
            "name": p["name"],
            "brand": p.get("brand") or "",
            "unit": p.get("unit") or "pcs",
            "cost_paise": p["cost_paise"],
            "cost_rupees": p["cost_paise"] / 100.0,
            "in_stock_qty": p.get("in_stock_qty", 0),
            "default_qty": matched_map.get(p["product_id"], 0),
        }
        for p in candidate_prods
    ]

    # Build pre-filled PO lines if quantities were specified
    po_lines = []
    total_cost_paise = 0
    for p in top_items:
        qty = matched_map[p["product_id"]]
        cost_paise = p["cost_paise"]
        line_paise = qty * cost_paise
        total_cost_paise += line_paise
        po_lines.append({
            "product_id": p["product_id"],
            "product_name": p["name"],
            "brand": p.get("brand") or "",
            "unit": p.get("unit") or "pcs",
            "order_qty": qty,
            "unit_cost_paise": cost_paise,
            "unit_cost_rupees": cost_paise / 100.0,
            "line_cost_paise": line_paise,
            "line_cost_rupees": line_paise / 100.0,
        })
    total_rupees = total_cost_paise / 100.0

    action_data = {
        "type": "select_purchase_items",
        "status": "selection_required",
        "supplier_id": target_supplier["id"],
        "supplier_name": target_supplier["name"],
        "supplier_note": supplier_note,
        "products": prod_items,
        "items": po_lines,
        "total_cost_paise": total_cost_paise,
        "total_cost_rupees": total_rupees,
        "notes": f"Created via Copilot for {target_supplier['name']}",
    }

    if conversation_id and po_lines:
        _pending_actions[conversation_id] = action_data

    if po_lines:
        item_summary_lines = [
            f"• **{it['product_name']}**: {it['order_qty']} {it['unit']} @ ₹{it['unit_cost_rupees']:.2f} = ₹{it['line_cost_rupees']:.2f}"
            for it in po_lines
        ]
        items_block = "\n".join(item_summary_lines)
        answer_text = (
            f"I've selected the items and pre-filled your requested quantities for **{target_supplier['name']}**:\n\n"
            f"{items_block}\n\n"
            f"• **Total Estimated Cost**: **₹{total_rupees:.2f}** ({len(po_lines)} item{'s' if len(po_lines) > 1 else ''})\n\n"
            f"🛡️ **Human Guardrail**: You can adjust quantities or select additional items in the card below. "
            f"Click **Create Draft PO (₹{total_rupees:.2f})** or reply **Approve** in chat to create the purchase order in Draft status."
        )
        big_val = f"₹{total_rupees:.2f}"
    else:
        answer_text = (
            f"Here are the items available from **{target_supplier['name']}**.\n\n"
            f"Please select which products you want to buy, enter the quantities in the card below, and click **Create Draft PO**."
        )
        big_val = f"{len(prod_items)} Products"

    return {
        "ok": True,
        "answer": {
            "text": answer_text,
            "big_value": big_val,
            "language": "en",
        },
        "action": action_data,
        "table": None,
        "chart": None,
        "how": {
            "plan": (
                f"Generated Purchase Item Selection Card for {target_supplier['name']} "
                f"({len(po_lines)} item{'s' if len(po_lines) != 1 else ''} pre-filled, {len(prod_items)} candidate options)."
            ),
            "views_used": ["procurement.suppliers", "procurement.supplier_products", "catalog.products", "inventory.stock_levels"],
            "row_count": len(prod_items),
            "duration_ms": 10,
            "source": "owner_purchase_selection",
            "sql": f"SELECT sp.product_id, sp.cost_paise FROM procurement.supplier_products sp WHERE sp.supplier_id = '{target_supplier['id']}'",
        },
        "suggestions": ["Approve", "Decline", "Check supplier dues"] if po_lines else ["Check supplier dues", "Sales today"],
    }


def get_active_product_from_context(
    conversation_id: Optional[str],
    store_id: str,
    tenant_id: str,
) -> Optional[Dict[str, Any]]:
    """
    Retrieves the product currently in discussion in this conversation.
    Checks in-memory cache, then pending actions, then DB message history.
    """
    if not conversation_id:
        return None

    if conversation_id in _active_product_context:
        return _active_product_context[conversation_id]

    if conversation_id in _pending_actions:
        pending = _pending_actions[conversation_id]
        return {
            "product_id": pending["product_id"],
            "name": pending["product_name"],
            "brand": pending.get("brand") or "",
            "price_paise": pending.get("current_price_paise") or 0,
            "mrp_paise": pending.get("mrp_paise"),
            "unit": pending.get("unit") or "piece",
        }

    # Persistent fallback: scan the last few messages in this conversation
    try:
        with system_transaction(tenant_id=tenant_id, store_id=store_id) as conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(
                    """
                    SELECT question, answer_text FROM copilot.copilot_messages
                    WHERE conversation_id = %s AND store_id = %s
                    ORDER BY created_at DESC LIMIT 5;
                    """,
                    (conversation_id, store_id),
                )
                rows = cur.fetchall()
                for r in rows:
                    txt = r.get("answer_text") or ""
                    # 1. Look for **Product Name** in answer text (e.g. for **Amul Taaza...**, of **Amul Taaza...**)
                    m = re.search(r"(?:for|of)\s+\*\*(.+?)\*\*", txt)
                    if m:
                        prod_name = m.group(1).strip()
                        cands, _ = find_matching_products(store_id, tenant_id, prod_name)
                        if cands:
                            _active_product_context[conversation_id] = cands[0]
                            return cands[0]

                    # 2. Look for "Change price of Product Name" in question
                    q = r.get("question") or ""
                    mq = re.search(r"(?:price\s+(?:of|for)|change\s+price\s+of)\s+(.+?)(?:\s+to|\s*$)", q, re.IGNORECASE)
                    if mq:
                        prod_name = mq.group(1).strip()
                        cands, _ = find_matching_products(store_id, tenant_id, prod_name)
                        if cands:
                            _active_product_context[conversation_id] = cands[0]
                            return cands[0]
    except Exception as e:
        print(f"[copilot-context] failed to recover context: {e}")

    return None


def try_match_action_intent(
    question: str,
    store_id: str,
    tenant_id: str,
    role: str,
    conversation_id: Optional[str] = None,
    user_id: str = "usr_unknown",
    user_name: str = "Store Owner",
) -> Optional[Dict[str, Any]]:
    """
    Intercepts price change requests and approval answers.
    Enforces strict RBAC (only Owner can perform price changes).
    """
    q_strip = question.strip()

    # 1. Check if the user is confirming/approving an existing pending action
    if conversation_id and conversation_id in _pending_actions:
        pending = _pending_actions[conversation_id]
        if pending.get("type") in ("create_purchase_order", "select_purchase_items"):
            if RE_APPROVAL.search(q_strip):
                if not pending.get("items"):
                    return {
                        "answer": {
                            "text": (
                                f"Please select which products you want to order and enter their quantities in the card above, "
                                f"then click **Create Draft PO**, or specify the quantities in chat (e.g. *Order 25 packets of Amul Taaza 1L*)."
                            ),
                            "big_value": "Quantity Needed",
                            "language": "en",
                        },
                        "action": pending,
                        "table": None,
                        "chart": None,
                        "how": {
                            "plan": "Approval received, but no line items had quantities specified yet.",
                            "views_used": [],
                            "row_count": 0,
                            "duration_ms": 1,
                            "source": "missing_quantities",
                            "sql": None,
                        },
                        "suggestions": ["Check supplier dues", "Sales today"],
                    }

                if role not in ("owner", "manager"):
                    return {
                        "answer": {
                            "text": (
                                f"⛔ **Permission Denied (RBAC)**: Only the store **Owner** or **Manager** can approve purchase orders. "
                                f"You are currently signed in as **{role.title()}**."
                            ),
                            "big_value": "Manager Only",
                            "language": "en",
                        },
                        "action": None,
                        "table": None,
                        "chart": None,
                        "how": {
                            "plan": f"RBAC check failed: Role '{role}' cannot approve purchase orders.",
                            "views_used": [],
                            "row_count": 0,
                            "duration_ms": 1,
                            "source": "rbac_guardrail",
                            "sql": None,
                        },
                        "suggestions": ["Check supplier dues", "Sales today"],
                    }

                try:
                    res = execute_po_creation(
                        store_id=store_id,
                        tenant_id=tenant_id,
                        supplier_id=pending["supplier_id"],
                        items=pending["items"],
                        notes=pending.get("notes"),
                        actor_user_id=user_id,
                        actor_name=user_name,
                        role=role,
                    )
                    _pending_actions.pop(conversation_id, None)
                    po_num = res["po_number"]
                    tot_rs = res["total_cost_rupees"]
                    s_name = pending["supplier_name"]
                    return {
                        "answer": {
                            "text": (
                                f"✅ **Confirmed!** Draft Purchase Order **{po_num}** has been successfully created for **{s_name}**.\n\n"
                                f"• **Total Estimated Cost**: **₹{tot_rs:.2f}** ({len(pending['items'])} items)\n"
                                f"• **Status**: `Draft`\n\n"
                                f"You can view, edit quantities, and issue this PO to the supplier on the [Purchase Orders](/store-admin/buying) page."
                            ),
                            "big_value": po_num,
                            "language": "en",
                        },
                        "action": {
                            "type": "create_purchase_order",
                            "status": "executed",
                            "po_id": res["po_id"],
                            "po_number": po_num,
                            "supplier_name": s_name,
                            "total_cost_rupees": tot_rs,
                            "items": pending["items"],
                        },
                        "table": None,
                        "chart": None,
                        "how": {
                            "plan": f"Purchase order {po_num} approved and created in draft status for {s_name}.",
                            "views_used": ["procurement.purchase_orders", "procurement.po_items"],
                            "row_count": len(pending["items"]),
                            "duration_ms": 14,
                            "source": "owner_action_executed",
                            "sql": f"INSERT INTO procurement.purchase_orders (po_number, supplier_id, total_cost_paise, status) VALUES ('{po_num}', '{pending['supplier_id']}', {res['total_cost_paise']}, 'draft')",
                        },
                        "suggestions": ["View purchase orders", "Check supplier dues", "Sales today"],
                    }
                except Exception as e:
                    return {
                        "answer": {
                            "text": f"❌ Failed to create purchase order: {str(e)}",
                            "big_value": "Error",
                            "language": "en",
                        },
                        "action": None,
                        "table": None,
                        "chart": None,
                        "how": {
                            "plan": f"Error creating purchase order: {str(e)}",
                            "views_used": [],
                            "row_count": 0,
                            "duration_ms": 5,
                            "source": "action_error",
                            "sql": None,
                        },
                    }

            if RE_DECLINE.search(q_strip):
                _pending_actions.pop(conversation_id, None)
                return {
                    "answer": {
                        "text": f"The purchase order request for **{pending['supplier_name']}** has been cancelled. No order was created.",
                        "big_value": "Cancelled",
                        "language": "en",
                    },
                    "action": {
                        "type": "create_purchase_order",
                        "status": "declined",
                        "supplier_name": pending["supplier_name"],
                    },
                    "table": None,
                    "chart": None,
                    "how": {
                        "plan": "Purchase order proposal declined by user.",
                        "views_used": [],
                        "row_count": 0,
                        "duration_ms": 1,
                        "source": "action_declined",
                        "sql": None,
                    },
                    "suggestions": ["Check supplier dues", "Sales today"],
                }

        if RE_APPROVAL.search(q_strip):
            # Check RBAC
            if role != "owner":
                return {
                    "answer": {
                        "text": (
                            f"⛔ **Permission Denied (RBAC)**: Only the store **Owner** can approve price updates. "
                            f"You are currently signed in as **{role.title()}**."
                        ),
                        "big_value": "Owner Only",
                        "language": "en",
                    },
                    "action": None,
                    "table": None,
                    "chart": None,
                    "how": {
                        "plan": f"RBAC check failed: Role '{role}' cannot approve price changes.",
                        "views_used": [],
                        "row_count": 0,
                        "duration_ms": 1,
                        "source": "rbac_guardrail",
                        "sql": None,
                    },
                    "suggestions": ["Check product prices", "Sales today", "Items running low on stock"],
                }

            # Execute the update
            try:
                res = execute_price_update(
                    store_id=store_id,
                    tenant_id=tenant_id,
                    product_id=pending["product_id"],
                    new_price_paise=pending["new_price_paise"],
                    actor_user_id=user_id,
                    actor_name=user_name,
                    role=role,
                )
                _pending_actions.pop(conversation_id, None)
                p_name = pending["product_name"]
                new_pr = pending["new_price_rupees"]
                return {
                    "answer": {
                        "text": f"✅ Confirmed! The selling price of **{p_name}** has been updated to **₹{new_pr:.2f}**.",
                        "big_value": f"₹{new_pr:.2f}",
                        "language": "en",
                    },
                    "action": {
                        "type": "update_price",
                        "status": "executed",
                        "product_id": pending["product_id"],
                        "product_name": p_name,
                        "current_price_paise": pending["new_price_paise"],
                        "new_price_paise": pending["new_price_paise"],
                        "new_price_rupees": new_pr,
                        "mrp_paise": pending.get("mrp_paise"),
                        "mrp_rupees": pending.get("mrp_rupees"),
                    },
                    "table": None,
                    "chart": None,
                    "how": {
                        "plan": f"Price update confirmed and applied for {p_name} -> ₹{new_pr:.2f}",
                        "views_used": ["catalog.store_products", "catalog.price_history", "market.listing_search"],
                        "row_count": 1,
                        "duration_ms": 12,
                        "source": "owner_action_executed",
                        "sql": f"UPDATE catalog.store_products SET price_paise = {pending['new_price_paise']} WHERE product_id = '{pending['product_id']}'",
                    },
                    "suggestions": ["Check product prices", "Sales today", "Top items this week"],
                }
            except Exception as e:
                return {
                    "answer": {
                        "text": f"❌ Failed to update price: {str(e)}",
                        "big_value": "Error",
                        "language": "en",
                    },
                    "action": None,
                    "table": None,
                    "chart": None,
                    "how": {
                        "plan": f"Error updating price: {str(e)}",
                        "views_used": [],
                        "row_count": 0,
                        "duration_ms": 10,
                        "source": "action_error",
                        "sql": None,
                    },
                }

        if RE_DECLINE.search(q_strip):
            _pending_actions.pop(conversation_id, None)
            return {
                "answer": {
                    "text": "The price change request has been cancelled. No changes were made.",
                    "big_value": "Cancelled",
                    "language": "en",
                },
                "action": {
                    "type": "update_price",
                    "status": "declined",
                    "product_id": pending["product_id"],
                    "product_name": pending["product_name"],
                    "current_price_paise": pending["current_price_paise"],
                    "new_price_paise": pending["new_price_paise"],
                },
                "table": None,
                "chart": None,
                "how": {
                    "plan": "Price change proposal declined by user.",
                    "views_used": [],
                    "row_count": 0,
                    "duration_ms": 1,
                    "source": "action_declined",
                    "sql": None,
                },
                "suggestions": ["Check product prices", "Sales today"],
            }

    # 2. Check for Purchase Order Item Selection / Creation
    po_match = try_match_purchase_selection(
        question=question,
        store_id=store_id,
        tenant_id=tenant_id,
        role=role,
        conversation_id=conversation_id,
        user_id=user_id,
        user_name=user_name,
    )
    if po_match:
        return po_match

    # 3. Check context for active product being discussed
    active_prod = get_active_product_from_context(conversation_id, store_id, tenant_id)

    # 3. Check if this is a contextual price change (e.g. "chnage it to 30", "make it 27", "30 kardo", "30")
    matched_target = None
    target_price_rupees: Optional[float] = None
    has_target_price = False

    if active_prod:
        for pattern in RE_CONTEXT_PRICE:
            m = pattern.search(q_strip)
            if m:
                try:
                    price_val = float(m.group("price"))
                    if price_val > 0:
                        matched_target = active_prod["name"]
                        target_price_rupees = price_val
                        has_target_price = True
                        break
                except (ValueError, TypeError):
                    continue

    # 4. Standard price change command (e.g. "change price of milk to 28", "change price of milk")
    if not matched_target:
        for pattern in RE_PRICE_CHANGE:
            m = pattern.search(q_strip)
            if m:
                matched_target = m.group("product").strip()
                try:
                    target_price_rupees = float(m.group("price"))
                    if target_price_rupees > 0:
                        has_target_price = True
                        break
                except (ValueError, TypeError):
                    continue

    if not matched_target:
        for pattern in RE_PRICE_NO_PRICE:
            m = pattern.search(q_strip)
            if m:
                matched_target = m.group("product").strip()
                target_price_rupees = None
                has_target_price = False
                break

    if not matched_target:
        return None

    # Clean leading filler: "the price of", "the rate of", "selling price of"
    matched_target = re.sub(
        r"^(?:the\s+)?(?:selling\s+)?(?:price|rate)?\s*(?:of|for)?\s+",
        "",
        matched_target,
        flags=re.IGNORECASE,
    ).strip()
    # Clean trailing Hindi postpositions: "ka", "ki", "ke", "ko"
    matched_target = re.sub(
        r"\s+(?:ka|ki|ke|ko|par|pe)$",
        "",
        matched_target,
        flags=re.IGNORECASE,
    ).strip()

    if not matched_target:
        return None

    # Pronoun resolution ("it", "this", "the item", "isko")
    if matched_target.lower() in PRONOUNS:
        if active_prod:
            matched_target = active_prod["name"]
        else:
            return {
                "answer": {
                    "text": (
                        "Which product would you like to update the price of? "
                        "Please mention the product name (e.g. *Amul Taaza Milk*, *Aashirvaad Atta*)."
                    ),
                    "big_value": "Which Product?",
                    "language": "en",
                },
                "action": None,
                "table": None,
                "chart": None,
                "how": {
                    "plan": "Pronoun used ('it'/'this') but no previous product found in chat context.",
                    "views_used": [],
                    "row_count": 0,
                    "duration_ms": 1,
                    "source": "context_resolution_needed",
                    "sql": None,
                },
                "suggestions": [
                    "Change price of milk",
                    "Change price of atta",
                    "Change price of oil",
                ],
            }

    # ---- 3. RBAC Enforcement: Strictly OWNER only ----
    if role != "owner":
        return {
            "answer": {
                "text": (
                    f"⛔ **Permission Denied (RBAC)**: Only the store **Owner** has permission to change product selling prices. "
                    f"You are currently signed in as **{role.title()}**. "
                    "Please contact the shop owner to approve and update product prices."
                ),
                "big_value": "Owner Only",
                "language": "en",
            },
            "action": None,
            "table": None,
            "chart": None,
            "how": {
                "plan": f"RBAC Policy check: Action 'update_price' requires role 'owner' (current role: '{role}').",
                "views_used": [],
                "row_count": 0,
                "duration_ms": 1,
                "source": "rbac_guardrail",
                "sql": None,
            },
            "suggestions": ["Check product prices", "Sales today", "Items running low on stock"],
        }

    # ---- 4. Find matching products in catalog ----
    candidates, is_ambiguous = find_matching_products(store_id, tenant_id, matched_target)
    if not candidates:
        return {
            "answer": {
                "text": (
                    f"I couldn't find any product matching **\"{matched_target}\"** in your shop's stock. "
                    "Please verify the product name or check your inventory on the Stock page."
                ),
                "big_value": "Not Found",
                "language": "en",
            },
            "action": None,
            "table": None,
            "chart": None,
            "how": {
                "plan": f"Looked up product matching '{matched_target}' in catalog.store_products (0 matches found).",
                "views_used": ["catalog.store_products", "catalog.products"],
                "row_count": 0,
                "duration_ms": 5,
                "source": "product_not_found",
                "sql": f"SELECT p.name FROM catalog.store_products sp JOIN catalog.products p ON p.id = sp.product_id WHERE sp.store_id = '{store_id}' AND p.name ILIKE '%{matched_target}%'",
            },
            "suggestions": ["Check product prices", "Show top items", "Items running low on stock"],
        }

    # ---- 5. Ambiguity Check: Multiple matching products (e.g. 'atta', 'oil', 'milk') ----
    if is_ambiguous:
        if conversation_id and candidates:
            _active_product_context[conversation_id] = candidates[0]

        prod_items = [
            {
                "product_id": p["product_id"],
                "name": p["name"],
                "brand": p.get("brand") or "",
                "unit": p.get("unit") or "piece",
                "current_price_paise": p["price_paise"] or 0,
                "current_price_rupees": (p["price_paise"] or 0) / 100.0,
                "mrp_paise": p.get("mrp_paise"),
                "mrp_rupees": (p["mrp_paise"] / 100.0) if p.get("mrp_paise") else None,
            }
            for p in candidates[:8]
        ]

        price_suffix = f" to **₹{target_price_rupees:.2f}**" if has_target_price and target_price_rupees else ""
        answer_text = (
            f"You have **{len(candidates)} products** matching **\"{matched_target}\"** in your stock.\n\n"
            f"Please select the exact product you want to update{price_suffix}:"
        )

        return {
            "ok": True,
            "answer": {
                "text": answer_text,
                "big_value": f"{len(candidates)} Options",
                "language": "en",
            },
            "action": {
                "type": "disambiguate_product",
                "status": "disambiguation_required",
                "query": matched_target,
                "target_price_rupees": target_price_rupees if has_target_price else None,
                "products": prod_items,
            },
            "table": None,
            "chart": None,
            "how": {
                "plan": f"Found {len(candidates)} matching products for '{matched_target}'. Disambiguation card displayed.",
                "views_used": ["catalog.store_products", "catalog.products"],
                "row_count": len(candidates),
                "duration_ms": 4,
                "source": "owner_action_disambiguation",
                "sql": None,
            },
            "suggestions": [
                f"Change price of {p['name']} to {target_price_rupees:g}"
                if (has_target_price and target_price_rupees)
                else f"Change price of {p['name']}"
                for p in candidates[:4]
            ],
        }

    # ---- 6. Single Unambiguous Product Match ----
    product = candidates[0]
    p_id = product["product_id"]
    p_name = product["name"]
    curr_price_paise = product["price_paise"] or 0
    mrp_paise = product["mrp_paise"] or 0

    if conversation_id:
        _active_product_context[conversation_id] = product

    # If owner didn't specify price, prompt them for the target price
    if not has_target_price or target_price_rupees is None or target_price_rupees <= 0:
        curr_pr = curr_price_paise / 100.0
        mrp_pr = mrp_paise / 100.0 if mrp_paise else None

        return {
            "ok": True,
            "answer": {
                "text": (
                    f"What price would you like to set for **{p_name}**?\n\n"
                    f"• **Current Selling Price**: ₹{curr_pr:.2f}\n"
                    + (f"• **MRP**: ₹{mrp_pr:.2f}\n" if mrp_pr else "")
                    + "\nYou can choose a quick option below or type the new price."
                ),
                "big_value": f"₹{curr_pr:.2f}",
                "language": "en",
            },
            "action": {
                "type": "request_price",
                "status": "price_needed",
                "product_id": p_id,
                "product_name": p_name,
                "current_price_paise": curr_price_paise,
                "current_price_rupees": curr_pr,
                "mrp_paise": mrp_paise,
                "mrp_rupees": mrp_pr,
                "unit": product.get("unit") or "piece",
            },
            "table": None,
            "chart": None,
            "how": {
                "plan": f"Selected {p_name}. Awaiting owner to enter new selling price.",
                "views_used": ["catalog.store_products"],
                "row_count": 1,
                "duration_ms": 3,
                "source": "owner_action_request_price",
                "sql": None,
            },
            "suggestions": [
                f"Set price of {p_name} to {int(curr_pr - 5)}" if curr_pr > 10 else f"Change price of {p_name} to {int(curr_pr)}",
                f"Set price of {p_name} to {int(curr_pr + 5)}",
                f"Set price of {p_name} to {int(mrp_pr)}" if mrp_pr else f"Change price of {p_name} to {int(curr_pr)}",
            ],
        }

    new_price_paise = int(round(target_price_rupees * 100))

    # Check: Price must not exceed MRP
    if mrp_paise > 0 and new_price_paise > mrp_paise:
        if conversation_id:
            _active_product_context[conversation_id] = product
        return {
            "answer": {
                "text": (
                    f"⚠️ Selling price **₹{target_price_rupees:.2f}** cannot exceed the Maximum Retail Price "
                    f"(**MRP: ₹{mrp_paise/100:.2f}**) for **{p_name}**.\n\n"
                    f"Please specify a price at or below **₹{mrp_paise/100:.2f}**."
                ),
                "big_value": "Exceeds MRP",
                "language": "en",
            },
            "action": None,
            "table": None,
            "chart": None,
            "how": {
                "plan": f"Validation failed: Proposed price ₹{target_price_rupees:.2f} > MRP ₹{mrp_paise/100:.2f}",
                "views_used": ["catalog.store_products"],
                "row_count": 1,
                "duration_ms": 3,
                "source": "mrp_guardrail",
                "sql": None,
            },
            "suggestions": [
                f"Set price of {p_name} to {int(mrp_paise/100)}",
                f"Set price of {p_name} to {int(curr_price_paise/100)}",
                "Check product prices",
            ],
        }

    if new_price_paise == curr_price_paise:
        if conversation_id:
            _active_product_context[conversation_id] = product
        return {
            "answer": {
                "text": f"The selling price of **{p_name}** is already **₹{curr_price_paise/100:.2f}**.",
                "big_value": f"₹{curr_price_paise/100:.2f}",
                "language": "en",
            },
            "action": None,
            "table": None,
            "chart": None,
            "how": {
                "plan": f"Current price equals proposed price (₹{curr_price_paise/100:.2f}). No change needed.",
                "views_used": ["catalog.store_products"],
                "row_count": 1,
                "duration_ms": 2,
                "source": "no_change_needed",
                "sql": None,
            },
        }

    diff_rupees = (new_price_paise - curr_price_paise) / 100.0
    diff_text = f"+₹{diff_rupees:.2f}" if diff_rupees > 0 else f"-₹{abs(diff_rupees):.2f}"

    action_data = {
        "type": "update_price",
        "status": "pending_approval",
        "product_id": p_id,
        "product_name": p_name,
        "current_price_paise": curr_price_paise,
        "current_price_rupees": curr_price_paise / 100.0,
        "new_price_paise": new_price_paise,
        "new_price_rupees": target_price_rupees,
        "mrp_paise": mrp_paise,
        "mrp_rupees": mrp_paise / 100.0 if mrp_paise else None,
        "unit": product.get("unit") or "piece",
    }

    if conversation_id:
        _pending_actions[conversation_id] = action_data
        _active_product_context[conversation_id] = product

    return {
        "answer": {
            "text": (
                f"I've prepared a price update for **{p_name}**:\n\n"
                f"• **Current Selling Price**: ₹{curr_price_paise/100:.2f}\n"
                f"• **Proposed New Price**: **₹{target_price_rupees:.2f}** ({diff_text})\n"
                f"• **MRP**: ₹{mrp_paise/100:.2f}\n\n"
                "As the store Owner, click **Approve & Update Price** below or reply **Approve** to apply this change."
            ),
            "big_value": f"₹{target_price_rupees:.2f}",
            "language": "en",
        },
        "action": action_data,
        "table": None,
        "chart": None,
        "how": {
            "plan": f"Owner price change proposal generated for {p_name} (₹{curr_price_paise/100:.2f} -> ₹{target_price_rupees:.2f}). Awaiting Owner confirmation.",
            "views_used": ["catalog.store_products", "catalog.products"],
            "row_count": 1,
            "duration_ms": 6,
            "source": "owner_action_proposal",
            "sql": f"SELECT sp.price_paise, sp.mrp_paise FROM catalog.store_products sp WHERE sp.product_id = '{p_id}'",
        },
        "suggestions": [
            "Approve",
            "Decline",
            f"Check sales of {p_name}",
        ],
    }
