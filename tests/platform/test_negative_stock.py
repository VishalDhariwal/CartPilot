from datetime import timedelta
import pytest

from cartpilot_common.db import transaction
from cartpilot_common.errors import InsufficientStockError
from cartpilot_common.ids import new_id
from services.inventory.app.service import record_movement, reserve_items


def test_negative_stock_behavior(test_db_url):
    """
    Test 6: Negative Stock (Invariant I4)
    - POS sales allow on_hand to go negative (physical goods left store).
    - When on_hand goes negative, stock.negative is emitted to the outbox.
    - Online reservations in the same state fail with InsufficientStockError.
    """
    tenant_id = new_id("ten")
    store_id = new_id("sto")
    product_id = new_id("prd")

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
                VALUES (%s, 'Test Item', 'cat_grocery', 'piece', 'verified', 'test-item');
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

        # 1. Start with 1 unit on hand
        record_movement(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            product_id=product_id,
            qty_delta=1,
            type="OPENING",
            idempotency_key="op:init",
            actor_type="system",
        )

        # 2. POS sale for 3 units (overselling by 2 physically)
        mov = record_movement(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            product_id=product_id,
            qty_delta=-3,
            type="SALE_POS",
            idempotency_key="pos:sale:001",
            actor_type="pos",
            allow_negative=True,
        )

        with conn.cursor() as cur:
            cur.execute("SELECT on_hand FROM stock_levels WHERE store_id = %s AND product_id = %s;", (store_id, product_id))
            assert cur.fetchone()["on_hand"] == -2

            # Verify stock.negative event was emitted
            cur.execute(
                """
                SELECT COUNT(*) FROM outbox
                WHERE event_type = 'stock.negative' AND aggregate_id = %s;
                """,
                (f"{store_id}:{product_id}",),
            )
            assert cur.fetchone()["count"] >= 1

        # 3. Online reservation attempt in negative state MUST fail
        with pytest.raises(InsufficientStockError):
            reserve_items(
                conn,
                tenant_id=tenant_id,
                store_id=store_id,
                order_id="ord_online_negative_fail",
                items=[(product_id, 1)],
                ttl=timedelta(minutes=10),
            )
