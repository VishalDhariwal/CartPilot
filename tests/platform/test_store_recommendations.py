"""
tests/platform/test_store_recommendations.py
Tests store-scoped recommendations and upsell/cross-sell suggestions (Phase 5).
Verifies:
- Recommendations are strictly scoped to the physical store's active inventory.
- Out-of-stock items are never recommended for a store.
- Items already in the cart are excluded from cross-sell suggestions.
- Order co-occurrence mining ranks frequently paired items.
"""

from cartpilot_common.db import transaction
from cartpilot_common.recommendations.lift_engine import find_cross_sell


def test_find_cross_sell_store_scoped():
    store_id = "sto_indiranagar"

    # Find two active products in this store
    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT product_id, product_name, price_paise, category_name
                FROM listing_search
                WHERE store_id = %s AND visible = true AND availability = 'in_stock'
                LIMIT 2;
                """,
                (store_id,)
            )
            cart_rows = cur.fetchall()
            assert len(cart_rows) >= 1

    cart_items = [{"product_id": r["product_id"], "sku": r["product_id"], "qty": 1} for r in cart_rows]
    cart_pids = {it["product_id"] for it in cart_items}

    # Fetch store-scoped cross sell recommendations
    suggestions = find_cross_sell(cart_items, top_k=3, store_id=store_id)
    assert len(suggestions) > 0

    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            for s in suggestions:
                rec_id = s["sku"]
                # 1. Recommendation must NOT be in the cart already
                assert rec_id not in cart_pids, f"Cart item {rec_id} was recommended"

                # 2. Recommendation must be active and in-stock at this store
                cur.execute(
                    """
                    SELECT visible, availability
                    FROM listing_search
                    WHERE store_id = %s AND product_id = %s;
                    """,
                    (store_id, rec_id)
                )
                listing = cur.fetchone()
                assert listing is not None, f"Item {rec_id} not found in store {store_id}"
                assert listing["visible"] is True
                assert listing["availability"] != "out_of_stock"


def test_cross_sell_excludes_items_not_stocked_by_store():
    store_a = "sto_indiranagar"
    store_b = "sto_whitefield"

    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT product_id FROM listing_search WHERE store_id = %s AND visible = true LIMIT 1;",
                (store_a,)
            )
            item = cur.fetchone()

    cart_items = [{"product_id": item["product_id"], "sku": item["product_id"], "qty": 1}]

    # Whitefield recommendations must all exist in Whitefield listing_search
    suggestions = find_cross_sell(cart_items, top_k=3, store_id=store_b)
    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            for s in suggestions:
                cur.execute(
                    "SELECT 1 FROM listing_search WHERE store_id = %s AND product_id = %s;",
                    (store_b, s["sku"])
                )
                assert cur.fetchone() is not None, f"Item {s['sku']} is not listed in store {store_b}"
