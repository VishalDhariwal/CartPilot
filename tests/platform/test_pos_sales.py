import pytest

from cartpilot_common.db import transaction
from cartpilot_common.ids import new_id
from services.pos.app.routes import pos_product_lookup, create_pos_sale, PosSaleRequest, PosSaleItemRequest
from cartpilot_common.auth import StoreContext
from services.inventory.app.service import record_movement


def setup_pos_store_and_product(conn, initial_stock: int = 20):
    tenant_id = new_id("ten")
    store_id = new_id("sto")
    product_id = new_id("prd")
    barcode = "8901030000012"

    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO tenants (id, name, legal_name, status) VALUES (%s, 'Kirana Corp', 'Kirana Corp Ltd', 'active');",
            (tenant_id,),
        )
        cur.execute(
            """
            INSERT INTO stores (id, tenant_id, slug, name, phone, address_line, city, state, pincode, status)
            VALUES (%s, %s, %s, 'Koramangala Branch', '+919876500001', '100ft Road', 'Bengaluru', 'Karnataka', '560034', 'live');
            """,
            (store_id, tenant_id, f"store-{store_id}"),
        )
        cur.execute(
            "INSERT INTO store_chain_heads (store_id, tenant_id, last_hash) VALUES (%s, %s, %s);",
            (store_id, tenant_id, "0" * 64),
        )
        cur.execute(
            """
            INSERT INTO products (id, ean, name, brand, category_id, unit, pack_size, status, normalized_key)
            VALUES (%s, %s, 'Filter Coffee 500g', 'Bru', 'cat_beverages', 'piece', 500, 'verified', 'bru|filter coffee 500g|500|piece');
            """,
            (product_id, barcode),
        )
        cur.execute(
            """
            INSERT INTO store_products (tenant_id, store_id, product_id, store_sku, price_paise, mrp_paise, cost_paise, listed, active)
            VALUES (%s, %s, %s, 'SKU-BRU-500', 32000, 35000, 28000, true, true);
            """,
            (tenant_id, store_id, product_id),
        )

    # Initial stock movement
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

    return tenant_id, store_id, product_id, barcode


def test_pos_lookup_by_barcode_and_query(test_db_url):
    """
    Test POS lookup via EAN barcode and fallback text query.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id, product_id, barcode = setup_pos_store_and_product(conn, initial_stock=15)

    store_ctx = StoreContext(
        store_id=store_id,
        tenant_id=tenant_id,
        user_id="usr_cashier",
        role="staff",
        is_platform_admin=False,
    )

    # 1. Lookup by Barcode
    res_ean = pos_product_lookup(store_id=store_id, ean=barcode, q=None, store_ctx=store_ctx)
    assert res_ean["count"] == 1
    item = res_ean["results"][0]
    assert item["product_id"] == product_id
    assert item["name"] == "Filter Coffee 500g"
    assert item["price_paise"] == 32000
    assert item["on_hand"] == 15

    # 2. Lookup by Query
    res_q = pos_product_lookup(store_id=store_id, ean=None, q="Bru Filter", store_ctx=store_ctx)
    assert res_q["count"] == 1
    assert res_q["results"][0]["product_id"] == product_id

    # 3. Lookup not found
    res_none = pos_product_lookup(store_id=store_id, ean="9999999999999", q=None, store_ctx=store_ctx)
    assert res_none["count"] == 0


def test_pos_sale_creation_and_stock_reduction(test_db_url):
    """
    Test recording a POS counter sale decrements stock_levels.on_hand via SALE_POS movement.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id, product_id, _ = setup_pos_store_and_product(conn, initial_stock=10)

    store_ctx = StoreContext(
        store_id=store_id,
        tenant_id=tenant_id,
        user_id="usr_cashier",
        role="staff",
        is_platform_admin=False,
    )

    req = PosSaleRequest(
        client_txn_id="txn_test_001",
        items=[PosSaleItemRequest(product_id=product_id, qty=3, unit_price_paise=32000)],
        payment_mode="cash",
    )

    res = create_pos_sale(req=req, store_id=store_id, store_ctx=store_ctx)
    assert "sale" in res
    assert res["sale"]["total_paise"] == 32000 * 3
    assert res["sale"]["payment_mode"] == "cash"

    # Verify inventory was decremented by 3
    with transaction(tenant_id=tenant_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT on_hand FROM stock_levels WHERE store_id = %s AND product_id = %s;",
                (store_id, product_id),
            )
            stock = cur.fetchone()
            assert stock["on_hand"] == 7

            cur.execute(
                "SELECT type, qty_delta FROM stock_movements WHERE store_id = %s AND ref_id = %s;",
                (store_id, res["sale"]["id"]),
            )
            mov = cur.fetchone()
            assert mov is not None
            assert mov["type"] == "SALE_POS"
            assert mov["qty_delta"] == -3


def test_pos_sale_idempotency_offline_retry(test_db_url):
    """
    Test duplicate submission of same client_txn_id returns original sale without double decrement.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id, product_id, _ = setup_pos_store_and_product(conn, initial_stock=10)

    store_ctx = StoreContext(
        store_id=store_id,
        tenant_id=tenant_id,
        user_id="usr_cashier",
        role="staff",
        is_platform_admin=False,
    )

    req = PosSaleRequest(
        client_txn_id="txn_offline_uuid_123",
        items=[PosSaleItemRequest(product_id=product_id, qty=2)],
        payment_mode="upi",
    )

    # First attempt (e.g. counter online)
    res1 = create_pos_sale(req=req, store_id=store_id, store_ctx=store_ctx)
    sale_id_1 = res1["sale"]["id"]

    # Second attempt (e.g. offline queue replay or retry)
    res2 = create_pos_sale(req=req, store_id=store_id, store_ctx=store_ctx)
    sale_id_2 = res2["sale"]["id"]

    assert sale_id_1 == sale_id_2
    assert "idempotent" in res2["message"].lower()

    # Stock must have decreased only ONCE (from 10 to 8)
    with transaction(tenant_id=tenant_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT on_hand FROM stock_levels WHERE store_id = %s AND product_id = %s;",
                (store_id, product_id),
            )
            stock = cur.fetchone()
            assert stock["on_hand"] == 8

            cur.execute(
                "SELECT count(*) as count FROM pos_sales WHERE store_id = %s AND client_txn_id = %s;",
                (store_id, "txn_offline_uuid_123"),
            )
            assert cur.fetchone()["count"] == 1


def test_pos_sale_supports_negative_stock(test_db_url):
    """
    Test POS checkout allows selling beyond on_hand (§8.3 & §10.2).
    A physical customer at counter with item in hand cannot be blocked.
    Stock becomes negative and outbox event is emitted.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id, product_id, _ = setup_pos_store_and_product(conn, initial_stock=2)

    store_ctx = StoreContext(
        store_id=store_id,
        tenant_id=tenant_id,
        user_id="usr_cashier",
        role="staff",
        is_platform_admin=False,
    )

    # Customer buys 5 units when only 2 are on hand
    req = PosSaleRequest(
        client_txn_id="txn_neg_stock_001",
        items=[PosSaleItemRequest(product_id=product_id, qty=5)],
        payment_mode="cash",
    )

    res = create_pos_sale(req=req, store_id=store_id, store_ctx=store_ctx)
    assert res["sale"]["id"] is not None

    with transaction(tenant_id=tenant_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT on_hand FROM stock_levels WHERE store_id = %s AND product_id = %s;",
                (store_id, product_id),
            )
            stock = cur.fetchone()
            # 2 - 5 = -3
            assert stock["on_hand"] == -3
