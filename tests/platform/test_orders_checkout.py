import pytest
from datetime import datetime, timezone

from cartpilot_common.db import transaction
from cartpilot_common.ids import new_id
from services.inventory.app.service import InsufficientStockError, record_movement
from services.orders.app.service import create_customer_order
from cartpilot_common.errors import ConflictError


def setup_checkout_store(conn, initial_stock: int = 10):
    tenant_id = new_id("ten")
    store_id = new_id("sto")
    product_id = new_id("prd")
    customer_id = new_id("cus")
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
            VALUES (%s, %s, %s, 'Koramangala Supermarket', '+919876540002', 'Sony World Signal', 'Bengaluru', 'Karnataka', '560034',
                    12.9352, 77.6245, 'live',
                    '{"operating_hours":{"is_open_today":true},"fulfillment_modes":["pickup","delivery","reserve"],"min_order_paise":10000,"delivery_radius_km":5.0,"delivery_fee_paise":3000}');
            """,
            (store_id, tenant_id, slug),
        )
        cur.execute(
            "INSERT INTO store_chain_heads (store_id, tenant_id, last_hash) VALUES (%s, %s, %s);",
            (store_id, tenant_id, "0" * 64),
        )
        cur.execute(
            "INSERT INTO customers (id, phone, name) VALUES (%s, '+919888877777', 'Kshitij Customer');",
            (customer_id,),
        )
        cur.execute(
            """
            INSERT INTO products (id, name, brand, category_id, unit, pack_size, status, normalized_key)
            VALUES (%s, 'Sunflower Oil 1L', 'Fortune', 'cat_grocery', 'piece', 1000, 'verified', 'fortune|sunflower oil 1l|1000|piece');
            """,
            (product_id,),
        )
        cur.execute(
            """
            INSERT INTO store_products (
                tenant_id, store_id, product_id, price_paise, online_price_paise,
                cost_paise, listed, active, online_buffer
            )
            VALUES (%s, %s, %s, 16000, 15000, 12000, true, true, 2);
            """,
            (tenant_id, store_id, product_id),
        )

    if initial_stock > 0:
        record_movement(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            product_id=product_id,
            qty_delta=initial_stock,
            type="OPENING",
            idempotency_key=f"init:{product_id}",
            actor_type="user",
        )

    return tenant_id, store_id, product_id, customer_id, slug


def test_order_creation_pricing_and_reservation(test_db_url):
    """
    Test placing an order reserves inventory and authoritatively recalculates prices from store_products.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id, product_id, customer_id, slug = setup_checkout_store(conn, initial_stock=10)

        # Place pickup order for 2 units
        # Available is 10 - buffer(2) = 8
        res = create_customer_order(
            conn,
            customer_id=customer_id,
            store_slug=slug,
            fulfillment="pickup",
            items=[{"product_id": product_id, "qty": 2}],
            idempotency_key="order_key_001",
        )

        order = res["order"]
        assert order["status"] == "PENDING_PAYMENT"
        # Unit price should be authoritative online_price_paise (15000), total = 30000
        assert order["subtotal_paise"] == 30000
        assert order["total_paise"] == 30000

        # Verify active reservation in reservations table
        with conn.cursor() as cur:
            cur.execute(
                "SELECT qty, status FROM reservations WHERE order_id = %s;",
                (order["id"],),
            )
            r = cur.fetchone()
            assert r is not None
            assert r["qty"] == 2
            assert r["status"] == "active"

            # Check stock_levels.reserved
            cur.execute(
                "SELECT on_hand, reserved FROM stock_levels WHERE store_id = %s AND product_id = %s;",
                (store_id, product_id),
            )
            sl = cur.fetchone()
            assert sl["on_hand"] == 10
            assert sl["reserved"] == 2


def test_insufficient_stock_aborts_reservation(test_db_url):
    """
    Test 2 & Invariant I3: Attempting to reserve more than available stock
    raises InsufficientStockError and leaves 0 reservations.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id, product_id, customer_id, slug = setup_checkout_store(conn, initial_stock=4)

        # Buffer is 2, on_hand is 4 -> available is 2
        # Trying to order 3 units must fail with InsufficientStockError
        with pytest.raises(InsufficientStockError):
            create_customer_order(
                conn,
                customer_id=customer_id,
                store_slug=slug,
                fulfillment="pickup",
                items=[{"product_id": product_id, "qty": 3}],
                idempotency_key="order_fail_002",
            )

        # Ensure no reservations were created
        with conn.cursor() as cur:
            cur.execute(
                "SELECT reserved FROM stock_levels WHERE store_id = %s AND product_id = %s;",
                (store_id, product_id),
            )
            sl = cur.fetchone()
            assert sl["reserved"] == 0


def test_order_idempotency_returns_same_order(test_db_url):
    """
    Test 4 / Invariant I5: Posting identical (customer_id, idempotency_key)
    returns the original order without creating duplicate reservations.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id, product_id, customer_id, slug = setup_checkout_store(conn, initial_stock=10)

        res1 = create_customer_order(
            conn,
            customer_id=customer_id,
            store_slug=slug,
            fulfillment="pickup",
            items=[{"product_id": product_id, "qty": 1}],
            idempotency_key="idemp_key_999",
        )
        order_id_1 = res1["order"]["id"]

        res2 = create_customer_order(
            conn,
            customer_id=customer_id,
            store_slug=slug,
            fulfillment="pickup",
            items=[{"product_id": product_id, "qty": 1}],
            idempotency_key="idemp_key_999",
        )
        order_id_2 = res2["order"]["id"]

        assert order_id_1 == order_id_2
        assert res2["idempotent"] is True

        # Only 1 reservation was created
        with conn.cursor() as cur:
            cur.execute(
                "SELECT count(*) as count FROM reservations WHERE order_id = %s;",
                (order_id_1,),
            )
            assert cur.fetchone()["count"] == 1


def test_delivery_radius_check(test_db_url):
    """
    Test that delivery order outside store delivery radius is rejected.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id, product_id, customer_id, slug = setup_checkout_store(conn, initial_stock=10)

        # Far away address (e.g. 20 km away in Whitefield: 12.9698, 77.7500)
        far_address = {"lat": 12.9698, "lng": 77.7500, "address": "Whitefield ITPL"}

        with pytest.raises(ConflictError) as exc_info:
            create_customer_order(
                conn,
                customer_id=customer_id,
                store_slug=slug,
                fulfillment="delivery",
                items=[{"product_id": product_id, "qty": 1}],
                delivery_address=far_address,
                idempotency_key="order_delivery_far",
            )
        assert "exceeding store delivery radius" in str(exc_info.value)
