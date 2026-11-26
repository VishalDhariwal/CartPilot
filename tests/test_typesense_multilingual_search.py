"""
Test Suite for Typesense Multilingual & Fuzzy Search in CartPilot.
Verifies local AI embedding generation (BGE-M3), Qwen tag extraction,
and Typesense hybrid query execution across regional scripts and colloquial queries.
"""

import pytest
from cartpilot_common.typesense_client import (
    get_typesense_client,
    LISTINGS_COLLECTION,
    search_typesense_listings
)
from cartpilot_common.ai_search import generate_embedding, extract_multilingual_tags


def test_typesense_connectivity():
    """Verify Typesense is responsive and listings collection exists."""
    client = get_typesense_client()
    collections = client.collections.retrieve()
    names = [c["name"] for c in collections]
    assert LISTINGS_COLLECTION in names, f"{LISTINGS_COLLECTION} not found in {names}"


def test_bgem3_dense_embedding():
    """Verify BGE-M3 generates a 1024-dimensional float vector."""
    emb = generate_embedding("Amul Gold Full Cream Milk 1 L")
    assert isinstance(emb, list)
    assert len(emb) == 1024
    assert all(isinstance(x, float) for x in emb[:10])


def test_hindi_script_search():
    """Verify searching with native Devanagari Hindi script returns relevant products."""
    client = get_typesense_client()
    search_params = {
        "q": "दूध",
        "query_by": "product_name,tags_hi,tags_hinglish",
        "per_page": 5,
    }
    res = search_typesense_listings(search_params, client)
    hits = res.get("hits", [])
    assert len(hits) > 0, "Expected at least 1 hit for Hindi 'दूध'"
    hit_names = [h["document"]["product_name"].lower() for h in hits]
    assert any("milk" in name or "doodh" in name for name in hit_names), f"Unexpected hits: {hit_names}"


def test_tamil_script_search():
    """Verify searching with Tamil script returns relevant items."""
    client = get_typesense_client()
    search_params = {
        "q": "பால்",
        "query_by": "product_name,tags_ta,tags_hinglish",
        "per_page": 5,
    }
    res = search_typesense_listings(search_params, client)
    hits = res.get("hits", [])
    assert len(hits) > 0, "Expected at least 1 hit for Tamil 'பால்'"


def test_fuzzy_typo_search():
    """Verify typo tolerance matches 'biskut' to Biscuits."""
    client = get_typesense_client()
    search_params = {
        "q": "biskut",
        "query_by": "product_name,tags_hinglish",
        "num_typos": "2",
        "per_page": 5,
    }
    res = search_typesense_listings(search_params, client)
    hits = res.get("hits", [])
    assert len(hits) > 0, "Expected at least 1 hit for typo 'biskut'"
    hit_categories = [h["document"].get("category_name", "").lower() for h in hits]
    assert any("biscuit" in cat or "cookie" in cat for cat in hit_categories), f"Unexpected categories: {hit_categories}"


def test_intent_semantic_search():
    """Verify intent search 'macchar kha gaye re baba' matches mosquito repellent."""
    client = get_typesense_client()
    query = "macchar kha gaye re baba"
    emb = generate_embedding(query)
    search_params = {
        "q": query,
        "query_by": "product_name,intent_keywords,tags_hinglish,tags_hi",
        "per_page": 5,
    }
    if emb:
        search_params["vector_query"] = f"embedding:([{','.join(map(str, emb))}], k:10, alpha:0.6)"

    res = search_typesense_listings(search_params, client)
    hits = res.get("hits", [])
    assert len(hits) > 0, "Expected at least 1 hit for mosquito intent query"
    hit_names = [h["document"]["product_name"].lower() for h in hits]
    assert any("all out" in name or "good knight" in name or "repellent" in name for name in hit_names), f"Unexpected hits: {hit_names}"

