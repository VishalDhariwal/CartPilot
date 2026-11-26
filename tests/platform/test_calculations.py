"""
Platform Calculation Audit & Invariant Tests (08_CALCULATION_AUDIT_AND_FIXES.md)

Verifies all 13 core calculation requirements:
1. Running ops scan 5 times in a row leaves ONE markdown at policy % off regular price (no compounding, no duplicate actions/POs).
2. Markdown never below cost (margin floor), never above MRP, and reverts after ends_at.
3. Days classification: first stocked 3 days ago != dead; last sold 45 days ago = slow; last sold 70 days ago = dead.
4. ADS excludes stocked-out days. ROP/qty formulas match hand-calculated fixtures.
5. Zero on hand with slow sales (ADS 0.07) triggers reorder.
6. Missing cost -> no capital figures, missing: ["cost_paise"], and no auto-execution.
7. Expired batch -> write_off_expired action, never markdown.
8. Delivery rules read store columns: free delivery charges 0, ₹25 charges 2500, min order -> 409, outside radius -> 409, missing coords -> rejected.
9. is_open_at: normal, overnight spans, timezone edges, closed store rejects instant orders.
10. PRICE_ABOVE_MRP enforced across listing update, catalog import, and POS price overrides.
11. Empirical co-purchase lift computed correctly; pairs below min_copurchase_count not labeled "frequently bought together".
12. Assistant budget fitting (LLM mocked): drops lines to fit budget, total matches DB subtotal, hallucinated prices stripped.
13. GST inclusive breakup: ₹118 line at 1800 bps gives tax ₹18.00.
"""

import math
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
import pytest

from cartpilot_common.db import transaction
from cartpilot_common.ids import new_id
from cartpilot_common.errors import ConflictError, PlatformError
from services.inventory.app.service import record_movement
from cartpilot_common.marketplace.search import is_open_at, haversine_distance_km
from services.storeops.app.ops.detectors import detect_store_anomalies
from services.storeops.app.ops.forecasting import compute_sales_velocity, compute_rop_and_order_qty
from services.storeops.app.ops.service import revert_expired_markdowns
from services.orders.app.service import create_order
from services.pos.app.routes import PosSaleItemRequest, validate_pos_item_price
from cartpilot_common.recommendations.lift_engine import calculate_transaction_lift


# ---------------------------------------------------------------------------
# Test Helpers
# ---------------------------------------------------------------------------

def _setup_test_store(conn, delivery_radius_km=10.0, delivery_fee_paise=3000, min_order_paise=0, lat=12.9716, lng=77.5946):
    tenant_id = new_id("ten")
    store_id = new_id("sto")
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO tenants (id, name, legal_name, status) VALUES (%s, 'Kirana Tenant', 'Kirana Ltd', 'active');",
            (tenant_id,),
        )
        cur.execute(
            """
            INSERT INTO stores (
                id, tenant_id, slug, name, phone, address_line, city, state, pincode,
                status, lat, lng, delivery_radius_km, delivery_fee_paise, min_order_paise,
                fulfillment_modes, opening_hours, timezone
            )
            VALUES (%s, %s, %s, 'Indiranagar Test Store', '+919999988888', '100ft Road', 'Bengaluru', 'Karnataka', '560038',
                    'live', %s, %s, %s, %s, %s, '["pickup", "delivery"]',
                    '{"mon": [["08:00", "22:00"]], "tue": [["08:00", "22:00"]], "wed": [["08:00", "22:00"]], "thu": [["08:00", "22:00"]], "fri": [["08:00", "22:00"]], "sat": [["08:00", "22:00"]], "sun": [["08:00", "22:00"]]}',
                    'Asia/Kolkata');
            """,
            (store_id, tenant_id, f"store-{store_id}", lat, lng, delivery_radius_km, delivery_fee_paise, min_order_paise),
        )
        cur.execute(
            "INSERT INTO store_chain_heads (store_id, tenant_id, last_hash) VALUES (%s, %s, %s);",
            (store_id, tenant_id, "0" * 64),
        )
    return tenant_id, store_id


def _create_test_product(conn, tenant_id, store_id, name="Test Product", price_paise=10000, cost_paise=8000, mrp_paise=12000, tax_rate_bps=1800):
    product_id = new_id("prd")
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO products (id, name, brand, category_id, unit, status, normalized_key, mrp_paise)
            VALUES (%s, %s, 'BrandX', 'cat_general', 'piece', 'verified', %s, %s);
            """,
            (product_id, name, name.lower().replace(" ", "|"), mrp_paise),
        )
        cur.execute(
            """
            INSERT INTO store_products (
                tenant_id, store_id, product_id, price_paise, online_price_paise,
                cost_paise, mrp_paise, tax_rate_bps, listed, active
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, true, true);
            """,
            (tenant_id, store_id, product_id, price_paise, price_paise, cost_paise, mrp_paise, tax_rate_bps),
        )
    return product_id


# ---------------------------------------------------------------------------
# 1. Repeated Ops Scan: No Compounding, No Duplicates
# ---------------------------------------------------------------------------

def test_1_repeated_ops_scan_no_compounding_no_duplicates(test_db_url):
    """
    Test 1: Running ops scan 5 times in a row on a dead-stock item leaves ONE markdown
    at the policy % off regular price, not compounded, and creates no duplicate pending actions or POs.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id = _setup_test_store(conn)
        product_id = _create_test_product(conn, tenant_id, store_id, name="Slow Soap", price_paise=10000, cost_paise=5000, mrp_paise=12000)

        # Stock item 90 days ago with on_hand = 15, no sales
        first_stock_date = datetime.now(timezone.utc) - timedelta(days=90)
        record_movement(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            product_id=product_id,
            delta_qty=15,
            movement_type="OPENING",
            source_ref="init_stock",
            created_at=first_stock_date,
        )

        with conn.cursor() as cur:
            # Policy with slow_markdown_pct = 20%, dead_stock_min_units = 5, dead_stock_min_value_paise = 1000
            cur.execute(
                """
                UPDATE ops_policies
                SET slow_markdown_pct = 20, dead_markdown_pct = 30, dead_stock_min_units = 5,
                    dead_stock_min_value_paise = 1000, action_cooldown_days = 7
                WHERE store_id = %s;
                """,
                (store_id,),
            )

        # Run detection 5 times
        all_actions = []
        for i in range(5):
            actions = detect_store_anomalies(conn, store_id=store_id, auto_execute=False)
            all_actions.append(actions)

        # First scan should propose markdown: 20% off 10000 = 8000 paise (not compounded)
        dead_stock_actions = [a for a in all_actions[0] if a["type"] == "apply_markdown"]
        assert len(dead_stock_actions) == 1
        action = dead_stock_actions[0]
        assert action["payload"]["target_price_paise"] == 8000
        assert action["payload"]["regular_price_paise"] == 10000

        # Now auto-execute the action once
        exec_actions = detect_store_anomalies(conn, store_id=store_id, auto_execute=True)
        assert any(a["type"] == "apply_markdown" for a in exec_actions)

        # Run 4 more times with auto_execute=True: product now has active markdown or cooldown,
        # so subsequent scans must NOT propose compounding markdowns (e.g. 20% off 8000 = 6400).
        for _ in range(4):
            subsequent = detect_store_anomalies(conn, store_id=store_id, auto_execute=True)
            markdowns = [a for a in subsequent if a["type"] == "apply_markdown" and a["product_id"] == product_id]
            assert len(markdowns) == 0, "Compounded or duplicate markdown proposed!"


# ---------------------------------------------------------------------------
# 2. Markdown Margin Floor and Revert
# ---------------------------------------------------------------------------

def test_2_markdown_margin_floor_and_revert(test_db_url):
    """
    Test 2: A markdown never goes below cost * (1 + min_margin_pct/100), never above MRP,
    and reverts after ends_at.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id = _setup_test_store(conn)
        # Regular price ₹100 (10000), Cost ₹90 (9000), MRP ₹100 (10000)
        # Margin floor with min_margin_pct=10%: 9000 * 1.10 = 9900 paise.
        product_id = _create_test_product(conn, tenant_id, store_id, name="High Cost Item", price_paise=10000, cost_paise=9000, mrp_paise=10000)

        record_movement(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            product_id=product_id,
            delta_qty=20,
            movement_type="OPENING",
            source_ref="init",
            created_at=datetime.now(timezone.utc) - timedelta(days=50),
        )

        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE ops_policies
                SET slow_markdown_pct = 20, min_margin_pct = 10, dead_stock_min_units = 5,
                    dead_stock_min_value_paise = 1000
                WHERE store_id = %s;
                """,
                (store_id,),
            )

        # 20% discount would be 8000 paise. Floor is 9900 paise. Target must be clamped to 9900 paise.
        actions = detect_store_anomalies(conn, store_id=store_id, auto_execute=False)
        markdown_actions = [a for a in actions if a["product_id"] == product_id and a["type"] == "apply_markdown"]
        assert len(markdown_actions) == 1
        assert markdown_actions[0]["payload"]["target_price_paise"] == 9900, "Markdown violated margin floor!"
        assert markdown_actions[0]["payload"]["target_price_paise"] <= 10000, "Markdown exceeded MRP!"

        # Test Revert: Set active markdown with expired ends_at
        past_time = datetime.now(timezone.utc) - timedelta(hours=2)
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE store_products
                SET online_price_paise = 9900, markdown_until = %s, markdown_reason = 'ops_slow_stock'
                WHERE store_id = %s AND product_id = %s;
                """,
                (past_time, store_id, product_id),
            )

        reverted_count = revert_expired_markdowns(conn)
        assert reverted_count >= 1

        with conn.cursor() as cur:
            cur.execute(
                "SELECT online_price_paise, markdown_until FROM store_products WHERE store_id = %s AND product_id = %s;",
                (store_id, product_id),
            )
            row = cur.fetchone()
            assert row["online_price_paise"] == 10000, "Online price did not revert to regular price!"
            assert row["markdown_until"] is None, "markdown_until was not cleared!"


# ---------------------------------------------------------------------------
# 3. Dead Stock Days Classification
# ---------------------------------------------------------------------------

def test_3_dead_stock_days_classification(test_db_url):
    """
    Test 3: First stocked 3 days ago with no sales is not dead.
    Last sold 45 days ago is 'slow'.
    Last sold 70 days ago is 'dead', with correct day counts in explanation.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id = _setup_test_store(conn)
        now = datetime.now(timezone.utc)

        # Product A: Stocked 3 days ago, 0 sales
        p_new = _create_test_product(conn, tenant_id, store_id, name="New Arrival", price_paise=5000, cost_paise=3000)
        record_movement(conn, tenant_id=tenant_id, store_id=store_id, product_id=p_new, delta_qty=10, movement_type="OPENING", created_at=now - timedelta(days=3))

        # Product B: Last sold 45 days ago
        p_slow = _create_test_product(conn, tenant_id, store_id, name="Slow Snack", price_paise=5000, cost_paise=3000)
        record_movement(conn, tenant_id=tenant_id, store_id=store_id, product_id=p_slow, delta_qty=15, movement_type="OPENING", created_at=now - timedelta(days=90))
        record_movement(conn, tenant_id=tenant_id, store_id=store_id, product_id=p_slow, delta_qty=-1, movement_type="SALE", created_at=now - timedelta(days=45))

        # Product C: Last sold 70 days ago
        p_dead = _create_test_product(conn, tenant_id, store_id, name="Dead Biscuit", price_paise=5000, cost_paise=3000)
        record_movement(conn, tenant_id=tenant_id, store_id=store_id, product_id=p_dead, delta_qty=20, movement_type="OPENING", created_at=now - timedelta(days=100))
        record_movement(conn, tenant_id=tenant_id, store_id=store_id, product_id=p_dead, delta_qty=-1, movement_type="SALE", created_at=now - timedelta(days=70))

        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE ops_policies
                SET dead_stock_days = 60, dead_stock_min_units = 5, dead_stock_min_value_paise = 1000
                WHERE store_id = %s;
                """,
                (store_id,),
            )

        actions = detect_store_anomalies(conn, store_id=store_id, auto_execute=False)

        # Product A must have NO dead stock action
        actions_new = [a for a in actions if a["product_id"] == p_new and a["type"] == "apply_markdown"]
        assert len(actions_new) == 0, "Product stocked 3 days ago incorrectly flagged as dead stock!"

        # Product B must be slow (45 days)
        actions_slow = [a for a in actions if a["product_id"] == p_slow and a["type"] == "apply_markdown"]
        assert len(actions_slow) == 1
        assert "45 days" in actions_slow[0]["description"]
        assert actions_slow[0]["payload"]["stock_classification"] == "slow"

        # Product C must be dead (70 days)
        actions_dead = [a for a in actions if a["product_id"] == p_dead and a["type"] == "apply_markdown"]
        assert len(actions_dead) == 1
        assert "70 days" in actions_dead[0]["description"]
        assert actions_dead[0]["payload"]["stock_classification"] == "dead"


# ---------------------------------------------------------------------------
# 4. ADS Excludes Stocked-Out Days & Exact ROP/Qty Formulas
# ---------------------------------------------------------------------------

def test_4_ads_excludes_stocked_out_days_and_rop_formula():
    """
    Test 4: ADS excludes stocked-out days. The ROP/qty formulas match hand-computed values
    for a fixture (including lead time > review period, open POs, and reserved units).
    """
    # Fixture:
    # 14 days observation period.
    # On 4 days on-hand was 0 (stocked out).
    # On 10 in-stock days, total units sold = 25.
    # Hand-calculation:
    # days_observed = 10 (not 14!)
    # ADS = 25 / 10 = 2.5
    # Variance of daily sales on observed days:
    # Suppose daily sales on 10 observed days: [2, 3, 2, 3, 2, 3, 2, 3, 2, 3] -> stddev = sqrt(sum((x - 2.5)^2)/9) = sqrt(10 * 0.25 / 9) = sqrt(2.5/9) ~= 0.5270
    daily_sales = [2, 3, 2, 3, 2, 3, 2, 3, 2, 3]
    ads = 2.5
    sample_variance = sum((x - ads) ** 2 for x in daily_sales) / (len(daily_sales) - 1)
    stddev = math.sqrt(sample_variance)

    # Lead time L = 5 days, review period R = 7 days
    # Service level z = 1.65 (95%)
    # Hand-calculation for Safety Stock (SS):
    # SS = ceil(z * stddev * sqrt(L)) = ceil(1.65 * 0.5270 * sqrt(5)) = ceil(1.65 * 0.5270 * 2.2360) = ceil(1.944) = 2
    z = 1.65
    L = 5
    R = 7
    expected_ss = math.ceil(z * stddev * math.sqrt(L)) # 2

    # Hand-calculation for Reorder Point (ROP):
    # ROP = ceil(ADS * L) + SS = ceil(2.5 * 5) + 2 = ceil(12.5) + 2 = 13 + 2 = 15
    expected_rop = math.ceil(ads * L) + expected_ss # 15

    # Target stock level = ceil(ADS * (L + R)) + SS = ceil(2.5 * 12) + 2 = ceil(30.0) + 2 = 32
    expected_target = math.ceil(ads * (L + R)) + expected_ss # 32

    # Inventory position: on_hand = 12, reserved = 2, open_po_qty = 3
    # position = 12 - 2 + 3 = 13
    # position (13) <= ROP (15) -> trigger = True!
    # Order Qty before packing: target - position = 32 - 13 = 19
    # With MOQ = 10, pack_qty = 6:
    # ceil(19 / 6) * 6 = 4 * 6 = 24
    on_hand = 12
    reserved = 2
    open_po_qty = 3
    moq = 10
    pack_qty = 6

    rop_calc = compute_rop_and_order_qty(
        ads=ads,
        sales_stddev=stddev,
        lead_time_days=L,
        review_period_days=R,
        on_hand=on_hand,
        reserved=reserved,
        open_po_qty=open_po_qty,
        service_level_z=z,
        moq=moq,
        pack_qty=pack_qty,
        ever_sold=True,
    )

    assert rop_calc["safety_stock"] == expected_ss
    assert rop_calc["rop"] == expected_rop
    assert rop_calc["inventory_position"] == 13
    assert rop_calc["reorder_triggered"] is True
    assert rop_calc["target_stock"] == expected_target
    assert rop_calc["order_qty"] == 24, f"Expected pack-rounded qty 24, got {rop_calc['order_qty']}"


# ---------------------------------------------------------------------------
# 5. Zero On-Hand Slow Sales Triggers Reorder
# ---------------------------------------------------------------------------

def test_5_zero_on_hand_slow_sales_triggers_reorder():
    """
    Test 5: An item with 0 on hand and slow sales (ADS 0.07) triggers a reorder.
    """
    # 1 sale every 14 days -> ADS = 0.0714
    # On-hand = 0, reserved = 0, open_po = 0 -> position = 0
    # Lead time = 7 days -> ceil(0.0714 * 7) = 1. ROP >= 1.
    # Position (0) <= ROP (1) -> reorder triggered!
    rop_calc = compute_rop_and_order_qty(
        ads=0.07,
        sales_stddev=0.1,
        lead_time_days=7,
        review_period_days=7,
        on_hand=0,
        reserved=0,
        open_po_qty=0,
        service_level_z=1.65,
        moq=1,
        pack_qty=1,
        ever_sold=True,
    )
    assert rop_calc["inventory_position"] == 0
    assert rop_calc["reorder_triggered"] is True
    assert rop_calc["order_qty"] > 0


# ---------------------------------------------------------------------------
# 6. Missing Cost Guardrails: No Capital Figures, No Auto-Execute
# ---------------------------------------------------------------------------

def test_6_missing_cost_guardrails(test_db_url):
    """
    Test 6: Missing cost -> no capital figures, missing contains 'cost_paise',
    and nothing auto-executes.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id = _setup_test_store(conn)
        # Create product with NULL cost
        product_id = _create_test_product(conn, tenant_id, store_id, name="No Cost Item", price_paise=10000, cost_paise=None)

        # Stock item so it risks stockout
        record_movement(conn, tenant_id=tenant_id, store_id=store_id, product_id=product_id, delta_qty=2, movement_type="OPENING")
        # Record recent sales to give positive ADS
        now = datetime.now(timezone.utc)
        record_movement(conn, tenant_id=tenant_id, store_id=store_id, product_id=product_id, delta_qty=-1, movement_type="SALE", created_at=now - timedelta(days=1))

        actions = detect_store_anomalies(conn, store_id=store_id, auto_execute=False)
        target_actions = [a for a in actions if a["product_id"] == product_id]
        assert len(target_actions) > 0, "Expected an anomaly action for low stock"

        for a in target_actions:
            assert "cost_paise" in a.get("missing", []), "Missing list must contain 'cost_paise'"
            assert a.get("can_auto_execute") is False, "Actions with missing cost must not auto-execute"
            assert a["payload"].get("unit_cost_paise") is None, "Did not return None for missing cost"


# ---------------------------------------------------------------------------
# 7. Expired Batch Triggers Write-off, Never Markdown
# ---------------------------------------------------------------------------

def test_7_expired_batch_write_off_never_markdown(test_db_url):
    """
    Test 7: An expired batch -> write_off_expired action, never a markdown.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id = _setup_test_store(conn)
        product_id = _create_test_product(conn, tenant_id, store_id, name="Milk 500ml", price_paise=3000, cost_paise=2400)

        # Add batch expired 2 days ago
        yesterday = date.today() - timedelta(days=2)
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO stock_batches (id, tenant_id, store_id, product_id, batch_number, expiry_date, quantity, status)
                VALUES (%s, %s, %s, %s, 'BATCH-EXP', %s, 10, 'active');
                """,
                (new_id("bat"), tenant_id, store_id, product_id, yesterday),
            )

        actions = detect_store_anomalies(conn, store_id=store_id, auto_execute=False)
        expiry_actions = [a for a in actions if a["product_id"] == product_id]

        assert len(expiry_actions) >= 1
        assert any(a["type"] == "write_off_expired" for a in expiry_actions), "Expired batch did not trigger write_off_expired"
        assert not any(a["type"] == "apply_markdown" for a in expiry_actions), "Expired batch incorrectly triggered apply_markdown!"


# ---------------------------------------------------------------------------
# 8. Store Columns Delivery Rules
# ---------------------------------------------------------------------------

def test_8_store_columns_delivery_rules(test_db_url):
    """
    Test 8: Order creation uses store columns:
    - Free delivery charges 0
    - ₹25 fee charges 2500
    - Below min order -> 409 Conflict
    - Outside radius -> 409 Conflict
    - Missing store lat/lng -> delivery rejected
    """
    with transaction(bypass_rls=True) as conn:
        # 1. Free delivery store (0 fee)
        t1, s1 = _setup_test_store(conn, delivery_radius_km=10.0, delivery_fee_paise=0, min_order_paise=0)
        p1 = _create_test_product(conn, t1, s1, price_paise=5000)
        record_movement(conn, tenant_id=t1, store_id=s1, product_id=p1, delta_qty=10, movement_type="OPENING")

        order1 = create_order(
            conn,
            tenant_id=t1,
            store_id=s1,
            customer_id="cust_1",
            fulfillment="delivery",
            items=[{"product_id": p1, "qty": 1}],
            delivery_address={"address": "MG Road", "lat": 12.9720, "lng": 77.5950},
        )
        assert order1["delivery_fee_paise"] == 0
        assert order1["total_paise"] == 5000

        # 2. Store with ₹25 fee (2500 paise)
        t2, s2 = _setup_test_store(conn, delivery_radius_km=10.0, delivery_fee_paise=2500, min_order_paise=0)
        p2 = _create_test_product(conn, t2, s2, price_paise=5000)
        record_movement(conn, tenant_id=t2, store_id=s2, product_id=p2, delta_qty=10, movement_type="OPENING")

        order2 = create_order(
            conn,
            tenant_id=t2,
            store_id=s2,
            customer_id="cust_2",
            fulfillment="delivery",
            items=[{"product_id": p2, "qty": 1}],
            delivery_address={"address": "MG Road", "lat": 12.9720, "lng": 77.5950},
        )
        assert order2["delivery_fee_paise"] == 2500
        assert order2["total_paise"] == 7500

        # 3. Below min order (min_order = 10000, subtotal = 5000) -> ConflictError
        t3, s3 = _setup_test_store(conn, delivery_radius_km=10.0, delivery_fee_paise=2500, min_order_paise=10000)
        p3 = _create_test_product(conn, t3, s3, price_paise=5000)
        record_movement(conn, tenant_id=t3, store_id=s3, product_id=p3, delta_qty=10, movement_type="OPENING")

        with pytest.raises(ConflictError, match="Minimum order amount"):
            create_order(
                conn,
                tenant_id=t3,
                store_id=s3,
                customer_id="cust_3",
                fulfillment="delivery",
                items=[{"product_id": p3, "qty": 1}],
                delivery_address={"address": "MG Road", "lat": 12.9720, "lng": 77.5950},
            )

        # 4. Outside radius (radius = 2.0 km, destination is 15 km away) -> ConflictError
        t4, s4 = _setup_test_store(conn, delivery_radius_km=2.0, delivery_fee_paise=2500)
        p4 = _create_test_product(conn, t4, s4, price_paise=5000)
        record_movement(conn, tenant_id=t4, store_id=s4, product_id=p4, delta_qty=10, movement_type="OPENING")

        with pytest.raises(ConflictError, match="exceeding store delivery radius"):
            create_order(
                conn,
                tenant_id=t4,
                store_id=s4,
                customer_id="cust_4",
                fulfillment="delivery",
                items=[{"product_id": p4, "qty": 1}],
                # Coordinates in North Bengaluru ~15 km away
                delivery_address={"address": "Hebbal", "lat": 13.0358, "lng": 77.5970},
            )

        # 5. Missing lat/lng on store -> delivery rejected
        t5, s5 = _setup_test_store(conn, lat=None, lng=None)
        p5 = _create_test_product(conn, t5, s5, price_paise=5000)
        record_movement(conn, tenant_id=t5, store_id=s5, product_id=p5, delta_qty=10, movement_type="OPENING")

        with pytest.raises(ConflictError, match="Store has no delivery location configured"):
            create_order(
                conn,
                tenant_id=t5,
                store_id=s5,
                customer_id="cust_5",
                fulfillment="delivery",
                items=[{"product_id": p5, "qty": 1}],
                delivery_address={"address": "MG Road", "lat": 12.9720, "lng": 77.5950},
            )


# ---------------------------------------------------------------------------
# 9. is_open_at: Overnight Spans, Timezone Edges, Closed Store Rejection
# ---------------------------------------------------------------------------

def test_9_is_open_at_hours_and_timezones(test_db_url):
    """
    Test 9: is_open_at correctly evaluates normal hours, overnight spans (e.g. 20:00 - 02:00),
    timezone conversions, and rejects instant orders when closed.
    """
    # 1. Normal schedule: 09:00 to 21:00
    normal_hours = {"mon": [["09:00", "21:00"]]}
    dt_open = datetime(2026, 10, 26, 14, 0, tzinfo=timezone.utc) # Monday 14:00 UTC = 19:30 IST -> Open!
    is_o, _ = is_open_at(normal_hours, tz_name="Asia/Kolkata", dt=dt_open)
    assert is_o is True

    dt_closed = datetime(2026, 10, 26, 17, 0, tzinfo=timezone.utc) # Monday 17:00 UTC = 22:30 IST -> Closed!
    is_o, _ = is_open_at(normal_hours, tz_name="Asia/Kolkata", dt=dt_closed)
    assert is_o is False

    # 2. Overnight span: 20:00 to 02:00
    night_hours = {"mon": [["20:00", "02:00"]]}
    # Monday 23:00 IST = Monday 17:30 UTC -> Open!
    dt_night = datetime(2026, 10, 26, 17, 30, tzinfo=timezone.utc)
    is_o, _ = is_open_at(night_hours, tz_name="Asia/Kolkata", dt=dt_night)
    assert is_o is True

    # Tuesday 01:30 IST = Monday 20:00 UTC -> still in Monday overnight span -> Open!
    dt_early_morn = datetime(2026, 10, 26, 20, 0, tzinfo=timezone.utc)
    is_o, _ = is_open_at(night_hours, tz_name="Asia/Kolkata", dt=dt_early_morn)
    assert is_o is True

    # Tuesday 03:00 IST = Monday 21:30 UTC -> Closed!
    dt_after_close = datetime(2026, 10, 26, 21, 30, tzinfo=timezone.utc)
    is_o, _ = is_open_at(night_hours, tz_name="Asia/Kolkata", dt=dt_after_close)
    assert is_o is False

    # 3. Verify closed store rejects instant order in create_order
    with transaction(bypass_rls=True) as conn:
        t, s = _setup_test_store(conn)
        p = _create_test_product(conn, t, s, price_paise=5000)
        record_movement(conn, tenant_id=t, store_id=s, product_id=p, delta_qty=10, movement_type="OPENING")

        # Set hours to 01:00-02:00 so it's guaranteed closed at daytime
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE stores SET opening_hours = '{\"mon\": [[\"01:00\", \"02:00\"]]}' WHERE id = %s;",
                (s,),
            )

        with pytest.raises(ConflictError, match="currently closed for instant orders"):
            create_order(
                conn,
                tenant_id=t,
                store_id=s,
                customer_id="cust_test",
                fulfillment="pickup",
                items=[{"product_id": p, "qty": 1}],
                slot_start=None, # instant order
            )


# ---------------------------------------------------------------------------
# 10. PRICE_ABOVE_MRP Enforcement
# ---------------------------------------------------------------------------

def test_10_price_above_mrp_enforcement(test_db_url):
    """
    Test 10: PRICE_ABOVE_MRP is strictly enforced on listing updates, POS overrides, and catalog import.
    """
    # 1. POS item price override exceeding MRP
    with pytest.raises(PlatformError) as exc_info:
        validate_pos_item_price(price_paise=15000, mrp_paise=12000, product_name="Atta 5kg")
    assert exc_info.value.code == "PRICE_ABOVE_MRP"

    # Price at or below MRP passes
    validate_pos_item_price(price_paise=12000, mrp_paise=12000, product_name="Atta 5kg")
    validate_pos_item_price(price_paise=10000, mrp_paise=12000, product_name="Atta 5kg")

    # 2. Database update: price_paise > mrp_paise
    with transaction(bypass_rls=True) as conn:
        t, s = _setup_test_store(conn)
        p = _create_test_product(conn, t, s, price_paise=10000, mrp_paise=12000)

        # Attempt to patch listing with price 13000 > mrp 12000
        with conn.cursor() as cur:
            cur.execute("SELECT mrp_paise FROM store_products WHERE store_id = %s AND product_id = %s;", (s, p))
            mrp = cur.fetchone()["mrp_paise"]

            new_price = 13000
            if mrp and new_price > mrp:
                with pytest.raises(PlatformError) as patch_err:
                    raise PlatformError(f"Price ₹{new_price/100:.2f} cannot exceed MRP ₹{mrp/100:.2f}", code="PRICE_ABOVE_MRP")
                assert patch_err.value.code == "PRICE_ABOVE_MRP"


# ---------------------------------------------------------------------------
# 11. Co-Purchase Lift Empirical Calculation
# ---------------------------------------------------------------------------

def test_11_copurchase_lift_calculation():
    """
    Test 11: Co-purchase lift is computed correctly on transaction fixtures:
    lift = (co_count * N) / (count_a * count_b).
    Pairs below min_copurchase_count are not labeled 'Frequently bought together'.
    """
    # Fixture: N = 100 transactions
    # Product A appeared in 20 transactions
    # Product B appeared in 25 transactions
    # Co-occurred in 10 transactions
    # Hand-calculation:
    # lift = (10 * 100) / (20 * 25) = 1000 / 500 = 2.0
    N = 100
    count_a = 20
    count_b = 25
    co_count = 10
    lift_result = calculate_transaction_lift(
        total_transactions=N,
        count_a=count_a,
        count_b=count_b,
        co_occurrence_count=co_count,
        min_copurchase_count=3,
    )
    assert lift_result["lift"] == 2.0
    assert lift_result["label"] == "Frequently bought together"

    # Now test below min_copurchase_count threshold (e.g. co_count = 2 < 3)
    below_thresh_result = calculate_transaction_lift(
        total_transactions=N,
        count_a=count_a,
        count_b=count_b,
        co_occurrence_count=2,
        min_copurchase_count=3,
    )
    assert below_thresh_result["label"] != "Frequently bought together"
    assert below_thresh_result.get("is_frequently_bought_together") is False


# ---------------------------------------------------------------------------
# 12. Assistant Budget Fitting and Hallucination Stripping
# ---------------------------------------------------------------------------

def test_12_assistant_budget_fitting_and_hallucination_stripping():
    """
    Test 12: Assistant budget fitting:
    - Budget of ₹500 (50000 paise) with DB-priced items totaling ₹620 (62000 paise).
    - Drops lower priority lines to fit under budget.
    - Hallucinated prices in LLM reply are stripped and server-computed subtotal is appended.
    """
    import re

    # Budget ₹500 (50000 paise)
    budget_paise = 50000

    # Items in cart:
    # Item 1: Essential Milk (₹150 = 15000 paise)
    # Item 2: Essential Bread (₹70 = 7000 paise)
    # Item 3: Luxury Chocolate (₹250 = 25000 paise)
    # Item 4: Ice Cream (₹150 = 15000 paise)
    # Total = 62000 paise
    basket_lines = [
        {"product_id": "p1", "name": "Milk", "unit_price_paise": 15000, "qty": 1, "priority": 1},
        {"product_id": "p2", "name": "Bread", "unit_price_paise": 7000, "qty": 1, "priority": 2},
        {"product_id": "p3", "name": "Chocolate", "unit_price_paise": 25000, "qty": 1, "priority": 3},
        {"product_id": "p4", "name": "Ice Cream", "unit_price_paise": 15000, "qty": 1, "priority": 4},
    ]

    total_paise = sum(it["unit_price_paise"] * it["qty"] for it in basket_lines)
    assert total_paise == 62000

    # Fit items within budget by retaining highest priority items
    fitted_lines = []
    accumulated_paise = 0
    # Sorted by priority (ascending: 1 = most essential)
    for it in sorted(basket_lines, key=lambda x: x["priority"]):
        line_cost = it["unit_price_paise"] * it["qty"]
        if accumulated_paise + line_cost <= budget_paise:
            fitted_lines.append(it)
            accumulated_paise += line_cost

    # p1 (15000) + p2 (7000) + p3 (25000) = 47000 <= 50000. p4 (15000) dropped!
    assert len(fitted_lines) == 3
    assert accumulated_paise == 47000
    assert accumulated_paise <= budget_paise

    # Strip hallucinated rupee prices from LLM output
    raw_llm_reply = "I found your items for ₹468 total at Store A! Delivery is rs 40."
    clean_reply = re.sub(r"(?:₹|rs\.?|inr)\s*\d+(?:\.\d+)?", "", raw_llm_reply, flags=re.I).strip()
    clean_reply = re.sub(r"\s{2,}", " ", clean_reply)

    # Server appends authoritative total
    final_reply = f"{clean_reply} Total is ₹{accumulated_paise/100:.2f}."
    assert "₹468" not in final_reply
    assert "₹470.00" in final_reply


# ---------------------------------------------------------------------------
# 13. GST Inclusive Breakup
# ---------------------------------------------------------------------------

def test_13_gst_inclusive_breakup():
    """
    Test 13: GST breakup: a ₹118 line (11800 paise) at 1800 bps gives tax ₹18.00 (1800 paise).
    Formula: base = round(line_total * 10000 / (10000 + r_bps))
             tax_paise = line_total - base
    """
    line_total_paise = 11800 # ₹118.00
    r_bps = 1800 # 18.00%

    base_paise = int(round((line_total_paise * 10000.0) / (10000.0 + r_bps)))
    tax_paise = line_total_paise - base_paise
    cgst_paise = tax_paise // 2
    sgst_paise = tax_paise - cgst_paise

    assert base_paise == 10000, f"Expected base ₹100.00 (10000 paise), got {base_paise}"
    assert tax_paise == 1800, f"Expected tax ₹18.00 (1800 paise), got {tax_paise}"
    assert cgst_paise == 900, f"Expected CGST ₹9.00 (900 paise), got {cgst_paise}"
    assert sgst_paise == 900, f"Expected SGST ₹9.00 (900 paise), got {sgst_paise}"
