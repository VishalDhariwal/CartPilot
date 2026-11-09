"""
Grounding for Ask CartPilot.

Before the model writes SQL, we look up the shop's real names that the question is talking about
(items, categories, brands, suppliers, staff) and hand them to the model. Shop owners say
"tor daal", "cheeni", "sarson tel", "raju ne kitne bill banaye"; the model then filters on the exact
saved names ("Toor Dal (Loose)", "Sugar 1 kg", ...) instead of guessing an ILIKE that misses, or
that catches the wrong thing ('%toor%' also matches "Santoor" soap).

Names are read through the same read-only copilot role and cached per store for a few minutes.
"""

import re
import time
from typing import Dict, List, Tuple

from .executor import execute_copilot_query
from .fuzzy import GENERIC, _token_score as _raw_score, normalize


def _token_score(q: str, n: str) -> float:
    # very short name tokens ("x", "g", "1") only count when they are exactly the word typed
    if len(n) < 3 or len(q) < 3:
        return 1.0 if q == n else 0.0
    return _raw_score(q, n)

_VOCAB_TTL = 300.0
_VOCAB_CACHE: Dict[str, Tuple[float, Dict[str, list]]] = {}

# Words that are about the question, not about a product or person
QUESTION_WORDS = {
    # English
    "how", "much", "many", "what", "which", "who", "when", "where", "why", "is", "are", "was", "were", "did", "do",
    "does", "have", "has", "had", "we", "our", "my", "me", "i", "you", "it", "in", "on", "at", "for", "from", "to",
    "and", "or", "by", "with", "this", "that", "these", "those", "today", "yesterday", "week", "month", "year",
    "last", "next", "days", "day", "sold", "sell", "sale", "sales", "selling", "bought", "buy", "stock", "left",
    "remaining", "show", "list", "give", "tell", "top", "best", "worst", "most", "least", "total", "count", "number",
    "price", "cost", "profit", "margin", "revenue", "items", "products", "item", "product", "order", "orders",
    "online", "counter", "bill", "bills", "compare", "vs", "versus", "than", "per", "each", "all", "any", "some",
    "low", "out", "expiring", "expire", "expired", "expiry", "due", "dues", "owe", "paid", "pay", "payment",
    "supplier", "suppliers", "staff", "cashier", "category", "brand", "kg", "pcs", "litre", "liter", "qty",
    "quantity", "amount", "rupees", "rs", "inr", "average", "avg", "between", "since", "till", "until", "ago",
    "morning", "evening", "night", "hour", "hours", "time", "now", "currently", "still", "more", "less", "about",
    "should", "need", "reorder", "order", "can", "will", "be", "been", "not", "no", "yes", "please", "only",
    # Hinglish
    "kitna", "kitne", "kitni", "kya", "kaun", "kaunsa", "kaunse", "kisne", "kab", "kaha", "kahan", "aaj", "kal",
    "parso", "hafte", "hafta", "mahina", "mahine", "saal", "hai", "hain", "tha", "thi", "the", "ho", "hua", "hue",
    "hui", "gaya", "gayi", "gaye", "bika", "biki", "bike", "becha", "bechi", "beche", "bikri", "bacha", "bachi",
    "bache", "mein", "me", "se", "ko", "ne", "par", "pe", "aur", "ya", "sab", "sabse", "zyada", "jyada", "kam",
    "khatam", "maal", "aaya", "aayi", "dena", "baki", "baaki", "udhaar", "kamai", "munafa", "dikhao", "batao",
    "bata", "chahiye", "mangwana", "wala", "wali", "wale", "pichle", "pichla", "is", "iss", "abhi", "tak",
}

_TOKEN_MATCH = 0.85


def _vocab(store_id: str, tenant_id: str, tz_name: str) -> Dict[str, list]:
    hit = _VOCAB_CACHE.get(store_id)
    if hit and time.monotonic() - hit[0] < _VOCAB_TTL:
        return hit[1]

    def rows(sql: str) -> List[dict]:
        res = execute_copilot_query(sql=sql, store_id=store_id, tenant_id=tenant_id, tz_name=tz_name, max_rows=20000)
        return [] if res.error else res.rows

    vocab = {
        "items": rows(
            "SELECT item_name AS n, category AS c, unit_label AS u, item_sku AS s, brand AS b "
            "FROM copilot.items WHERE is_active"
        ),
        "categories": [r["n"] for r in rows("SELECT DISTINCT category AS n FROM copilot.items WHERE category IS NOT NULL")],
        "brands": [r["n"] for r in rows("SELECT DISTINCT brand AS n FROM copilot.items WHERE brand IS NOT NULL")],
        "suppliers": [r["n"] for r in rows("SELECT supplier_name AS n FROM copilot.suppliers")],
        "staff": [
            r["n"] for r in rows(
                "SELECT DISTINCT person AS n FROM copilot.staff_activity WHERE person IS NOT NULL "
                "UNION SELECT DISTINCT cashier_name AS n FROM copilot.counter_bills "
                "WHERE sale_date >= current_date - 60 AND cashier_name IS NOT NULL"
            )
        ],
    }
    _VOCAB_CACHE[store_id] = (time.monotonic(), vocab)
    return vocab


def _question_tokens(question: str) -> List[str]:
    out = []
    for t in normalize(question):
        if len(t) < 3 and not t[:1].isdigit():
            continue
        if t in QUESTION_WORDS:
            continue
        out.append(t)
    return out


def _match(q_tokens: List[str], name: str) -> Tuple[int, float, int]:
    """(key words matched, avg match score, generic words matched) for one real name."""
    name_tokens = normalize(name)
    if not name_tokens:
        return 0, 0.0, 0
    key_hits, generic_hits, scores = 0, 0, []
    for q in q_tokens:
        best = max((_token_score(q, n) for n in name_tokens), default=0.0)
        if best >= _TOKEN_MATCH:
            scores.append(best)
            if q in GENERIC or q[:1].isdigit():
                generic_hits += 1
            else:
                key_hits += 1
    avg = sum(scores) / len(scores) if scores else 0.0
    return key_hits, avg, generic_hits


def ground_question(question: str, store_id: str, tenant_id: str, tz_name: str) -> Dict[str, object]:
    """
    Returns {"items": [...], "categories": [...], "brands": [...], "suppliers": [...], "staff": [...],
             "all_categories": [...], "all_suppliers": [...], "all_staff": [...], "prompt": str}
    """
    vocab = _vocab(store_id, tenant_id, tz_name)
    q_tokens = _question_tokens(question)

    def pick(names: List[str], limit: int) -> List[str]:
        scored = []
        for n in names:
            key, avg, gen = _match(q_tokens, n)
            if key:
                scored.append((key, gen, avg, n))
        scored.sort(key=lambda x: (-x[0], -x[1], -x[2], x[3]))
        if not scored:
            return []
        top_key = scored[0][0]
        return [s[3] for s in scored if s[0] == top_key][:limit]

    items: List[dict] = []
    if q_tokens:
        scored = []
        for it in vocab["items"]:
            key, avg, gen = _match(q_tokens, f"{it.get('n') or ''} {it.get('b') or ''}")
            if key:
                scored.append((key, gen, avg, it))
        scored.sort(key=lambda x: (-x[0], -x[1], -x[2], x[3]["n"]))
        if scored:
            top_key = scored[0][0]
            items = [s[3] for s in scored if s[0] >= max(1, top_key)][:15]

    found = {
        "items": items,
        "categories": pick(vocab["categories"], 4) if q_tokens else [],
        "brands": pick(vocab["brands"], 4) if q_tokens else [],
        "suppliers": pick(vocab["suppliers"], 4) if q_tokens else [],
        "staff": pick(vocab["staff"], 4) if q_tokens else [],
    }
    # a question that only names a kind of item ("dal", "oil") should match the category
    if not found["categories"] and q_tokens:
        found["categories"] = [
            c for c in vocab["categories"]
            if any(max((_token_score(q, t) for t in normalize(c)), default=0) >= _TOKEN_MATCH for q in q_tokens)
        ][:3]

    lines: List[str] = ["=== THIS SHOP'S REAL NAMES ==="]
    if found["items"]:
        lines.append("Items that match words in the question (use these exact names):")
        for it in found["items"]:
            lines.append(f'  - "{it["n"]}" | category: {it.get("c")} | unit: {it.get("u")} | sku: {it.get("s")}')
    else:
        lines.append("Items that match words in the question: none found.")
    for key, label in (("categories", "Matching categories"), ("brands", "Matching brands"),
                       ("suppliers", "Matching suppliers"), ("staff", "Matching staff")):
        if found[key]:
            lines.append(f"{label}: " + ", ".join(f'"{n}"' for n in found[key]))
    lines.append("All categories: " + ", ".join(f'"{n}"' for n in vocab["categories"]))
    if vocab["suppliers"]:
        lines.append("All suppliers: " + ", ".join(f'"{n}"' for n in vocab["suppliers"]))
    if vocab["staff"]:
        lines.append("Staff names: " + ", ".join(f'"{n}"' for n in vocab["staff"]))

    found["prompt"] = "\n".join(lines) + "\n\n"
    found["all_categories"] = vocab["categories"]
    found["all_suppliers"] = vocab["suppliers"]
    found["all_staff"] = vocab["staff"]
    return found


def clear_cache(store_id: str = "") -> None:
    if store_id:
        _VOCAB_CACHE.pop(store_id, None)
    else:
        _VOCAB_CACHE.clear()


def mentions_names(sql: str) -> bool:
    return bool(re.search(r"\b(item_name|category|supplier_name|cashier_name|person|brand)\b\s+(i?like|=|in)\b", sql, re.I))
