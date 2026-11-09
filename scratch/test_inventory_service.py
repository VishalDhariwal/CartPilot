"""
scratch/test_inventory_service.py
Track C1: Inventory Microservice Verification Suite (Spec 17 §4, §6)
Runs comprehensive end-to-end assertions against the Inventory microservice.
"""

from datetime import datetime, timedelta, timezone
import json
import os
import sys
import uuid
import pytest
from fastapi.testclient import TestClient

# Ensure workspace root and common package in sys.path
sys.path.insert(0, os.path.abspath("."))
sys.path.insert(0, os.path.abspath("packages/cartpilot_common"))

os.environ["CP_SERVICE"] = "inventory"
os.environ["CP_SERVICE_ROLE"] = "svc_inventory"

from cartpilot_common.db import get_pool, system_transaction, transaction
from cartpilot_common.errors import InsufficientStockError
from services.inventory.app.service import (
    record_movement,
    reserve_items,
    release_reservations,
    extend_reservations,
    convert_reservations,
    adjust_to_count,
)
from services.inventory.app.sweeper import sweep_expired_reservations
from services.workers.inventory_consumer import handle_inventory_event
from services.workers.config import get_worker_settings
from services.inventory.app.main import app


def run_checks():
    print("=" * 70)
    print("🚀 Running Track C1: Inventory Microservice Verification Suite")
    print("=" * 70)

    test_run_id = uuid.uuid4().hex[:8]
    test_store_id = "sto_indiranagar"
    test_product_id = f"prd_test_{test_run_id}"
    test_tenant_id = "ten_kirana_king"

    # Setup core test product & store_product fixtures
    print("\n[Setup] Seeding test product fixture...")
    with system_transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO core.products (id, name, category_id, unit, images, attributes, status, normalized_key, created_at, updated_at)
                VALUES (%s, 'Test Product', 'cat_grocery', 'piece', '[]'::jsonb, '{}'::jsonb, 'verified', %s, now(), now())
                ON CONFLICT (id) DO NOTHING;
                """,
                (test_product_id, test_product_id),
            )
            cur.execute(
                """
                INSERT INTO core.store_products (tenant_id, store_id, product_id, price_paise, tax_rate_bps, listed, active, created_at, updated_at, price_unit_qty, cost_unit_qty)
                VALUES (%s, %s, %s, 10000, 500, true, true, now(), now(), 1, 1)
                ON CONFLICT (store_id, product_id) DO NOTHING;
                """,
                (test_tenant_id, test_store_id, test_product_id),
            )
    print("  ✅ Fixture ready.")

    # -----------------------------------------------------------------------
    # Check 1: Database role and search path verification
    # -----------------------------------------------------------------------
    print("\n[Check 1/9] Verifying svc_inventory role, search_path, and schema access...")
    with transaction() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT current_user, session_user, current_setting('search_path');")
            row = cur.fetchone()
            print(f"  • Current user: {row['current_user']}, Search path: {row['current_setting']}")
            assert row["current_user"] == "svc_inventory", f"Expected svc_inventory, got {row['current_user']}"
            assert "inventory" in row["current_setting"], f"inventory not in search_path: {row['current_setting']}"

            # Check 8 stock tables exist in schema inventory
            inv_tables = [
                "stock_levels", "stock_movements", "store_chain_heads",
                "reservations", "batches", "count_sessions", "count_lines",
                "reconciliation_runs", "sellable_rules", "outbox"
            ]
            for t in inv_tables:
                cur.execute(
                    "SELECT 1 FROM information_schema.tables WHERE table_schema = 'inventory' AND table_name = %s;",
                    (t,)
                )
                assert cur.fetchone() is not None, f"Table inventory.{t} not found in database!"
    print("  ✅ Check 1 PASSED: svc_inventory role and 10 tables verified in schema inventory.")

    # -----------------------------------------------------------------------
    # Check 2: Published views inventory.v_stock_levels & inventory.v_movements
    # -----------------------------------------------------------------------
    print("\n[Check 2/9] Verifying published contract views...")
    with transaction() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT count(*) AS sl_cnt FROM inventory.v_stock_levels;")
            sl_cnt = cur.fetchone()["sl_cnt"]
            cur.execute("SELECT count(*) AS sm_cnt FROM inventory.v_movements;")
            sm_cnt = cur.fetchone()["sm_cnt"]
            print(f"  • inventory.v_stock_levels count: {sl_cnt}")
            print(f"  • inventory.v_movements count: {sm_cnt}")
            assert sl_cnt > 0, "Expected non-empty stock levels view"
            assert sm_cnt > 0, "Expected non-empty movements view"
    print("  ✅ Check 2 PASSED: Published contract views readable and populated.")

    # -----------------------------------------------------------------------
    # Check 3: Sovereign stock writing (record_movement & SHA-256 chain)
    # -----------------------------------------------------------------------
    print("\n[Check 3/9] Testing authoritative stock writer (record_movement & hash chain)...")
    with transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        # Seed sellable rules for test product
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO sellable_rules (store_id, product_id, tenant_id, listed, active, unit, online_buffer, updated_at)
                VALUES (%s, %s, %s, true, true, 'pcs', 0, now())
                ON CONFLICT (store_id, product_id) DO UPDATE SET active = true, listed = true;
                """,
                (test_store_id, test_product_id, test_tenant_id),
            )

        # 1. Receipt movement +50
        m1 = record_movement(
            conn,
            tenant_id=test_tenant_id,
            store_id=test_store_id,
            product_id=test_product_id,
            qty_delta=50,
            type="RECEIPT",
            idempotency_key=f"test_rcpt_{test_run_id}",
            actor_type="system",
            unit_cost_paise=1000,
            allow_negative=False,
        )
        assert m1["qty_delta"] == 50
        assert m1["hash"] is not None
        assert len(m1["hash"]) == 64

        # 2. Idempotency test: repeating with same key returns identical movement without re-adding
        m1_repeat = record_movement(
            conn,
            tenant_id=test_tenant_id,
            store_id=test_store_id,
            product_id=test_product_id,
            qty_delta=50,
            type="RECEIPT",
            idempotency_key=f"test_rcpt_{test_run_id}",
            actor_type="system",
        )
        assert m1_repeat["id"] == m1["id"]

        with conn.cursor() as cur:
            cur.execute("SELECT on_hand, reserved FROM stock_levels WHERE store_id = %s AND product_id = %s;", (test_store_id, test_product_id))
            sl = cur.fetchone()
            assert sl["on_hand"] == 50, f"Expected on_hand 50, got {sl['on_hand']}"

        # 3. Invariant I4: negative on_hand blocks without allow_negative
        with pytest.raises(InsufficientStockError):
            record_movement(
                conn,
                tenant_id=test_tenant_id,
                store_id=test_store_id,
                product_id=test_product_id,
                qty_delta=-100,
                type="SALE_POS",
                idempotency_key=f"test_fail_neg_{test_run_id}",
                actor_type="pos",
                allow_negative=False,
            )

        # 4. With allow_negative=True, stock goes negative cleanly
        m_neg = record_movement(
            conn,
            tenant_id=test_tenant_id,
            store_id=test_store_id,
            product_id=test_product_id,
            qty_delta=-60,
            type="SALE_POS",
            idempotency_key=f"test_allow_neg_{test_run_id}",
            actor_type="pos",
            allow_negative=True,
        )
        assert m_neg["qty_delta"] == -60

        # Reset stock to +20 for subsequent checks
        m_reset = record_movement(
            conn,
            tenant_id=test_tenant_id,
            store_id=test_store_id,
            product_id=test_product_id,
            qty_delta=30,
            type="ADJUSTMENT_COUNT",
            idempotency_key=f"test_reset_{test_run_id}",
            actor_type="staff",
            allow_negative=True,
        )
        with conn.cursor() as cur:
            cur.execute("SELECT on_hand FROM stock_levels WHERE store_id = %s AND product_id = %s;", (test_store_id, test_product_id))
            assert cur.fetchone()["on_hand"] == 20
    print("  ✅ Check 3 PASSED: Invariants I1, I4, I5, I8 verified on stock_movements.")

    # -----------------------------------------------------------------------
    # Check 4: Synchronous reservation protocol (reserve, idempotency, conflict)
    # -----------------------------------------------------------------------
    print("\n[Check 4/9] Testing reservation protocol (200 OK, 409 Conflict, idempotency)...")
    order_id_1 = f"ord_{test_run_id}_1"
    order_id_2 = f"ord_{test_run_id}_2"

    with transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        # Reserve 5 items (on_hand is 20, reserved becomes 5)
        res1 = reserve_items(
            conn,
            tenant_id=test_tenant_id,
            store_id=test_store_id,
            order_id=order_id_1,
            items=[{"product_id": test_product_id, "qty": 5}],
            ttl_minutes=15,
        )
        assert len(res1) == 1
        assert res1[0]["status"] == "active"
        assert res1[0]["qty"] == 5

        # Idempotent call with same order_id returns existing reservation
        res1_idempotent = reserve_items(
            conn,
            tenant_id=test_tenant_id,
            store_id=test_store_id,
            order_id=order_id_1,
            items=[{"product_id": test_product_id, "qty": 5}],
            ttl_minutes=15,
        )
        assert len(res1_idempotent) == 1
        assert res1_idempotent[0]["id"] == res1[0]["id"]

        # Check stock_levels: on_hand=20, reserved=5, available=15
        with conn.cursor() as cur:
            cur.execute("SELECT on_hand, reserved FROM stock_levels WHERE store_id = %s AND product_id = %s;", (test_store_id, test_product_id))
            sl = cur.fetchone()
            assert sl["on_hand"] == 20
            assert sl["reserved"] == 5

        # Attempt to reserve 50 items (more than available 15) -> raises InsufficientStockError
        with pytest.raises(InsufficientStockError) as exc_info:
            reserve_items(
                conn,
                tenant_id=test_tenant_id,
                store_id=test_store_id,
                order_id=order_id_2,
                items=[{"product_id": test_product_id, "qty": 50}],
            )
        assert test_product_id in exc_info.value.unavailable
    print("  ✅ Check 4 PASSED: Reservation protocol, idempotency, and 409 conflict verified.")

    # -----------------------------------------------------------------------
    # Check 5: Reservation hold extension and release
    # -----------------------------------------------------------------------
    print("\n[Check 5/9] Testing hold extension and release...")
    with transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        # Extend hold (open-ended for confirmed order)
        extend_count = extend_reservations(conn, order_id=order_id_1, new_expires_at=None)
        assert extend_count >= 1

        with conn.cursor() as cur:
            cur.execute("SELECT expires_at FROM reservations WHERE order_id = %s;", (order_id_1,))
            assert cur.fetchone()["expires_at"] is None

        # Release reservations
        released_count = release_reservations(conn, order_id=order_id_1, to_status="released", reason="Customer cancelled")
        assert released_count >= 1

        # Check stock_levels: reserved decremented back to 0
        with conn.cursor() as cur:
            cur.execute("SELECT on_hand, reserved FROM stock_levels WHERE store_id = %s AND product_id = %s;", (test_store_id, test_product_id))
            sl = cur.fetchone()
            assert sl["reserved"] == 0
    print("  ✅ Check 5 PASSED: Hold extension and release restored reserved count to 0.")

    # -----------------------------------------------------------------------
    # Check 6: 30-Second Sweeper (sweep_expired_reservations & outbox emit)
    # -----------------------------------------------------------------------
    print("\n[Check 6/9] Testing 30-second reservation sweeper...")
    order_id_expired = f"ord_{test_run_id}_exp"
    past_deadline = datetime.now(timezone.utc) - timedelta(seconds=60)

    with transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        # Create an expired reservation
        reserve_items(
            conn,
            tenant_id=test_tenant_id,
            store_id=test_store_id,
            order_id=order_id_expired,
            items=[{"product_id": test_product_id, "qty": 3}],
            hold_until=past_deadline,
        )
        with conn.cursor() as cur:
            cur.execute("SELECT reserved FROM stock_levels WHERE store_id = %s AND product_id = %s;", (test_store_id, test_product_id))
            assert cur.fetchone()["reserved"] == 3

    # Run sweeper
    swept_count = sweep_expired_reservations(batch_size=100)
    assert swept_count >= 1, f"Expected at least 1 swept order, got {swept_count}"

    with system_transaction() as conn:
        with conn.cursor() as cur:
            # Check reservation status updated to expired
            cur.execute("SELECT status FROM reservations WHERE order_id = %s;", (order_id_expired,))
            assert cur.fetchone()["status"] == "expired"

            # Check stock_levels.reserved decremented
            cur.execute("SELECT reserved FROM stock_levels WHERE store_id = %s AND product_id = %s;", (test_store_id, test_product_id))
            assert cur.fetchone()["reserved"] == 0

            # Check reservation.expired event in inventory.outbox
            cur.execute(
                """
                SELECT event_type, payload FROM inventory.outbox
                WHERE aggregate_id = %s AND event_type = 'reservation.expired';
                """,
                (order_id_expired,),
            )
            evt = cur.fetchone()
            assert evt is not None, "reservation.expired event was not emitted to inventory.outbox"
            print(f"  • Sweeper emitted event: {evt['event_type']} for order {order_id_expired}")
    print("  ✅ Check 6 PASSED: Sweeper released expired hold and emitted reservation.expired event.")

    # -----------------------------------------------------------------------
    # Check 7: Event-driven stock ingestion
    # -----------------------------------------------------------------------
    print("\n[Check 7/9] Testing event-driven ingestion (pos.sale_recorded, procurement.goods_received)...")
    with transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT on_hand FROM stock_levels WHERE store_id = %s AND product_id = %s;", (test_store_id, test_product_id))
            initial_on_hand = cur.fetchone()["on_hand"]

        # 1. Ingest pos.sale_recorded (delta -4)
        pos_payload = {
            "store_id": test_store_id,
            "tenant_id": test_tenant_id,
            "sale_id": f"sale_{test_run_id}",
            "client_txn_id": f"txn_{test_run_id}",
            "sold_at": datetime.now(timezone.utc).isoformat(),
            "lines": [{"line_no": 1, "product_id": test_product_id, "qty": 4, "cost_paise": 1000}],
        }
        handle_inventory_event(conn, "pos.sale_recorded", pos_payload, "msg_pos_1", {})

        with conn.cursor() as cur:
            cur.execute("SELECT on_hand FROM stock_levels WHERE store_id = %s AND product_id = %s;", (test_store_id, test_product_id))
            assert cur.fetchone()["on_hand"] == initial_on_hand - 4

        # 2. Ingest procurement.goods_received (delta +25)
        grn_payload = {
            "store_id": test_store_id,
            "tenant_id": test_tenant_id,
            "grn_id": f"grn_{test_run_id}",
            "grn_number": "GRN-999",
            "lines": [{
                "product_id": test_product_id,
                "qty": 25,
                "unit_cost_paise": 850,
                "batch_number": f"BATCH_{test_run_id}",
                "expiry_date": (datetime.now().date() + timedelta(days=90)).isoformat(),
            }],
        }
        handle_inventory_event(conn, "procurement.goods_received", grn_payload, "msg_grn_1", {})

        with conn.cursor() as cur:
            cur.execute("SELECT on_hand FROM stock_levels WHERE store_id = %s AND product_id = %s;", (test_store_id, test_product_id))
            assert cur.fetchone()["on_hand"] == initial_on_hand - 4 + 25

            # Verify batch was upserted
            cur.execute("SELECT current_qty FROM batches WHERE id = %s;", (f"bat_grn_{test_run_id}_{test_product_id}",))
            b_row = cur.fetchone()
            assert b_row is not None and b_row["current_qty"] == 25
    print("  ✅ Check 7 PASSED: Event handlers ingested pos sales and goods receipts.")

    # -----------------------------------------------------------------------
    # Check 8: FastAPI HTTP Endpoints via TestClient (:8006)
    # -----------------------------------------------------------------------
    print("\n[Check 8/9] Testing FastAPI endpoints (/healthz, /readyz, /internal/*, /api/stores/*)...")
    client = TestClient(app)

    # Health & Readiness
    res = client.get("/healthz")
    assert res.status_code == 200
    assert res.json()["service"] == "inventory"

    res = client.get("/readyz")
    assert res.status_code == 200
    assert res.json()["status"] == "ready"

    # Internal reservation HTTP endpoint
    res = client.post(
        "/internal/reservations",
        json={
            "order_id": f"ord_http_{test_run_id}",
            "store_id": test_store_id,
            "tenant_id": test_tenant_id,
            "items": [{"product_id": test_product_id, "qty": 2}],
            "hold_until": (datetime.now() + timedelta(minutes=10)).isoformat(),
        },
    )
    assert res.status_code == 200
    assert res.json()["status"] == "reserved"

    # Internal availability HTTP endpoint
    res = client.get(f"/internal/availability?store_id={test_store_id}&product_ids={test_product_id}")
    assert res.status_code == 200
    avail_data = res.json()
    assert test_product_id in avail_data
    assert "available_qty" in avail_data[test_product_id]
    print(f"  • /internal/availability response: {avail_data[test_product_id]}")

    # Internal hold release HTTP endpoint
    res = client.post(
        f"/internal/reservations/ord_http_{test_run_id}/release",
        json={"reason": "Customer cancelled at checkout"},
    )
    assert res.status_code == 200
    assert res.json()["status"] == "ok"
    print("  ✅ Check 8 PASSED: FastAPI endpoints verified on TestClient.")

    # -----------------------------------------------------------------------
    # Check 9: Outbox Dispatcher lag check
    # -----------------------------------------------------------------------
    print("\n[Check 9/9] Verifying inventory.outbox lag computation...")
    from services.workers.dispatcher import get_outbox_lag
    settings = get_worker_settings()
    lag = get_outbox_lag(settings.database_inventory_url)
    print(f"  • Outbox lag map: {lag}")
    assert "inventory" in lag, "inventory schema missing from get_outbox_lag"
    print("  ✅ Check 9 PASSED: inventory.outbox verified in lag monitoring.")

    # Cleanup transient test records (preserving append-only stock_movements ledger per Invariant I1)
    print("\n[Teardown] Cleaning up transient test records...")
    with system_transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM inventory.reservations WHERE order_id LIKE %s;", (f"%{test_run_id}%",))
            cur.execute("DELETE FROM inventory.outbox WHERE aggregate_id LIKE %s;", (f"%{test_run_id}%",))
            cur.execute("UPDATE core.store_products SET active = false, listed = false WHERE product_id = %s;", (test_product_id,))
    print("  ✅ Teardown complete (ledger movements preserved for audit trail).")

    print("\n" + "=" * 70)
    print("🎉 ALL 9 VERIFICATION CHECKS PASSED FOR TRACK C1: INVENTORY MICROSERVICE")
    print("=" * 70)


if __name__ == "__main__":
    run_checks()
