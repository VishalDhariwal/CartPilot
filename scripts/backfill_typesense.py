#!/usr/bin/env python3
"""
Backfill script to populate Typesense from CartPilot's PostgreSQL database.
Generates local multilingual tags (via Qwen & fallback dictionary) and
local 1024-d dense embeddings (via BGE-M3) and indexes all listings into Typesense.
"""

import os
import sys
import time
import logging
from typing import Dict, Any, List, Optional
import psycopg2
from psycopg2.extras import RealDictCursor

# Ensure workspace root is in path
CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.abspath(os.path.join(CURRENT_DIR, ".."))
if PROJECT_ROOT not in sys.path:
    sys.path.insert(0, PROJECT_ROOT)

from cartpilot_common.typesense_client import (
    init_typesense_schema,
    get_typesense_client,
    upsert_listings_batch,
    LISTINGS_COLLECTION
)
from cartpilot_common.ai_search import extract_multilingual_tags, generate_embedding

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("cartpilot.backfill")

# Baseline multilingual mapping for quick-commerce staples
BASELINE_DICT = {
    "milk": {
        "tags_hi": ["दूध", "ताज़ा दूध", "गाय का दूध"],
        "tags_hinglish": ["doodh", "dudh", "taza doodh", "gaay ka doodh", "milk"],
        "tags_ta": ["பால்"],
        "tags_te": ["పాలు"],
        "tags_mr": ["दूध"],
        "tags_bn": ["দুধ"],
        "tags_gu": ["દૂધ"],
        "tags_kn": ["ಹಾಲು"],
        "intent_keywords": ["subah ki chai ke liye doodh", "morning breakfast", "coffee milk"]
    },
    "atta": {
        "tags_hi": ["आटा", "गेहूं का आटा", "चक्की आटा"],
        "tags_hinglish": ["atta", "aata", "gehun ka aata", "chakki fresh", "wheat flour"],
        "tags_ta": ["கோதுமை மாவு"],
        "tags_te": ["గోధుమ పిండి"],
        "tags_mr": ["गव्हाचे पीठ", "आटा"],
        "tags_bn": ["আটা"],
        "tags_gu": ["ઘઉંનો લોટ"],
        "tags_kn": ["ಗೋಧಿ ಹಿಟ್ಟು"],
        "intent_keywords": ["roti banane ka powder", "roti atta", "fresh chakki"]
    },
    "rice": {
        "tags_hi": ["चावल", "बासमती चावल", "चांवल"],
        "tags_hinglish": ["chawal", "chaawal", "basmati", "rice", "biryani rice"],
        "tags_ta": ["அரிசி"],
        "tags_te": ["బియ్యం"],
        "tags_mr": ["तांदूळ", "भात"],
        "tags_bn": ["চাল"],
        "tags_gu": ["ચોખા"],
        "tags_kn": ["ಅಕ್ಕಿ"],
        "intent_keywords": ["biryani banane ke chawal", "pulao rice", "khichdi"]
    },
    "dal": {
        "tags_hi": ["दाल", "अरहर दाल", "तूर दाल", "मूंग दाल"],
        "tags_hinglish": ["dal", "daal", "dhal", "toor dal", "arhar", "moong"],
        "tags_ta": ["பருப்பு"],
        "tags_te": ["పప్పు"],
        "tags_mr": ["डाळ"],
        "tags_bn": ["ডাল"],
        "tags_gu": ["દાળ"],
        "tags_kn": ["ಬೇಳೆ"],
        "intent_keywords": ["dal fry", "lunch staples", "protein lentils"]
    },
    "oil": {
        "tags_hi": ["तेल", "सरसों का तेल", "रिफाइंड तेल"],
        "tags_hinglish": ["tel", "tail", "sarson ka tel", "cooking oil", "mustard oil", "sunflower oil"],
        "tags_ta": ["எண்ணெய்"],
        "tags_te": ["నూనె"],
        "tags_mr": ["तेल"],
        "tags_bn": ["তেল"],
        "tags_gu": ["તેલ"],
        "tags_kn": ["ಎಣ್ಣೆ"],
        "intent_keywords": ["khana pakane ka tel", "cooking essentials", "frying oil"]
    },
    "ghee": {
        "tags_hi": ["घी", "देसी घी", "गाय का घी"],
        "tags_hinglish": ["ghee", "ghi", "desi ghee", "pure cow ghee"],
        "tags_ta": ["நெய்"],
        "tags_te": ["నెయ్యి"],
        "tags_mr": ["तूप"],
        "tags_bn": ["ঘি"],
        "tags_gu": ["ઘી"],
        "tags_kn": ["ತುಪ್ಪ"],
        "intent_keywords": ["roti par lagane ke liye", "puja ghee", "sweets"]
    },
    "sugar": {
        "tags_hi": ["चीनी", "शक्कर"],
        "tags_hinglish": ["cheeni", "chini", "shakkar", "sugar"],
        "tags_ta": ["சர்க்கரை"],
        "tags_te": ["చక్కెర"],
        "tags_mr": ["साखर"],
        "tags_bn": ["চিনি"],
        "tags_gu": ["ખાંડ"],
        "tags_kn": ["ಸಕ್ಕರೆ"],
        "intent_keywords": ["chai me daalne ke liye", "mithas", "baking sugar"]
    },
    "tea": {
        "tags_hi": ["चाय", "चायपत्ती", "कड़क चाय"],
        "tags_hinglish": ["chai", "chaay", "tea", "kadak chai", "chai patti"],
        "tags_ta": ["தேநீர்", "டீ"],
        "tags_te": ["టీ", "తేనీరు"],
        "tags_mr": ["चहा"],
        "tags_bn": ["চা"],
        "tags_gu": ["ચા"],
        "tags_kn": ["ಚಹಾ", "ಟೀ"],
        "intent_keywords": ["subah ki chai", "energy booster", "kadak patti"]
    },
    "biscuit": {
        "tags_hi": ["बिस्कुट", "बिस्कुट पैकेट"],
        "tags_hinglish": ["biskut", "biscuit", "biscuits", "cookies"],
        "tags_ta": ["பிஸ்கட்"],
        "tags_te": ["బిస్కెట్"],
        "tags_mr": ["बिस्किट"],
        "tags_bn": ["বিস্কুট"],
        "tags_gu": ["બિસ્કિટ"],
        "tags_kn": ["ಬಿಸ್ಕತ್ತು"],
        "intent_keywords": ["chai ke sath khane ke liye", "tea snack", "evening biscuit"]
    },
    "mosquito": {
        "tags_hi": ["मच्छर मारने की मशीन", "मच्छर भगाने वाला", "लिक्विड रिफिल", "ऑल आउट", "गुड नाईट"],
        "tags_hinglish": ["macchar", "machhar", "mosquito repellent", "all out", "good knight", "machar marne ki dava", "vaporizer refill"],
        "tags_ta": ["மச்சர் தூரிக்கும்", "மச்சர் கொல்லும்"],
        "tags_te": ["మొక్కరి చంపే", "దోమల నివారణ"],
        "tags_mr": ["मच्छर मारणारी मशीन", "डास प्रतिबंधक"],
        "tags_bn": ["মশা মারার মেশিন", "মশা তাড়ানোর"],
        "tags_gu": ["મચ્છર મારવાની મશીન"],
        "tags_kn": ["ಸೊಳ್ಳೆ ನಿವಾರಕ"],
        "intent_keywords": ["macchar kha gaye re baba", "macchar kaat rahe hain", "dengue protection", "night mosquito protection", "mosquito bite remedy"]
    },
    "soap": {
        "tags_hi": ["साबुन", "नहाने का साबुन"],
        "tags_hinglish": ["sabun", "soap", "bathing bar", "body soap"],
        "tags_ta": ["சோப்"],
        "tags_te": ["సబ్బు"],
        "tags_mr": ["साबण"],
        "tags_bn": ["সাবান"],
        "tags_gu": ["સાબુ"],
        "tags_kn": ["ಸೋಪು"],
        "intent_keywords": ["nahane ke liye", "clean body", "germ protection"]
    }
}


def match_baseline_tags(product_name: str, category_name: str) -> Optional[Dict[str, Any]]:
    """Check if product text matches any known staple baseline pattern."""
    p_lower = (product_name + " " + category_name).lower()
    
    if any(k in p_lower for k in ("all out", "good knight", "repellent", "mosquito", "coil", "refill 45ml", "vaporiser")):
        return BASELINE_DICT["mosquito"]
    if any(k in p_lower for k in ("milk", "taaza", "toned milk", "cow milk")):
        return BASELINE_DICT["milk"]
    if any(k in p_lower for k in ("atta", "chakki", "flour", "gehun")):
        return BASELINE_DICT["atta"]
    if any(k in p_lower for k in ("rice", "basmati", "chawal", "sona masoori")):
        return BASELINE_DICT["rice"]
    if any(k in p_lower for k in ("dal", "dhal", "toor", "moong", "urad", "chana", "masoor")):
        return BASELINE_DICT["dal"]
    if any(k in p_lower for k in ("oil", "tel", "sunflower", "mustard", "soyabean")):
        return BASELINE_DICT["oil"]
    if any(k in p_lower for k in ("ghee", "ghi", "cow ghee")):
        return BASELINE_DICT["ghee"]
    if any(k in p_lower for k in ("sugar", "cheeni", "shakkar")):
        return BASELINE_DICT["sugar"]
    if any(k in p_lower for k in ("tea", "chai", "patti", "taj mahal", "red label")):
        return BASELINE_DICT["tea"]
    if any(k in p_lower for k in ("biscuit", "cookie", "parle", "bourbon", "marie")):
        return BASELINE_DICT["biscuit"]
    if any(k in p_lower for k in ("soap", "sabun", "dove", "lux", "dettol", "lifebuoy")):
        return BASELINE_DICT["soap"]
    return None


def get_db_connection():
    db_url = os.getenv("DATABASE_ADMIN_URL") or os.getenv("DATABASE_URL") or "postgresql://postgres:postgres@localhost:5432/cartpilot"
    return psycopg2.connect(db_url, cursor_factory=RealDictCursor)


def backfill_typesense(use_llm: bool = True, max_llm_products: int = 50):
    """
    Main backfill routine.
    Fetches all listings from market.listing_search, joins existing tags,
    generates tags & embeddings, and imports into Typesense.
    """
    logger.info("Initializing Typesense Schema...")
    init_typesense_schema()

    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            # 1. Fetch all listings from market.listing_search
            cur.execute("""
                SELECT 
                    ls.store_id, ls.product_id, ls.tenant_id, ls.store_slug, ls.store_name,
                    ls.store_lat, ls.store_lng, ls.store_status, ls.product_name, ls.brand,
                    ls.category_id, ls.category_name, ls.image_url, ls.price_paise, ls.mrp_paise,
                    ls.availability, ls.available_qty, ls.visible, ls.unit, ls.price_unit_qty,
                    p.description,
                    t.tags_hi, t.tags_hinglish, t.tags_ta, t.tags_te, t.tags_mr, t.tags_bn,
                    t.tags_gu, t.tags_kn, t.intent_keywords, t.is_reviewed
                FROM market.listing_search ls
                LEFT JOIN catalog.products p ON p.id = ls.product_id
                LEFT JOIN catalog.product_multilingual_tags t ON t.product_id = ls.product_id
                ORDER BY ls.product_name;
            """)
            listings = cur.fetchall()
            logger.info("Fetched %d listings from market.listing_search", len(listings))

        # Distinct products map
        product_tags_cache: Dict[str, Dict[str, Any]] = {}
        product_embeddings_cache: Dict[str, List[float]] = {}
        llm_called_count = 0

        # Step 1: Ensure tags for all distinct products
        distinct_products = {}
        for row in listings:
            pid = row["product_id"]
            if pid not in distinct_products:
                distinct_products[pid] = row

        logger.info("Processing tags & embeddings for %d distinct products...", len(distinct_products))

        for pid, pdata in distinct_products.items():
            tags = None
            # Check if database already has tags
            if pdata.get("tags_hi") and len(pdata["tags_hi"]) > 0:
                tags = {
                    "tags_hi": list(pdata.get("tags_hi") or []),
                    "tags_hinglish": list(pdata.get("tags_hinglish") or []),
                    "tags_ta": list(pdata.get("tags_ta") or []),
                    "tags_te": list(pdata.get("tags_te") or []),
                    "tags_mr": list(pdata.get("tags_mr") or []),
                    "tags_bn": list(pdata.get("tags_bn") or []),
                    "tags_gu": list(pdata.get("tags_gu") or []),
                    "tags_kn": list(pdata.get("tags_kn") or []),
                    "intent_keywords": list(pdata.get("intent_keywords") or []),
                }

            # Check baseline staples match
            baseline = match_baseline_tags(pdata["product_name"], pdata["category_name"])

            if not tags:
                if baseline:
                    tags = dict(baseline)

                # Call Qwen if enabled and within budget
                if use_llm and llm_called_count < max_llm_products:
                    logger.info("Calling local Qwen for product: %s (%s)", pdata["product_name"], pid)
                    llm_tags = extract_multilingual_tags(
                        product_name=pdata["product_name"],
                        brand=pdata["brand"],
                        category=pdata["category_name"],
                        description=pdata["description"]
                    )
                    llm_called_count += 1
                    if any(llm_tags.values()):
                        if tags:
                            # Merge LLM tags with baseline
                            for k, v in llm_tags.items():
                                tags[k] = list(set((tags.get(k) or []) + v))
                        else:
                            tags = llm_tags

                if not tags:
                    # Generic fallback tags from product name
                    tokens = [t.lower() for t in pdata["product_name"].split() if len(t) > 2]
                    tags = {
                        "tags_hi": [],
                        "tags_hinglish": tokens,
                        "tags_ta": [],
                        "tags_te": [],
                        "tags_mr": [],
                        "tags_bn": [],
                        "tags_gu": [],
                        "tags_kn": [],
                        "intent_keywords": [pdata["product_name"].lower()]
                    }

                # Save back to database catalog.product_multilingual_tags
                with conn.cursor() as cur:
                    cur.execute("""
                        INSERT INTO catalog.product_multilingual_tags (
                            product_id, tags_hi, tags_hinglish, tags_ta, tags_te,
                            tags_mr, tags_bn, tags_gu, tags_kn, intent_keywords, updated_at
                        ) VALUES (
                            %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now()
                        )
                        ON CONFLICT (product_id) DO UPDATE SET
                            tags_hi = EXCLUDED.tags_hi,
                            tags_hinglish = EXCLUDED.tags_hinglish,
                            tags_ta = EXCLUDED.tags_ta,
                            tags_te = EXCLUDED.tags_te,
                            tags_mr = EXCLUDED.tags_mr,
                            tags_bn = EXCLUDED.tags_bn,
                            tags_gu = EXCLUDED.tags_gu,
                            tags_kn = EXCLUDED.tags_kn,
                            intent_keywords = EXCLUDED.intent_keywords,
                            updated_at = now();
                    """, (
                        pid,
                        tags.get("tags_hi", []),
                        tags.get("tags_hinglish", []),
                        tags.get("tags_ta", []),
                        tags.get("tags_te", []),
                        tags.get("tags_mr", []),
                        tags.get("tags_bn", []),
                        tags.get("tags_gu", []),
                        tags.get("tags_kn", []),
                        tags.get("intent_keywords", [])
                    ))
                conn.commit()

            product_tags_cache[pid] = tags

            # Step 2: Generate 1024-d embedding via BGE-M3
            text_for_embedding = f"{pdata['product_name']} {pdata['brand'] or ''} {pdata['category_name']} {' '.join(tags.get('tags_hinglish', [])[:4])} {' '.join(tags.get('intent_keywords', [])[:4])}"
            embedding = generate_embedding(text_for_embedding)
            if embedding:
                product_embeddings_cache[pid] = embedding

        logger.info("Constructing %d Typesense documents...", len(listings))
        typesense_docs = []
        now_ts = int(time.time())

        for row in listings:
            pid = row["product_id"]
            sid = row["store_id"]
            tags = product_tags_cache.get(pid, {})
            embedding = product_embeddings_cache.get(pid)

            loc = None
            if row["store_lat"] is not None and row["store_lng"] is not None:
                loc = [float(row["store_lat"]), float(row["store_lng"])]

            doc = {
                "id": f"{sid}_{pid}",
                "product_id": pid,
                "store_id": sid,
                "tenant_id": row["tenant_id"],
                "store_slug": row["store_slug"],
                "store_name": row["store_name"],
                "product_name": row["product_name"],
                "brand": row["brand"] or "",
                "category_id": row["category_id"],
                "category_name": row["category_name"],
                "description": row.get("description") or "",
                "image_url": row.get("image_url") or "",
                "price_paise": int(row["price_paise"]),
                "mrp_paise": int(row["mrp_paise"]) if row.get("mrp_paise") is not None else None,
                "availability": row["availability"],
                "available_qty": int(row["available_qty"]),
                "visible": bool(row["visible"]),
                "store_status": row["store_status"],
                "unit": row.get("unit") or "piece",
                "price_unit_qty": int(row.get("price_unit_qty") or 1),
                "store_location": loc,
                "tags_hi": tags.get("tags_hi", []),
                "tags_hinglish": tags.get("tags_hinglish", []),
                "tags_ta": tags.get("tags_ta", []),
                "tags_te": tags.get("tags_te", []),
                "tags_mr": tags.get("tags_mr", []),
                "tags_bn": tags.get("tags_bn", []),
                "tags_gu": tags.get("tags_gu", []),
                "tags_kn": tags.get("tags_kn", []),
                "intent_keywords": tags.get("intent_keywords", []),
                "updated_at": now_ts
            }
            if embedding:
                doc["embedding"] = embedding

            typesense_docs.append(doc)

        logger.info("Upserting %d documents to Typesense in batches...", len(typesense_docs))
        batch_size = 50
        total_success = 0
        total_failed = 0
        for i in range(0, len(typesense_docs), batch_size):
            batch = typesense_docs[i:i + batch_size]
            res = upsert_listings_batch(batch)
            total_success += res.get("success", 0)
            total_failed += res.get("failed", 0)

        logger.info("Typesense Indexing Complete! Success: %d, Failed: %d", total_success, total_failed)

    finally:
        conn.close()


if __name__ == "__main__":
    backfill_typesense(use_llm=False)  # Run baseline + embeddings first, then LLM can run

