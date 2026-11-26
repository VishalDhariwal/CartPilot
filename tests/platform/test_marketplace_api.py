import pytest

from cartpilot_common.db import transaction
from cartpilot_common.ids import new_id
from cartpilot_common.marketplace.search import (
    haversine_distance_km,
    list_nearby_stores,
    get_store_profile_by_slug,
    search_marketplace,
    get_product_details,
    get_store_substitutes,
)
from cartpilot_common.marketplace.listing_index import refresh_listing
from services.inventory.app.service import record_movement


def setup_marketplace_store(conn, store_status: str = "live", listed: bool = True):
    tenant_id = new_id("ten")
    store_id = new_id("sto")
    product_id = new_id("prd")
    slug = f"store-{store_id}"

    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO tenants (id, name, legal_name, status) VALUES (%s, 'Retail Ten', 'Retail Ltd', 'active');",
            (tenant_id,),
        )
        cur.execute(
            """
            INSERT INTO stores (
                id, tenant_id, slug, name, phone, address_line, city, state, pincode,
                lat, lng, status, settings
            )
            VALUES (%s, %s, %s, 'Indiranagar Mart', '+919876540001', '100ft Road', 'Bengaluru', 'Karnataka', '560038',
                    12.9784, 77.6408, %s, '{"operating_hours":{"is_open_today":true},"fulfillment_modes":["pickup","delivery"]}');
            """,
            (store_id, tenant_id, slug, store_status),
        )
        cur.execute(
            "INSERT INTO store_chain_heads (store_id, tenant_id, last_hash) VALUES (%s, %s, %s);",
            (store_id, tenant_id, "0" * 64),
        )
        cur.execute(
            """
            INSERT INTO products (id, name, brand, category_id, unit, pack_size, status, normalized_key)
            VALUES (%s, 'Basmati Rice 5kg', 'India Gate', 'cat_grocery', 'piece', 5000, 'verified', 'india gate|basmati rice 5kg|5000|piece');
            """,
            (product_id,),
        )
        cur.execute(
            """
            INSERT INTO store_products (
                tenant_id, store_id, product_id, price_paise, online_price_paise, cost_paise,
                listed, active, online_buffer
            )
            VALUES (%s, %s, %s, 65000, 62000, 50000, %s, true, 2);
            """,
            (tenant_id, store_id, product_id, listed),
        )

    # Initial stock: 10 units
    record_movement(
        conn,
        tenant_id=tenant_id,
        store_id=store_id,
        product_id=product_id,
        qty_delta=10,
        type="OPENING",
        idempotency_key=f"init:{product_id}",
        actor_type="user",
    )

    # Refresh listing_search read model
    refresh_listing(conn, store_id=store_id, product_id=product_id)

    return tenant_id, store_id, product_id, slug


def test_public_search_never_leaks_stock_or_cost(test_db_url):
    """
    Test 13 / Invariant I6: Public marketplace search never exposes available_qty,
    cost_paise, or on_hand to customers.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id, product_id, slug = setup_marketplace_store(conn, store_status="live", listed=True)

        res = search_marketplace(conn, q="Basmati", store_slug=slug)
        assert res["count"] >= 1
        item = res["items"][0]

        # Invariant checks: sensitive merchant fields MUST NOT exist in public payload
        assert "cost_paise" not in item
        assert "on_hand" not in item
        assert "available_qty" not in item

        # Allowed public fields
        assert "price_paise" in item
        assert "availability" in item
        assert item["availability"] == "in_stock"
        assert item["price_paise"] == 62000 # online_price_paise preferred


def test_unlisted_and_non_live_stores_excluded(test_db_url):
    """
    Test 13: Items from paused or draft stores, or items with listed=false,
    are completely excluded from marketplace search results.
    """
    with transaction(bypass_rls=True) as conn:
        # 1. Draft store item
        _, _, prod_draft, slug_draft = setup_marketplace_store(conn, store_status="draft", listed=True)
        res_draft = search_marketplace(conn, store_slug=slug_draft)
        assert res_draft["count"] == 0

        # 2. Unlisted item in live store
        _, _, prod_unlisted, slug_unlisted = setup_marketplace_store(conn, store_status="live", listed=False)
        res_unlisted = search_marketplace(conn, store_slug=slug_unlisted)
        assert res_unlisted["count"] == 0


def test_haversine_and_nearby_stores_listing(test_db_url):
    """
    Test distance sorting from customer coordinates to live stores.
    """
    with transaction(bypass_rls=True) as conn:
        _, store_id, _, slug = setup_marketplace_store(conn, store_status="live", listed=True)

        # Customer in Indiranagar near store (12.9780, 77.6400)
        stores = list_nearby_stores(conn, lat=12.9780, lng=77.6400, radius_km=10.0)
        assert len(stores) >= 1
        matched = [s for s in stores if s["id"] == store_id]
        assert len(matched) == 1
        assert matched[0]["distance_km"] < 1.0
        assert matched[0]["is_open"] is True


def test_product_substitutes(test_db_url):
    """
    Test finding substitute products in the same category within the same store.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id, product_1, slug = setup_marketplace_store(conn, store_status="live", listed=True)

        # Insert a second rice product in same store & category
        product_2 = new_id("prd")
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO products (id, name, brand, category_id, unit, pack_size, status, normalized_key)
                VALUES (%s, 'Sona Masoori Rice 5kg', 'Daawat', 'cat_grocery', 'piece', 5000, 'verified', 'daawat|sona masoori|5000|piece');
                """,
                (product_2,),
            )
            cur.execute(
                """
                INSERT INTO store_products (tenant_id, store_id, product_id, price_paise, listed, active)
                VALUES (%s, %s, %s, 42000, true, true);
                """,
                (tenant_id, store_id, product_2),
            )

        record_movement(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            product_id=product_2,
            qty_delta=15,
            type="OPENING",
            idempotency_key=f"init:{product_2}",
            actor_type="user",
        )
        refresh_listing(conn, store_id=store_id, product_id=product_2)

        subs = get_store_substitutes(conn, product_id=product_1, store_slug=slug)
        assert len(subs) >= 1
        assert subs[0]["product_id"] == product_2
