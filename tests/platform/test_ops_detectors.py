import pytest
from datetime import date, datetime, timedelta, timezone

from cartpilot_common.db import transaction
from cartpilot_common.ids import new_id
from services.inventory.app.service import record_movement
from services.storeops.app.ops.detectors import detect_store_anomalies
from services.procurement.app.service import create_supplier, map_supplier_product


def setup_detector_env(conn):
    tenant_id = new_id("ten")
    store_id = new_id("sto")

    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO tenants (id, name, legal_name, status) VALUES (%s, 'Kirana Corp', 'Kirana Corp Ltd', 'active');",
            (tenant_id,),
        )
        cur.execute(
            """
            INSERT INTO stores (id, tenant_id, slug, name, phone, address_line, city, state, pincode, status)
            VALUES (%s, %s, %s, 'Indiranagar Branch', '+919876540020', '12th Main', 'Bengaluru', 'Karnataka', '560038', 'live');
            """,
            (store_id, tenant_id, f"store-{store_id}"),
        )
        cur.execute(
            "INSERT INTO store_chain_heads (store_id, tenant_id, last_hash) VALUES (%s, %s, %s);",
            (store_id, tenant_id, "0" * 64),
        )

    supplier = create_supplier(conn, tenant_id=tenant_id, name="Blink Supply", phone="+919800011111")
    return tenant_id, store_id, supplier["id"]


def test_stockout_risk_detector(test_db_url):
    """
    Test stockout risk detector triggers draft_po when days of cover is below threshold.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id, sup_id = setup_detector_env(conn)
        product_id = new_id("prd")

        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO products (id, name, brand, category_id, unit, status, normalized_key)
                VALUES (%s, 'Amul Butter 500g', 'Amul', 'cat_dairy', 'piece', 'verified', 'amul|butter');
                """,
                (product_id,),
            )
            cur.execute(
                """
                INSERT INTO store_products (tenant_id, store_id, product_id, price_paise, cost_paise, listed, active)
                VALUES (%s, %s, %s, 27500, 24000, true, true);
                """,
                (tenant_id, store_id, product_id),
            )

        map_supplier_product(
            conn,
            tenant_id=tenant_id,
            supplier_id=sup_id,
            product_id=product_id,
            cost_paise=24000,
            lead_time_days=3,
            moq=10,
            pack_qty=5,
            is_preferred=True,
        )

        # Initial opening stock: 50 units
        record_movement(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            product_id=product_id,
            qty_delta=50,
            type="OPENING",
            idempotency_key=f"init:{product_id}",
            actor_type="user",
        )

        # Simulate heavy sales over past 10 days (48 units sold, leaving only 2 on hand)
        # Average daily sales ~ 48 / 28 = 1.7 units/day; 2 units left < lead time (3 days)
        record_movement(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            product_id=product_id,
            qty_delta=-48,
            type="SALE_POS",
            idempotency_key="sales:heavy:01",
            actor_type="pos",
        )

        policy = {
            "slow_stock_days": 30,
            "dead_stock_days": 60,
            "near_expiry_days": 20,
            "max_markdown_pct": 20,
        }

        actions = detect_store_anomalies(conn, store_id=store_id, tenant_id=tenant_id, policy=policy)
        stockout_actions = [a for a in actions if a["detector_type"] == "stockout_risk"]

        assert len(stockout_actions) == 1
        act = stockout_actions[0]
        assert act["action_type"] == "draft_po"
        assert act["payload"]["product_id"] == product_id
        assert act["payload"]["order_qty"] >= 10 # honors MOQ of 10


def test_dead_stock_markdown_detector(test_db_url):
    """
    Test dead stock detector proposes promotional markdown when no sales in 60 days.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id, sup_id = setup_detector_env(conn)
        product_id = new_id("prd")

        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO products (id, name, brand, category_id, unit, status, normalized_key)
                VALUES (%s, 'Cast Iron Skillet 28cm', 'Prestige', 'cat_household', 'piece', 'verified', 'prestige|skillet');
                """,
                (product_id,),
            )
            cur.execute(
                """
                INSERT INTO store_products (tenant_id, store_id, product_id, price_paise, cost_paise, listed, active)
                VALUES (%s, %s, %s, 199900, 150000, true, true);
                """,
                (tenant_id, store_id, product_id),
            )

        # 20 units sitting in stock, 0 sales
        record_movement(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            product_id=product_id,
            qty_delta=20,
            type="OPENING",
            idempotency_key=f"init:{product_id}",
            actor_type="user",
        )

        policy = {
            "slow_stock_days": 30,
            "dead_stock_days": 60,
            "near_expiry_days": 20,
            "max_markdown_pct": 20,
        }

        actions = detect_store_anomalies(conn, store_id=store_id, tenant_id=tenant_id, policy=policy)
        dead_actions = [a for a in actions if a["detector_type"] == "dead_stock"]

        assert len(dead_actions) >= 1
        act = dead_actions[0]
        assert act["action_type"] == "markdown"
        assert act["payload"]["discount_pct"] <= 20
        assert act["payload"]["new_price_paise"] < 199900


def test_near_expiry_detector(test_db_url):
    """
    Test near expiry detector identifies batches expiring within 20 days.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id, sup_id = setup_detector_env(conn)
        product_id = new_id("prd")

        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO products (id, name, brand, category_id, unit, status, normalized_key)
                VALUES (%s, 'Organic Greek Yogurt 400g', 'Epigamia', 'cat_dairy', 'piece', 'verified', 'epigamia|greek yogurt');
                """,
                (product_id,),
            )
            cur.execute(
                """
                INSERT INTO store_products (tenant_id, store_id, product_id, price_paise, cost_paise, listed, active)
                VALUES (%s, %s, %s, 14000, 10000, true, true);
                """,
                (tenant_id, store_id, product_id),
            )

            # Insert batch expiring in 6 days
            exp_date = date.today() + timedelta(days=6)
            cur.execute(
                """
                INSERT INTO batches (id, tenant_id, store_id, product_id, batch_number, expiry_date, initial_qty, current_qty, cost_paise)
                VALUES (%s, %s, %s, %s, 'BAT-YOG-01', %s, 15, 12, 10000);
                """,
                (new_id("bat"), tenant_id, store_id, product_id, exp_date),
            )

        policy = {
            "slow_stock_days": 30,
            "dead_stock_days": 60,
            "near_expiry_days": 20,
            "max_markdown_pct": 25,
        }

        actions = detect_store_anomalies(conn, store_id=store_id, tenant_id=tenant_id, policy=policy)
        expiry_actions = [a for a in actions if a["detector_type"] == "near_expiry"]

        assert len(expiry_actions) >= 1
        act = expiry_actions[0]
        assert act["action_type"] == "markdown"
        assert act["payload"]["batch_number"] == "BAT-YOG-01"
        assert act["payload"]["discount_pct"] == 25
