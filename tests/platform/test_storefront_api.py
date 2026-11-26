import pytest
from fastapi.testclient import TestClient

from services.legacy.app.main import app
from cartpilot_common.marketplace.assistant import AssistantChatRequest, process_assistant_chat
from cartpilot_common.db import transaction

client = TestClient(app)


def test_marketplace_categories():
    response = client.get("/api/market/categories")
    assert response.status_code == 200
    data = response.json()
    assert "categories" in data
    assert "count" in data
    assert isinstance(data["categories"], list)
    if data["categories"]:
        first = data["categories"][0]
        assert "id" in first
        assert "name" in first
        assert "product_count" in first
        assert first["product_count"] > 0


def test_marketplace_autocomplete_suggestions():
    # Min length is 2
    res_short = client.get("/api/market/suggest?q=a")
    assert res_short.status_code == 422  # validation error

    res = client.get("/api/market/suggest?q=milk")
    assert res.status_code == 200
    data = res.json()
    assert "suggestions" in data
    assert isinstance(data["suggestions"], list)


def test_marketplace_search_facets_and_sorting():
    res = client.get("/api/market/search?page=1&page_size=10&sort=price_asc")
    assert res.status_code == 200
    data = response = res.json()
    assert "items" in data
    assert "facets" in data
    assert "brands" in data["facets"]
    assert "categories" in data["facets"]
    assert "price" in data["facets"]

    # Invariant: Never leak on_hand, cost_paise, or available_qty
    for item in data["items"]:
        assert "on_hand" not in item
        assert "cost_paise" not in item
        assert "available_qty" not in item
        for offer in item.get("offers", []):
            assert "on_hand" not in offer
            assert "cost_paise" not in offer
            assert "available_qty" not in offer


def test_assistant_chat_checkout_intent():
    # Checkout intent should immediately redirect to review cart without LLM
    req = AssistantChatRequest(message="I want to checkout now")
    res = process_assistant_chat(req, client_ip="127.0.0.1")
    assert "cart" in res["reply"].lower()
    assert len(res["blocks"]) > 0
    assert res["blocks"][0]["type"] == "choices"


def test_assistant_chat_db_verification_and_fallback():
    # When asking for items, response must only have DB-verified items or safe fallback
    req = AssistantChatRequest(message="breakfast milk and bread")
    res = process_assistant_chat(req, client_ip="127.0.0.1")
    assert "reply" in res
    assert "blocks" in res

    # If any basket is produced, verify single store
    for b in res["blocks"]:
        if b["type"] == "basket":
            assert "store_slug" in b
            assert "subtotal_paise" in b
            assert b["subtotal_paise"] >= 0
            for line in b["lines"]:
                assert "product" in line
                assert "qty" in line
                assert line["product"]["store_slug"] == b["store_slug"]
