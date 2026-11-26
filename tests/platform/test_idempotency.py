import pytest

from cartpilot_common.db import transaction
from cartpilot_common.ids import new_id
from services.inventory.app.service import record_movement


def test_stock_movement_idempotency(test_db_url):
    """
    Test 4: Movement Idempotency (Invariant I5)
    Posting with the same (store_id, idempotency_key) twice:
    - Returns the original movement unchanged
    - Produces only one movement row in stock_movements
    - Does not double-decrement or double-increment stock_levels.on_hand
    """
    tenant_id = new_id("ten")
    store_id = new_id("sto")
    product_id = new_id("prd")

    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            cur.execute("INSERT INTO tenants (id, name, legal_name, status) VALUES (%s, 'T', 'T', 'active');", (tenant_id,))
            cur.execute(
                """
                INSERT INTO stores (id, tenant_id, slug, name, phone, address_line, city, state, pincode, status)
                VALUES (%s, %s, %s, 'Store', '+919999900000', 'Road', 'City', 'State', '100001', 'live');
                """,
                (store_id, tenant_id, f"store-{store_id}"),
            )
            cur.execute("INSERT INTO store_chain_heads (store_id, tenant_id, last_hash) VALUES (%s, %s, %s);", (store_id, tenant_id, "0" * 64))
            cur.execute(
                """
                INSERT INTO products (id, name, category_id, unit, status, normalized_key)
                VALUES (%s, 'Item', 'cat_grocery', 'piece', 'verified', 'item');
                """,
                (product_id,),
            )
            cur.execute(
                """
                INSERT INTO store_products (tenant_id, store_id, product_id, price_paise, listed, active)
                VALUES (%s, %s, %s, 1000, true, true);
                """,
                (tenant_id, store_id, product_id),
            )

        # 1. First execution
        mov1 = record_movement(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            product_id=product_id,
            qty_delta=50,
            type="RECEIPT",
            idempotency_key="receipt:batch:001",
            actor_type="user",
        )

        # 2. Second execution with identical idempotency_key
        mov2 = record_movement(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            product_id=product_id,
            qty_delta=50,
            type="RECEIPT",
            idempotency_key="receipt:batch:001",
            actor_type="user",
        )

        assert mov1["id"] == mov2["id"]
        assert mov1["hash"] == mov2["hash"]

        with conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM stock_movements WHERE store_id = %s;", (store_id,))
            assert cur.fetchone()["count"] == 1

            cur.execute("SELECT on_hand FROM stock_levels WHERE store_id = %s AND product_id = %s;", (store_id, product_id))
            assert cur.fetchone()["on_hand"] == 50
