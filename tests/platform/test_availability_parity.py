import random
import pytest

from cartpilot_common.availability import compute_availability, effective_buffer


def test_availability_parity_1000_combinations():
    """
    Test 10: Availability Parity
    Verifies that for 1,000 randomized configurations of:
    (on_hand, reserved, buffer, max_online_qty, listed, store_status, requested_qty)
    the Python compute_availability().available_qty >= qty rule mathematically
    matches the reservation UPDATE SQL WHERE clause.
    """
    random.seed(42)

    for i in range(1000):
        on_hand = random.randint(-10, 100)
        reserved = random.randint(0, 50)
        buf = random.randint(0, 5)
        has_max_online = random.choice([True, False])
        max_online_qty = random.randint(5, 50) if has_max_online else None
        listed = random.choice([True, True, False]) # bias towards True
        active = random.choice([True, True, False])
        store_status = random.choice(["live", "paused", "draft"])
        qty = random.randint(1, 10)

        # 1. Python calculation
        store = {"status": store_status, "settings": {"default_online_buffer": buf}}
        store_product = {
            "listed": listed,
            "active": active,
            "online_buffer": buf,
            "max_online_qty": max_online_qty,
        }
        category = {"restricted": False, "default_online_buffer": buf, "few_left_threshold": 5}
        stock_level = {"on_hand": on_hand, "reserved": reserved}
        product = {"unit": "piece"}

        avail_result = compute_availability(
            store=store,
            store_product=store_product,
            category=category,
            stock_level=stock_level,
            product=product,
        )

        can_reserve_python = (
            avail_result.available_qty >= qty
            and listed
            and active
        )

        # 2. SQL WHERE clause logic from reserve_items:
        # sp.listed AND sp.active
        # AND (sl.on_hand - sl.reserved - %(buffer)s) >= %(qty)s
        # AND (sp.max_online_qty IS NULL OR sl.reserved + %(qty)s <= sp.max_online_qty)
        cond_listed_active = listed and active
        cond_buffer = (on_hand - reserved - buf) >= qty
        cond_max_online = (max_online_qty is None) or (reserved + qty <= max_online_qty)

        can_reserve_sql = cond_listed_active and cond_buffer and cond_max_online

        assert can_reserve_python == can_reserve_sql, (
            f"Parity mismatch at iteration {i}!\n"
            f"Params: on_hand={on_hand}, reserved={reserved}, buffer={buf}, max_online={max_online_qty}, "
            f"listed={listed}, active={active}, qty={qty}\n"
            f"Python: avail_qty={avail_result.available_qty} -> can_reserve={can_reserve_python}\n"
            f"SQL: buffer_ok={cond_buffer}, max_online_ok={cond_max_online} -> can_reserve={can_reserve_sql}"
        )
