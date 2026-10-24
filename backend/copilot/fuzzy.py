"""
Name matching for Ask CartPilot.

Shop owners type item and people names the way they say them: "desi tor daal", "chini", "aata 5kg",
"raju bhai". The LLM turns that into `item_name ILIKE '%desi tor daal%'`, which finds nothing when
the item is saved as "Toor Dal (Desi)". When a query returns no rows, we look at every ILIKE on a
name column, fuzzy-match its text against the real names in this shop, and either rewrite the query
to the clear best match or ask the user which one they meant.

Matching is done in Python on names read through the read-only copilot role, so no DB extension
functions need to be exposed to generated SQL.
"""

import re
import time
from difflib import SequenceMatcher
from typing import Dict, List, Optional, Tuple

import sqlglot
from sqlglot import exp

from backend.copilot.executor import execute_copilot_query

# name column -> (view, column) holding the real names
NAME_SOURCES: Dict[str, Tuple[str, str]] = {
    "item_name": ("copilot.items", "item_name"),
    "category": ("copilot.items", "category"),
    "supplier_name": ("copilot.suppliers", "supplier_name"),
    "cashier_name": ("copilot.counter_bills", "cashier_name"),
    "person": ("copilot.staff_activity", "person"),
}

# Spelling variants -> one canonical token (both the typed text and the real names are normalised)
SYNONYMS: Dict[str, str] = {
    # pulses
    "daal": "dal", "dhal": "dal", "dall": "dal", "dail": "dal",
    "tor": "toor", "tur": "toor", "tuar": "toor", "toovar": "toor", "arhar": "toor", "arahar": "toor",
    "moong": "moong", "mung": "moong", "mug": "moong", "chana": "chana", "channa": "chana", "chane": "chana",
    "masoor": "masoor", "masur": "masoor", "urad": "urad", "udad": "urad", "rajma": "rajma", "rajmah": "rajma",
    # staples
    "aata": "atta", "ata": "atta", "atta": "atta", "maida": "maida", "besan": "besan", "sooji": "suji",
    "suji": "suji", "rava": "suji", "rawa": "suji",
    "chawal": "rice", "chaawal": "rice", "chaval": "rice", "rice": "rice",
    "cheeni": "sugar", "chini": "sugar", "shakkar": "sugar", "sugar": "sugar",
    "namak": "salt", "salt": "salt",
    "tel": "oil", "tail": "oil", "oil": "oil", "sarso": "mustard", "sarson": "mustard", "mustard": "mustard",
    "doodh": "milk", "dudh": "milk", "milk": "milk", "dahi": "curd", "curd": "curd",
    "ghee": "ghee", "ghi": "ghee", "makhan": "butter", "butter": "butter", "paneer": "paneer", "panir": "paneer",
    "haldi": "turmeric", "turmeric": "turmeric", "mirch": "chilli", "mirchi": "chilli", "chilli": "chilli",
    "chili": "chilli", "jeera": "cumin", "jira": "cumin", "cumin": "cumin", "dhaniya": "coriander",
    "dhania": "coriander", "coriander": "coriander", "chai": "tea", "chaay": "tea", "tea": "tea",
    "sabun": "soap", "soap": "soap", "biskut": "biscuit", "biscuit": "biscuit", "biscuits": "biscuit",
    "anda": "egg", "ande": "egg", "egg": "egg", "eggs": "egg",
    # common words
    "desi": "desi", "deshi": "desi", "loose": "loose", "khula": "loose", "khulla": "loose",
}

# words that carry no meaning for matching
STOPWORDS = {"the", "a", "an", "of", "ka", "ki", "ke", "wala", "wali", "wale", "bhai", "ji", "packet", "pack"}

_NAMES_CACHE: Dict[Tuple[str, str], Tuple[float, List[str]]] = {}
_NAMES_TTL = 300.0  # seconds


def normalize(text: str) -> List[str]:
    t = (text or "").lower()
    t = re.sub(r"(\d+)\s*(kg|g|gm|gram|grams|ml|l|ltr|litre|liter)\b", r"\1\2", t)
    t = re.sub(r"[^a-z0-9 ]+", " ", t)
    tokens = []
    for w in t.split():
        if w in STOPWORDS:
            continue
        tokens.append(SYNONYMS.get(w, w))
    return tokens


def _token_score(q: str, n: str) -> float:
    if q == n:
        return 1.0
    if len(q) >= 3 and (n.startswith(q) or q.startswith(n)):
        return 0.9
    return SequenceMatcher(None, q, n).ratio()


def score(query: str, name: str) -> float:
    """0..1: how well a typed phrase matches a real name (every typed word should be found)."""
    qt, nt = normalize(query), normalize(name)
    if not qt or not nt:
        return 0.0
    per_word = [max(_token_score(q, n) for n in nt) for q in qt]
    coverage = sum(per_word) / len(per_word)
    whole = SequenceMatcher(None, " ".join(qt), " ".join(nt)).ratio()
    return round(0.8 * coverage + 0.2 * whole, 3)


def _shop_names(view: str, column: str, store_id: str, tenant_id: str, tz_name: str) -> List[str]:
    key = (store_id, f"{view}.{column}")
    hit = _NAMES_CACHE.get(key)
    if hit and time.monotonic() - hit[0] < _NAMES_TTL:
        return hit[1]
    res = execute_copilot_query(
        sql=f"SELECT DISTINCT {column} AS n FROM {view} WHERE {column} IS NOT NULL",
        store_id=store_id,
        tenant_id=tenant_id,
        tz_name=tz_name,
    )
    names = [] if res.error else [str(r.get("n")) for r in res.rows if r.get("n")]
    _NAMES_CACHE[key] = (time.monotonic(), names)
    return names


# Words that describe a kind of item rather than the item itself ("urad dal" must match on "urad")
GENERIC = {"dal", "desi", "loose", "rice", "oil", "flour", "powder", "whole", "split", "premium", "kg", "g"}


def _key_words_found(query: str, name: str) -> bool:
    qt, nt = normalize(query), normalize(name)
    key = [q for q in qt if q not in GENERIC and not q[:1].isdigit()] or qt
    return any(max((_token_score(q, n) for n in nt), default=0) >= 0.8 for q in key)


def best_matches(phrase: str, names: List[str], limit: int = 4) -> List[Tuple[str, float]]:
    scored = sorted(
        ((n, score(phrase, n)) for n in names if _key_words_found(phrase, n)),
        key=lambda x: x[1],
        reverse=True,
    )
    return [s for s in scored[:limit] if s[1] >= 0.55]


def _like_text(node: exp.Expression) -> Optional[str]:
    if isinstance(node, exp.Literal) and node.is_string:
        return node.this.strip("%").strip()
    return None


def rewrite_names(
    sql: str, store_id: str, tenant_id: str, tz_name: str
) -> Dict[str, object]:
    """
    Returns one of:
      {"action": "none"}
      {"action": "rewrite", "sql": new_sql, "replacements": [(typed, real), ...]}
      {"action": "clarify", "typed": phrase, "options": [real names]}
    """
    try:
        ast = sqlglot.parse_one(sql, read="postgres")
    except Exception:
        return {"action": "none"}

    replacements: List[Tuple[str, str]] = []
    for like in list(ast.find_all(exp.ILike, exp.Like)):
        col = like.this
        if not isinstance(col, exp.Column):
            continue
        cname = col.name.lower()
        if cname not in NAME_SOURCES:
            continue
        typed = _like_text(like.expression)
        if not typed:
            continue
        view, column = NAME_SOURCES[cname]
        names = _shop_names(view, column, store_id, tenant_id, tz_name)
        if not names:
            continue
        # Already matches something as typed: leave it alone
        if any(typed.lower() in n.lower() for n in names):
            continue
        cands = best_matches(typed, names)
        if not cands:
            continue
        top_name, top_score = cands[0]
        second = cands[1][1] if len(cands) > 1 else 0.0
        if top_score >= 0.75 and top_score - second >= 0.08:
            # match the real name as-is (no wildcards needed)
            like.set("expression", exp.Literal.string(top_name))
            replacements.append((typed, top_name))
        else:
            return {"action": "clarify", "typed": typed, "options": [c[0] for c in cands]}

    if not replacements:
        return {"action": "none"}
    return {"action": "rewrite", "sql": ast.sql("postgres"), "replacements": replacements}
