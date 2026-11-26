from datetime import datetime, timedelta, timezone
import pytest

from cartpilot_common.db import transaction
from cartpilot_common.ids import new_id
from services.inventory.app.service import record_movement, reserve_items
from services.workers.reservation_expiry import process_expired_reservations


def test_reservation_expiry_worker(test_db_url):
    """
    Test 7: Reservation Expiry
    Reservations past expires_at are released by process_expired_reservations:
    - stock_levels.reserved decrements back to 0
    - reservations.status transitions to 'expired'
    """
    tenant_id = new_id("ten")
    store_id = new_id("sto")
    product_id = new_id("prd")
    order_id = "ord_expiry_test"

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
            cur.execute(
                """
                INSERT INTO products (id, name, category_id, unit, status, normalized_key)
                VALUES (%s, 'Expiry Item', 'cat_grocery', 'piece', 'verified', 'exp-item');
                """,
                (product_id,),
            )
            cur.execute(
                """
                INSERT INTO store_products (tenant_id, store_id, product_id, price_paise, listed, active, online_buffer)
                VALUES (%s, %s, %s, 1000, true, true, 0);
                """,
                (tenant_id, store_id, product_id),
            )

        # 1. Supply item
        record_movement(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            product_id=product_id,
            qty_delta=10,
            type="OPENING",
            idempotency_key="op:init_exp",
            actor_type="system",
        )

        # 2. Reserve 2 units with a TTL in the past
        reserve_items(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            order_id=order_id,
            items=[(product_id, 2)],
            ttl=timedelta(minutes=15),
        )

        with conn.cursor() as cur:
            # Manually backdate expires_at to simulate time passage
            past_time = datetime.now(timezone.utc) - timedelta(minutes=5)
            cur.execute(
                "UPDATE reservations SET expires_at = %s WHERE order_id = %s;",
                (past_time, order_id),
            )
            cur.execute("SELECT reserved FROM stock_levels WHERE store_id = %s AND product_id = %s;", (store_id, product_id))
            assert cur.fetchone()["reserved"] == 2

    # 3. Trigger worker process
    expired_count = process_expired_reservations(batch_size=10)
    assert expired_count >= 1

    # 4. Verify released state
    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT reserved FROM stock_levels WHERE store_id = %s AND product_id = %s;", (store_id, product_id))
            assert cur.fetchone()["reserved"] == 0

            cur.execute("SELECT status FROM reservations WHERE order_id = %s;", (order_id,))
            assert cur.fetchone()["status"] == "expired"
