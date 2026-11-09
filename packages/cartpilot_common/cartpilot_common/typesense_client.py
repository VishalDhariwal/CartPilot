"""
Typesense Client and Schema Definitions for CartPilot.
Provides ultra-low latency, in-memory fuzzy and hybrid vector search across
multilingual Indian languages and Hinglish product attributes.
"""

import os
import logging
from typing import Dict, Any, List, Optional
from urllib.parse import urlparse
import typesense

logger = logging.getLogger("cartpilot.typesense")

LISTINGS_COLLECTION = "listings"

LISTINGS_SCHEMA = {
    "name": LISTINGS_COLLECTION,
    "fields": [
        {"name": "id", "type": "string", "facet": False},
        {"name": "product_id", "type": "string", "facet": True},
        {"name": "store_id", "type": "string", "facet": True},
        {"name": "tenant_id", "type": "string", "facet": True},
        {"name": "store_slug", "type": "string", "facet": True},
        {"name": "store_name", "type": "string", "facet": False},
        {"name": "product_name", "type": "string", "facet": False},
        {"name": "brand", "type": "string", "facet": True, "optional": True},
        {"name": "category_id", "type": "string", "facet": True},
        {"name": "category_name", "type": "string", "facet": True},
        {"name": "description", "type": "string", "facet": False, "optional": True},
        {"name": "image_url", "type": "string", "facet": False, "optional": True},
        {"name": "price_paise", "type": "int64", "facet": False},
        {"name": "mrp_paise", "type": "int64", "facet": False, "optional": True},
        {"name": "availability", "type": "string", "facet": True},
        {"name": "available_qty", "type": "int32", "facet": False},
        {"name": "visible", "type": "bool", "facet": True},
        {"name": "store_status", "type": "string", "facet": True},
        {"name": "unit", "type": "string", "facet": False, "optional": True},
        {"name": "price_unit_qty", "type": "int32", "facet": False, "optional": True},
        {"name": "store_location", "type": "geopoint", "facet": False, "optional": True},
        
        # Multilingual Search Fields
        {"name": "tags_hi", "type": "string[]", "facet": True, "optional": True},
        {"name": "tags_hinglish", "type": "string[]", "facet": True, "optional": True},
        {"name": "tags_ta", "type": "string[]", "facet": True, "optional": True},
        {"name": "tags_te", "type": "string[]", "facet": True, "optional": True},
        {"name": "tags_mr", "type": "string[]", "facet": True, "optional": True},
        {"name": "tags_bn", "type": "string[]", "facet": True, "optional": True},
        {"name": "tags_gu", "type": "string[]", "facet": True, "optional": True},
        {"name": "tags_kn", "type": "string[]", "facet": True, "optional": True},
        {"name": "intent_keywords", "type": "string[]", "facet": False, "optional": True},
        
        # 1024-dimensional BGE-M3 Dense Vector for Semantic / Hybrid Search
        {
            "name": "embedding",
            "type": "float[]",
            "num_dim": 1024,
            "optional": True
        },
        {"name": "updated_at", "type": "int64", "facet": False}
    ],
    "default_sorting_field": "updated_at"
}


def get_typesense_client() -> typesense.Client:
    """Instantiate and return a configured Typesense client."""
    url = os.getenv("TYPESENSE_URL", "http://localhost:8108")
    api_key = os.getenv("TYPESENSE_API_KEY", "cartpilot_typesense_secret_key_2026")
    parsed = urlparse(url)
    protocol = parsed.scheme or "http"
    host = parsed.hostname or "localhost"
    port = parsed.port or (443 if protocol == "https" else 8108)

    return typesense.Client({
        "nodes": [{
            "host": host,
            "port": str(port),
            "protocol": protocol
        }],
        "api_key": api_key,
        "connection_timeout_seconds": 5
    })


def init_typesense_schema(client: Optional[typesense.Client] = None) -> bool:
    """Ensure that the listings collection exists in Typesense with the required schema."""
    if client is None:
        client = get_typesense_client()
    try:
        collections = client.collections.retrieve()
        existing_names = [c["name"] for c in collections]
        if LISTINGS_COLLECTION not in existing_names:
            logger.info("Creating Typesense collection: %s", LISTINGS_COLLECTION)
            client.collections.create(LISTINGS_SCHEMA)
            logger.info("Successfully created collection: %s", LISTINGS_COLLECTION)
        else:
            logger.info("Typesense collection %s already exists.", LISTINGS_COLLECTION)
        return True
    except Exception as e:
        logger.error("Failed to initialize Typesense schema: %s", e)
        return False


def upsert_listing(doc: Dict[str, Any], client: Optional[typesense.Client] = None) -> bool:
    """Index or update a single listing document in Typesense."""
    if client is None:
        client = get_typesense_client()
    try:
        client.collections[LISTINGS_COLLECTION].documents.upsert(doc)
        return True
    except Exception as e:
        logger.error("Error upserting listing to Typesense: %s", e)
        return False


def upsert_listings_batch(docs: List[Dict[str, Any]], client: Optional[typesense.Client] = None) -> Dict[str, Any]:
    """Batch upsert multiple listing documents into Typesense."""
    if not docs:
        return {"success": 0, "failed": 0}
    if client is None:
        client = get_typesense_client()
    try:
        results = client.collections[LISTINGS_COLLECTION].documents.import_(docs, {"action": "upsert"})
        success_count = sum(1 for r in results if r.get("success", False))
        failed_count = len(results) - success_count
        return {"success": success_count, "failed": failed_count, "results": results}
    except Exception as e:
        logger.error("Error batch upserting listings to Typesense: %s", e)
        return {"success": 0, "failed": len(docs), "error": str(e)}


def delete_listing(store_id: str, product_id: str, client: Optional[typesense.Client] = None) -> bool:
    """Delete a listing from Typesense collection."""
    if client is None:
        client = get_typesense_client()
    doc_id = f"{store_id}_{product_id}"
    try:
        client.collections[LISTINGS_COLLECTION].documents[doc_id].delete()
        return True
    except Exception as e:
        logger.debug("Failed or document not found deleting from Typesense: %s", e)
        return False


def search_typesense_listings(search_params: Dict[str, Any], client: Optional[typesense.Client] = None) -> Dict[str, Any]:
    """Execute a search query against Typesense listings collection using multi_search for safe payload handling."""
    if client is None:
        client = get_typesense_client()
    params = dict(search_params)
    params["collection"] = LISTINGS_COLLECTION
    try:
        multi_res = client.multi_search.perform({"searches": [params]})
        if multi_res and "results" in multi_res and len(multi_res["results"]) > 0:
            return multi_res["results"][0]
    except Exception as e:
        logger.error("Error executing Typesense search: %s", e)
    return {"found": 0, "hits": [], "facet_counts": []}


def sync_listing_to_typesense(conn, store_id: str, product_id: str, client: Optional[typesense.Client] = None) -> bool:
    """Read listing and multilingual tags from PostgreSQL and upsert into Typesense."""
    import time
    try:
        with conn.cursor() as cur:
            cur.execute("""
                SELECT 
                    ls.store_id, ls.product_id, ls.tenant_id, ls.store_slug, ls.store_name,
                    ls.store_lat, ls.store_lng, ls.store_status, ls.product_name, ls.brand,
                    ls.category_id, ls.category_name, ls.image_url, ls.price_paise, ls.mrp_paise,
                    ls.availability, ls.available_qty, ls.visible, ls.unit, ls.price_unit_qty,
                    p.description,
                    COALESCE(t.tags_hi, '{}') AS tags_hi,
                    COALESCE(t.tags_hinglish, '{}') AS tags_hinglish,
                    COALESCE(t.tags_ta, '{}') AS tags_ta,
                    COALESCE(t.tags_te, '{}') AS tags_te,
                    COALESCE(t.tags_mr, '{}') AS tags_mr,
                    COALESCE(t.tags_bn, '{}') AS tags_bn,
                    COALESCE(t.tags_gu, '{}') AS tags_gu,
                    COALESCE(t.tags_kn, '{}') AS tags_kn,
                    COALESCE(t.intent_keywords, '{}') AS intent_keywords
                FROM market.listing_search ls
                LEFT JOIN catalog.products p ON p.id = ls.product_id
                LEFT JOIN catalog.product_multilingual_tags t ON t.product_id = ls.product_id
                WHERE ls.store_id = %s AND ls.product_id = %s;
            """, (store_id, product_id))
            row = cur.fetchone()
            if not row:
                return False

            loc = None
            if row["store_lat"] is not None and row["store_lng"] is not None:
                loc = [float(row["store_lat"]), float(row["store_lng"])]

            from cartpilot_common.ai_search import generate_embedding
            emb_text = f"{row['product_name']} {row['brand'] or ''} {row['category_name']} {' '.join(row['tags_hinglish'][:4])} {' '.join(row['intent_keywords'][:4])}"
            emb = generate_embedding(emb_text)

            from cartpilot_common.recipes import get_recipe_intent_keywords_for_product
            recipe_intents = get_recipe_intent_keywords_for_product(row["product_name"], row.get("category_name") or "")
            all_intents = list(dict.fromkeys(list(row["intent_keywords"]) + recipe_intents))

            doc = {
                "id": f"{store_id}_{product_id}",
                "product_id": product_id,
                "store_id": store_id,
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
                "tags_hi": list(row["tags_hi"]),
                "tags_hinglish": list(row["tags_hinglish"]),
                "tags_ta": list(row["tags_ta"]),
                "tags_te": list(row["tags_te"]),
                "tags_mr": list(row["tags_mr"]),
                "tags_bn": list(row["tags_bn"]),
                "tags_gu": list(row["tags_gu"]),
                "tags_kn": list(row["tags_kn"]),
                "intent_keywords": all_intents,
                "updated_at": int(time.time()),
            }
            if emb:
                doc["embedding"] = emb

            return upsert_listing(doc, client)
    except Exception as e:
        logger.error("Error syncing listing to Typesense: %s", e)
        return False



