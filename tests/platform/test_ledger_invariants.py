from datetime import timedelta
import random
import pytest

from cartpilot_common.db import transaction
from cartpilot_common.errors import InsufficientStockError
from cartpilot_common.ids import new_id
from services.inventory.app.reconcile import run_store_reconciliation
from services.inventory.app.service import (
    adjust_to_count,
    convert_reservations,
    record_movement,
    release_reservations,
    reserve_items,
)


def test_ledger_invariants_500_operations(test_db_url):
    """
    Test 5: Ledger Invariants (I1, I2, I8)
    A random sequence of 500 mixed operations across multiple products:
    - OPENING
    - RECEIPT
    - SALE_POS
    - reserve_items
    - convert_reservations
    - release_reservations
    - adjust_to_count
    Leaves I1 (on_hand == sum(deltas)), I2 (reserved == sum(active)), and I8 (hash chain) 100% verified.
    """
    random.seed(1337)
    tenant_id = new_id("ten")
    store_id = new_id("sto")

    products = [f"prd_inv_test_{i}" for i in range(5)]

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

            for p_id in products:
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
                    VALUES (%s, %s, %s, 1000, true, true, 0);
                    """,
                    (tenant_id, store_id, p_id),
                )

        # Initial opening
        for p_id in products:
            record_movement(
                conn,
                tenant_id=tenant_id,
                store_id=store_id,
                product_id=p_id,
                qty_delta=100,
                type="OPENING",
                idempotency_key=f"op:{p_id}",
                actor_type="system",
            )

    active_orders = []

    # Run 500 random operations
    for op_idx in range(500):
        action = random.choice(["receipt", "pos_sale", "reserve", "convert", "release", "count"])
        p_id = random.choice(products)

        with transaction(tenant_id=tenant_id) as conn:
            if action == "receipt":
                record_movement(
                    conn,
                    tenant_id=tenant_id,
                    store_id=store_id,
                    product_id=p_id,
                    qty_delta=random.randint(5, 20),
                    type="RECEIPT",
                    idempotency_key=f"receipt:{op_idx}:{p_id}",
                    actor_type="user",
                )

            elif action == "pos_sale":
                record_movement(
                    conn,
                    tenant_id=tenant_id,
                    store_id=store_id,
                    product_id=p_id,
                    qty_delta=-random.randint(1, 3),
                    type="SALE_POS",
                    idempotency_key=f"pos:{op_idx}:{p_id}",
                    actor_type="pos",
                    allow_negative=True,
                )

            elif action == "reserve":
                oid = f"ord_inv_{op_idx}"
                try:
                    res = reserve_items(
                        conn,
                        tenant_id=tenant_id,
                        store_id=store_id,
                        order_id=oid,
                        items=[(p_id, 1)],
                        ttl=timedelta(minutes=30),
                    )
                    if res:
                        active_orders.append(oid)
                except InsufficientStockError:
                    pass

            elif action == "convert" and active_orders:
                oid = active_orders.pop(0)
                convert_reservations(conn, order_id=oid)

            elif action == "release" and active_orders:
                oid = active_orders.pop(0)
                release_reservations(conn, order_id=oid)

            elif action == "count":
                counted = random.randint(50, 150)
                adjust_to_count(
                    conn,
                    store_id=store_id,
                    product_id=p_id,
                    counted_qty=counted,
                    actor_type="user",
                    actor_id=None,
                    tenant_id=tenant_id,
                    count_session_id=f"cnt_{op_idx}",
                )

    # Verify reconciliation
    with transaction(tenant_id=tenant_id) as conn:
        rec = run_store_reconciliation(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
        )
        assert rec["ok"] is True, f"Reconciliation discrepancies found: {rec['mismatches']}"
