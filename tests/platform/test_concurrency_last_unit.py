from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import pytest

from cartpilot_common.db import transaction
from cartpilot_common.errors import InsufficientStockError
from cartpilot_common.ids import new_id
from services.inventory.app.service import record_movement, reserve_items


def test_concurrency_on_last_unit(test_db_url):
    """
    Test 1: Concurrency on the last unit
    on_hand = 1, buffer = 0.
    20 concurrent threads call reserve_items for qty 1 at the exact same moment.
    Postgres row locking guarantees:
    - Exactly 1 thread succeeds
    - 19 threads raise InsufficientStockError
    - stock_levels.reserved == 1
    """
    tenant_id = new_id("ten")
    store_id = new_id("sto")
    product_id = new_id("prd")

    # Setup isolated tenant, store, product, and stock row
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
                VALUES (%s, 'Rare Item', 'cat_grocery', 'piece', 'verified', 'rare-item');
                """,
                (product_id,),
            )
            cur.execute(
                """
                INSERT INTO store_products (tenant_id, store_id, product_id, price_paise, listed, active, online_buffer)
                VALUES (%s, %s, %s, 10000, true, true, 0);
                """,
                (tenant_id, store_id, product_id),
            )

        # Set on_hand = 1 via inventory service
        record_movement(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            product_id=product_id,
            qty_delta=1,
            type="OPENING",
            idempotency_key=f"init:{product_id}",
            actor_type="system",
        )

    success_count = 0
    failure_count = 0

    def attempt_reservation(thread_idx: int):
        order_id = f"ord_concurrent_{thread_idx}"
        try:
            with transaction(tenant_id=tenant_id) as conn:
                reserve_items(
                    conn,
                    tenant_id=tenant_id,
                    store_id=store_id,
                    order_id=order_id,
                    items=[(product_id, 1)],
                    ttl=timedelta(minutes=15),
                )
            return True
        except InsufficientStockError:
            return False

    with ThreadPoolExecutor(max_workers=20) as executor:
        results = list(executor.map(attempt_reservation, range(20)))

    successes = sum(1 for r in results if r)
    failures = sum(1 for r in results if not r)

    assert successes == 1, f"Expected exactly 1 successful reservation, got {successes}"
    assert failures == 19, f"Expected exactly 19 failed reservations, got {failures}"

    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT on_hand, reserved FROM stock_levels WHERE store_id = %s AND product_id = %s;", (store_id, product_id))
            row = cur.fetchone()
            assert row["on_hand"] == 1
            assert row["reserved"] == 1
