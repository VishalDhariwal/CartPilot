from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import pytest

from cartpilot_common.db import transaction
from cartpilot_common.errors import InsufficientStockError
from cartpilot_common.ids import new_id
from services.inventory.app.service import record_movement, reserve_items


def test_deadlock_safety_concurrent_reservations(test_db_url):
    """
    Test 3: Deadlock safety
    Orders reserving [A, B] and [B, A] concurrently in opposite orders.
    Sorting product_ids before locking ensures consistent lock ordering,
    eliminating 40P01 deadlock errors completely across 50 iterations.
    """
    tenant_id = new_id("ten")
    store_id = new_id("sto")
    pa = "prd_item_aaa"
    pb = "prd_item_bbb"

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

            for p_id in [pa, pb]:
                cur.execute(
                    """
                    INSERT INTO products (id, name, category_id, unit, status, normalized_key)
                    VALUES (%s, %s, 'cat_grocery', 'piece', 'verified', %s);
                    """,
                    (p_id, p_id, f"norm-{p_id}"),
                )
                cur.execute(
                    """
                    INSERT INTO store_products (tenant_id, store_id, product_id, price_paise, listed, active, online_buffer)
                    VALUES (%s, %s, %s, 5000, true, true, 0);
                    """,
                    (tenant_id, store_id, p_id),
                )

        # Stock both items with 500 units
        record_movement(conn, tenant_id=tenant_id, store_id=store_id, product_id=pa, qty_delta=500, type="OPENING", idempotency_key=f"op:{pa}", actor_type="system")
        record_movement(conn, tenant_id=tenant_id, store_id=store_id, product_id=pb, qty_delta=500, type="OPENING", idempotency_key=f"op:{pb}", actor_type="system")

    errors = []

    def run_opposite_order(iteration: int):
        oid = f"ord_deadlock_{iteration}"
        # Alternate request order: iteration % 2 == 0 passes [A, B], else [B, A]
        items = [(pa, 1), (pb, 1)] if iteration % 2 == 0 else [(pb, 1), (pa, 1)]
        try:
            with transaction(tenant_id=tenant_id) as conn:
                reserve_items(
                    conn,
                    tenant_id=tenant_id,
                    store_id=store_id,
                    order_id=oid,
                    items=items,
                    ttl=timedelta(minutes=10),
                )
        except Exception as e:
            errors.append(str(e))

    with ThreadPoolExecutor(max_workers=8) as executor:
        list(executor.map(run_opposite_order, range(50)))

    # Assert no deadlocks occurred
    deadlock_errors = [e for e in errors if "deadlock" in e.lower()]
    assert not deadlock_errors, f"Deadlock errors encountered: {deadlock_errors}"
