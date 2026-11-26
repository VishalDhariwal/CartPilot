import pytest
from unittest.mock import patch

from cartpilot_common.db import transaction
from services.orders.app.service import (
    create_customer_order,
    handle_payment_captured,
    handle_payment_failed,
)
from services.orders.app.state_machine import (
    STATUS_CONFIRMED,
    STATUS_EXPIRED,
    STATUS_FAILED_STOCK,
    STATUS_PENDING_PAYMENT,
    transition_order,
    ACTOR_SYSTEM,
)
from services.inventory.app.service import record_movement
from tests.platform.test_orders_checkout import setup_checkout_store


def test_payment_captured_normal_transition(test_db_url):
    """
    Test 8: Normal payment capture transitions PENDING_PAYMENT to CONFIRMED.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id, product_id, customer_id, slug = setup_checkout_store(conn, initial_stock=10)

        order_res = create_customer_order(
            conn,
            customer_id=customer_id,
            store_slug=slug,
            fulfillment="pickup",
            items=[{"product_id": product_id, "qty": 1}],
            idempotency_key="pay_test_001",
        )
        order_id = order_res["order"]["id"]

        # Call payment captured handler
        res = handle_payment_captured(
            conn,
            razorpay_order_id="order_mock_test",
            payment_id="pay_mock_123",
            custom_order_id=order_id,
        )
        assert res["status"] == "confirmed"

        with conn.cursor() as cur:
            cur.execute("SELECT status, payment_status, pickup_code FROM orders WHERE id = %s;", (order_id,))
            o = cur.fetchone()
            assert o["status"] == STATUS_CONFIRMED
            assert o["payment_status"] == "paid"
            assert o["pickup_code"] is not None


def test_late_payment_re_reserve_success(test_db_url):
    """
    Test 8: Late payment captured on EXPIRED order where stock is still available
    successfully re-reserves stock and transitions to CONFIRMED.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id, product_id, customer_id, slug = setup_checkout_store(conn, initial_stock=10)

        order_res = create_customer_order(
            conn,
            customer_id=customer_id,
            store_slug=slug,
            fulfillment="pickup",
            items=[{"product_id": product_id, "qty": 1}],
            idempotency_key="pay_late_avail",
        )
        order_id = order_res["order"]["id"]

        # Order expires
        transition_order(
            conn,
            order_id=order_id,
            to_status=STATUS_EXPIRED,
            actor_type=ACTOR_SYSTEM,
            note="Hold expired",
        )

        # Late payment arrives while 10 units are still on hand
        res = handle_payment_captured(
            conn,
            razorpay_order_id="order_late_rzp",
            payment_id="pay_late_123",
            custom_order_id=order_id,
        )
        assert res["status"] == "re_reserved_and_confirmed"

        with conn.cursor() as cur:
            cur.execute("SELECT status, payment_status FROM orders WHERE id = %s;", (order_id,))
            o = cur.fetchone()
            assert o["status"] == STATUS_CONFIRMED
            assert o["payment_status"] == "paid"


def test_late_payment_stock_gone_triggers_failed_stock_and_refund(test_db_url):
    """
    Test 8: Late payment captured on EXPIRED order where stock was sold out in the meantime
    transitions to FAILED_STOCK and initiates a customer refund.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id, product_id, customer_id, slug = setup_checkout_store(conn, initial_stock=2)

        order_res = create_customer_order(
            conn,
            customer_id=customer_id,
            store_slug=slug,
            fulfillment="pickup",
            items=[{"product_id": product_id, "qty": 2}],
            idempotency_key="pay_late_empty",
        )
        order_id = order_res["order"]["id"]

        # Order expires (releases 2 units)
        transition_order(
            conn,
            order_id=order_id,
            to_status=STATUS_EXPIRED,
            actor_type=ACTOR_SYSTEM,
            note="Hold expired",
        )

        # Someone else buys the last 2 units at counter
        record_movement(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            product_id=product_id,
            qty_delta=-2,
            type="SALE_POS",
            idempotency_key="pos_bought_all",
            actor_type="pos",
        )

        # Now late payment arrives; stock is 0
        with patch("services.orders.app.service.refund_payment") as mock_refund:
            mock_refund.return_value = {"refund_id": "rfnd_test_01", "status": "processed"}

            res = handle_payment_captured(
                conn,
                razorpay_order_id="order_late_rzp2",
                payment_id="pay_late_456",
                custom_order_id=order_id,
            )
            assert res["status"] == "failed_stock_refunded"
            assert mock_refund.called

        with conn.cursor() as cur:
            cur.execute("SELECT status, payment_status FROM orders WHERE id = %s;", (order_id,))
            o = cur.fetchone()
            assert o["status"] == STATUS_FAILED_STOCK
            assert o["payment_status"] == "refund_pending"
