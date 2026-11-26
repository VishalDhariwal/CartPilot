import pytest

from cartpilot_common.db import transaction
from cartpilot_common.errors import ConflictError
from services.orders.app.service import create_customer_order
from services.orders.app.state_machine import (
    ACTOR_CUSTOMER,
    ACTOR_STAFF,
    ACTOR_SYSTEM,
    STATUS_CANCELLED,
    STATUS_COMPLETED,
    STATUS_CONFIRMED,
    STATUS_PICKING,
    STATUS_READY_FOR_PICKUP,
    transition_order,
)
from tests.platform.test_orders_checkout import setup_checkout_store


def test_order_fulfillment_lifecycle_and_stock_conversion(test_db_url):
    """
    Test full state machine progression and verify stock conversion to SALE_ONLINE upon handover.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id, product_id, customer_id, slug = setup_checkout_store(conn, initial_stock=10)

        # 1. Place order (PENDING_PAYMENT)
        order_res = create_customer_order(
            conn,
            customer_id=customer_id,
            store_slug=slug,
            fulfillment="pickup",
            items=[{"product_id": product_id, "qty": 3}],
            idempotency_key="order_flow_001",
        )
        order_id = order_res["order"]["id"]

        # 2. Payment captured -> CONFIRMED (generates pickup code)
        order_confirmed = transition_order(
            conn,
            order_id=order_id,
            to_status=STATUS_CONFIRMED,
            actor_type=ACTOR_SYSTEM,
            note="Payment received",
        )
        pickup_code = order_confirmed.get("pickup_code")
        assert pickup_code is not None
        assert len(pickup_code) == 6

        # 3. Store starts picking
        order_picking = transition_order(
            conn,
            order_id=order_id,
            to_status=STATUS_PICKING,
            actor_type=ACTOR_STAFF,
            actor_id="usr_staff_1",
        )
        assert order_picking["status"] == STATUS_PICKING

        # 4. Store marks ready for pickup
        order_ready = transition_order(
            conn,
            order_id=order_id,
            to_status=STATUS_READY_FOR_PICKUP,
            actor_type=ACTOR_STAFF,
            actor_id="usr_staff_1",
        )
        assert order_ready["status"] == STATUS_READY_FOR_PICKUP

        # 5. Handover with invalid pickup code fails
        with pytest.raises(ConflictError):
            transition_order(
                conn,
                order_id=order_id,
                to_status=STATUS_COMPLETED,
                actor_type=ACTOR_STAFF,
                actor_id="usr_staff_1",
                pickup_code="000000",
            )

        # 6. Handover with correct pickup code succeeds & converts reservations
        order_completed = transition_order(
            conn,
            order_id=order_id,
            to_status=STATUS_COMPLETED,
            actor_type=ACTOR_STAFF,
            actor_id="usr_staff_1",
            pickup_code=pickup_code,
        )
        assert order_completed["status"] == STATUS_COMPLETED

        # 7. Verify inventory movements and balances
        with conn.cursor() as cur:
            # Reservation status must be converted
            cur.execute(
                "SELECT status FROM reservations WHERE order_id = %s;",
                (order_id,),
            )
            assert cur.fetchone()["status"] == "converted"

            # Stock levels: on_hand was 10, now 7 (10 - 3); reserved was 3, now 0
            cur.execute(
                "SELECT on_hand, reserved FROM stock_levels WHERE store_id = %s AND product_id = %s;",
                (store_id, product_id),
            )
            sl = cur.fetchone()
            assert sl["on_hand"] == 7
            assert sl["reserved"] == 0

            # Movement ledger: must have a SALE_ONLINE movement for -3
            cur.execute(
                "SELECT type, qty_delta, ref_id FROM stock_movements WHERE store_id = %s AND ref_id = %s;",
                (store_id, order_id),
            )
            mov = cur.fetchone()
            assert mov is not None
            assert mov["type"] == "SALE_ONLINE"
            assert mov["qty_delta"] == -3


def test_order_cancellation_releases_reservation(test_db_url):
    """
    Test customer cancelling order before picking releases reservations back to available stock.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id, product_id, customer_id, slug = setup_checkout_store(conn, initial_stock=8)

        order_res = create_customer_order(
            conn,
            customer_id=customer_id,
            store_slug=slug,
            fulfillment="pickup",
            items=[{"product_id": product_id, "qty": 2}],
            idempotency_key="order_cancel_001",
        )
        order_id = order_res["order"]["id"]

        # Cancel order
        transition_order(
            conn,
            order_id=order_id,
            to_status=STATUS_CANCELLED,
            actor_type=ACTOR_CUSTOMER,
            actor_id=customer_id,
            note="Changed mind",
        )

        with conn.cursor() as cur:
            # Reservation released
            cur.execute("SELECT status FROM reservations WHERE order_id = %s;", (order_id,))
            assert cur.fetchone()["status"] == "cancelled"

            # Reserved units restored to 0, on_hand still 8
            cur.execute(
                "SELECT on_hand, reserved FROM stock_levels WHERE store_id = %s AND product_id = %s;",
                (store_id, product_id),
            )
            sl = cur.fetchone()
            assert sl["on_hand"] == 8
            assert sl["reserved"] == 0
