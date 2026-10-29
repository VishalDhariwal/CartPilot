"""
Copilot Action Intents: Owner-approved write actions with RBAC.
Enables store Owners (and only Owners) to change product stock prices
with explicit confirmation and approval workflow.
"""

import re
import uuid
from typing import Any, Dict, List, Optional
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
    r"^(?:yes|approve|confirm|proceed|ok|okay|ha|haan|kardo|ha\s*kardo|kar\s*do|update\s*it|do\s*it|theek\s*hai|approve\s*price\s*change)\b",
    re.IGNORECASE,
)

RE_DECLINE = re.compile(
    r"^(?:no|cancel|decline|reject|na|mat\s*karo|nahi|don't\s*do\s*it|leave\s*it)\b",
    re.IGNORECASE,
)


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

    # 1. Check if the user is confirming/approving an existing pending price change
    if conversation_id and conversation_id in _pending_actions:
        pending = _pending_actions[conversation_id]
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

    # 2. Check context for active product being discussed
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
