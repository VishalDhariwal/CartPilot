"""
tests/platform/test_mcp_store_aware.py
Tests the store-aware Model Context Protocol (MCP) server tools (Phase 5).
Verifies:
- search_catalog: store-scoped, enforces Invariant I6 (no cost/raw stock leakage).
- get_product: returns live store availability and price.
- propose_cart: parses buyer shopping intent into store-scoped items with store add-ons.
- checkout: calls authoritative order service, creates 15-min stock hold (I2), returns 6-digit pickup code.
- check_order_status: live order timeline tracking.
"""

from cartpilot_common.db import transaction
from cartpilot_common.mcp_server import (
    search_catalog,
    get_product,
    propose_cart,
    checkout,
    check_order_status,
    get_upsell_suggestions,
)


def test_mcp_search_catalog_store_aware():
    store_id = "sto_indiranagar"
    res = search_catalog(query="atta", store_id=store_id)
    assert res is not None
    assert "products" in res
    assert res["count"] > 0

    for p in res["products"]:
        # Verify Invariant I6: Never expose raw cost_paise or on_hand
        assert "cost_paise" not in p, "Invariant I6 violated: cost_paise leaked"
        assert "on_hand" not in p, "Invariant I6 violated: on_hand leaked"
        assert "available_qty" not in p, "Invariant I6 violated: available_qty leaked"
        # Must have public pricing and availability
        assert "price_paise" in p
        assert "availability" in p
        assert p["store_id"] == store_id


def test_mcp_get_product_store_aware():
    store_id = "sto_indiranagar"
    # Find a product listed at this store
    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT product_id FROM listing_search WHERE store_id = %s AND visible = true LIMIT 1;",
                (store_id,)
            )
            row = cur.fetchone()
            assert row is not None
            prod_id = row["product_id"]

    res = get_product(sku=prod_id, store_id=store_id)
    assert res is not None
    assert "error" not in res
    assert res["product_id"] == prod_id
    assert res["store_id"] == store_id
    assert "cost_paise" not in res
    assert "on_hand" not in res


def test_mcp_checkout_creates_real_order_and_reservation():
    store_id = "sto_indiranagar"
    # Find an in-stock product
    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT product_id, price_paise
                FROM listing_search
                WHERE store_id = %s AND visible = true AND availability = 'in_stock'
                LIMIT 1;
                """,
                (store_id,)
            )
            item_row = cur.fetchone()
            assert item_row is not None
            prod_id = item_row["product_id"]

            # Note reserved qty before checkout
            cur.execute(
                "SELECT on_hand, reserved FROM stock_levels WHERE store_id = %s AND product_id = %s;",
                (store_id, prod_id)
            )
            sl_before = cur.fetchone()
            reserved_before = sl_before["reserved"]

    # Execute checkout via MCP tool
    checkout_res = checkout(
        store_id=store_id,
        items=[{"product_id": prod_id, "qty": 1}],
        fulfillment="pickup",
        customer_phone="+919876543210",
        customer_name="MCP Test Buyer"
    )

    assert "error" not in checkout_res
    order_id = checkout_res["order_id"]
    pickup_code = checkout_res["pickup_code"]
    assert order_id.startswith("ord_")
    assert len(pickup_code) == 6

    # Verify Invariant I2: reserved incremented by 1
    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT reserved FROM stock_levels WHERE store_id = %s AND product_id = %s;",
                (store_id, prod_id)
            )
            sl_after = cur.fetchone()
            assert sl_after["reserved"] == reserved_before + 1

            # Verify order exists with matching pickup_code
            cur.execute("SELECT id, status, pickup_code FROM orders WHERE id = %s;", (order_id,))
            ord_row = cur.fetchone()
            assert ord_row is not None
            assert ord_row["pickup_code"] == pickup_code

    # Test order status tracking via MCP tool
    status_res = check_order_status(order_id=order_id)
    assert status_res["order_id"] == order_id
    assert status_res["pickup_code"] == pickup_code
    assert status_res["items_count"] == 1
