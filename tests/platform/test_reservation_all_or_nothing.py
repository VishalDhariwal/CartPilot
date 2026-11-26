from datetime import timedelta
import pytest

from cartpilot_common.db import transaction
from cartpilot_common.errors import InsufficientStockError
from cartpilot_common.ids import new_id
from services.inventory.app.service import record_movement, reserve_items


def test_reservation_all_or_nothing(test_db_url):
    """
    Test 2: All-or-nothing reservation
    A 3-item order where item 1 and 2 have plenty of stock, but item 3 is short.
    Ensures transaction rollback leaves items 1 and 2 completely unreserved.
    """
    tenant_id = new_id("ten")
    store_id = new_id("sto")
    p1 = new_id("prd")
    p2 = new_id("prd")
    p3 = new_id("prd")

    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            cur.execute("INSERT INTO tenants (id, name, legal_name, status) VALUES (%s, 'T', 'T', 'active');", (tenant_id,))
            cur.execute(
                """
                INSERT INTO stores (id, tenant_id, slug, name, phone, address_line, city, state, pincode, status, settings)
                VALUES (%s, %s, %s, 'Store', '+919999900000', 'Road', 'City', 'State', '100001', 'live', '{"default_online_buffer": 0}');
                """,
                (store_id, tenant_id, f"store-{store_id}"),
            )
            cur.execute("INSERT INTO store_chain_heads (store_id, tenant_id, last_hash) VALUES (%s, %s, %s);", (store_id, tenant_id, "0" * 64))

            for p_id, name in [(p1, "Item 1"), (p2, "Item 2"), (p3, "Item 3")]:
                cur.execute(
                    """
                    INSERT INTO products (id, name, category_id, unit, status, normalized_key)
                    VALUES (%s, %s, 'cat_grocery', 'piece', 'verified', %s);
                    """,
                    (p_id, name, f"norm-{p_id}"),
                )
                cur.execute(
                    """
                    INSERT INTO store_products (tenant_id, store_id, product_id, price_paise, listed, active, online_buffer)
                    VALUES (%s, %s, %s, 5000, true, true, 0);
                    """,
                    (tenant_id, store_id, p_id),
                )

        # Give item 1: 10 units, item 2: 10 units, item 3: 0 units
        record_movement(conn, tenant_id=tenant_id, store_id=store_id, product_id=p1, qty_delta=10, type="OPENING", idempotency_key=f"op:{p1}", actor_type="system")
        record_movement(conn, tenant_id=tenant_id, store_id=store_id, product_id=p2, qty_delta=10, type="OPENING", idempotency_key=f"op:{p2}", actor_type="system")

    # Try to reserve 1 of p1, 1 of p2, and 1 of p3
    with pytest.raises(InsufficientStockError) as exc_info:
        with transaction(tenant_id=tenant_id) as conn:
            reserve_items(
                conn,
                tenant_id=tenant_id,
                store_id=store_id,
                order_id="ord_all_or_nothing",
                items=[(p1, 1), (p2, 1), (p3, 1)],
                ttl=timedelta(minutes=15),
            )

    assert p3 in exc_info.value.details["unavailable"]

    # Verify no reservations or stock_levels.reserved changes were made
    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT product_id, on_hand, reserved FROM stock_levels WHERE store_id = %s;", (store_id,))
            levels = {r["product_id"]: r["reserved"] for r in cur.fetchall()}
            assert levels.get(p1, 0) == 0
            assert levels.get(p2, 0) == 0

            cur.execute("SELECT COUNT(*) FROM reservations WHERE store_id = %s;", (store_id,))
            assert cur.fetchone()["count"] == 0
