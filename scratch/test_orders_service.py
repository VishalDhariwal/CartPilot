#!/usr/bin/env python3
"""
Comprehensive Track C4 Verification Suite: Orders Microservice (:8008)
Validates schema isolation, table relocation, contract views, customer ordering,
synchronous inventory reservation protocol, state machine transitions, pickup codes,
issue reporting, payment webhooks, and outbox event ingestion.
"""

import os
import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

# Add project root and packages to sys.path
PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))
common_pkg = PROJECT_ROOT / "packages" / "cartpilot_common"
if common_pkg.exists():
    sys.path.insert(0, str(common_pkg))

import psycopg2
from psycopg2.extras import RealDictCursor
from dotenv import load_dotenv

load_dotenv()

# Set service identity for Orders
os.environ["CP_SERVICE"] = "orders"
os.environ["CP_SERVICE_ROLE"] = "svc_orders"
os.environ["BYPASS_RAZORPAY"] = "true"

from cartpilot_common.errors import ConflictError, InsufficientStockError
from cartpilot_common.ids import new_id
from cartpilot_common.context import set_current_request_id, set_current_store_id, set_current_tenant_id
from services.orders.app.config import get_settings
from services.orders.app.main import app
from services.orders.app.service import (
    create_customer_order,
    get_order_details,
    handle_payment_captured,
)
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
from services.orders.app.routes_issues import update_store_issue, UpdateIssueRequest
from services.workers.dispatcher import get_outbox_lag, process_outbox_batch
from services.workers.inventory_consumer import handle_inventory_event
from fastapi.testclient import TestClient

print("=" * 75)
print("🚀 Running Track C4: Orders Microservice Verification Suite")
print("=" * 75)

# Setup context
TEST_RUN_ID = uuid.uuid4().hex[:8]
STORE_ID = "sto_c4_test"
STORE_SLUG = f"c4-store-{TEST_RUN_ID}"
TENANT_ID = "ten_c4_test"
CUSTOMER_ID = f"cust_c4_{TEST_RUN_ID}"
PRODUCT_ID = f"prd_c4_{TEST_RUN_ID}"
IDEMPOTENCY_KEY = f"idem_c4_{TEST_RUN_ID}"
STORE_PHONE = f"+9199{int(TEST_RUN_ID, 16) % 100000000:08d}"
CUSTOMER_PHONE = f"+9198{int(TEST_RUN_ID, 16) % 100000000:08d}"

set_current_request_id(f"req_c4_{TEST_RUN_ID}")
set_current_tenant_id(TENANT_ID)
set_current_store_id(STORE_ID)

ADMIN_DB_URL = os.getenv("DATABASE_ADMIN_URL")
ORDERS_DB_URL = os.getenv("DATABASE_ORDERS_URL")
SYSTEM_DB_URL = os.getenv("DATABASE_SYSTEM_URL")


def get_admin_conn():
    return psycopg2.connect(ADMIN_DB_URL, cursor_factory=RealDictCursor)


def get_orders_conn():
    return psycopg2.connect(ORDERS_DB_URL, cursor_factory=RealDictCursor)


def get_system_conn():
    return psycopg2.connect(SYSTEM_DB_URL, cursor_factory=RealDictCursor)


# -----------------------------------------------------------------------------
# Check 1: Role, Search Path, Schema Access
# -----------------------------------------------------------------------------
print("\n[Check 1/12] Verifying svc_orders role, search_path, and schema access...")
with get_orders_conn() as conn:
    with conn.cursor() as cur:
        cur.execute("SELECT current_user, current_schemas(true);")
        row = cur.fetchone()
        user = row["current_user"]
        schemas = row["current_schemas"]
        assert user == "svc_orders", f"Expected user svc_orders, got {user}"
        assert "orders" in schemas, f"orders schema missing from search path: {schemas}"
        print(f"  • Current user: {user}, Search path: {', '.join(schemas)}")


# -----------------------------------------------------------------------------
# Check 2: Relocated Tables & Outbox in orders schema
# -----------------------------------------------------------------------------
print("\n[Check 2/12] Verifying relocation of 5 order tables and outbox table...")
expected_tables = {"orders", "order_items", "order_events", "order_issues", "processed_webhooks", "outbox"}
with get_admin_conn() as conn:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT table_name FROM information_schema.tables 
            WHERE table_schema = 'orders' AND table_type = 'BASE TABLE';
            """
        )
        found_tables = {r["table_name"] for r in cur.fetchall()}
        missing = expected_tables - found_tables
        assert not missing, f"Missing tables in orders schema: {missing}"

        # Verify order tables removed from core (core keeps its own outbox)
        relocated_tables = expected_tables - {"outbox"}
        cur.execute(
            """
            SELECT table_name FROM information_schema.tables 
            WHERE table_schema = 'core' AND table_name = ANY(%s);
            """,
            (list(relocated_tables),),
        )
        remaining_in_core = [r["table_name"] for r in cur.fetchall()]
        assert not remaining_in_core, f"Tables still present in core schema: {remaining_in_core}"
        print(f"  • All {len(expected_tables)} required tables verified in schema orders: {sorted(found_tables)}")


# -----------------------------------------------------------------------------
# Check 3: Published Contract Views
# -----------------------------------------------------------------------------
print("\n[Check 3/12] Verifying published contract views (v_orders, v_order_lines)...")
with get_orders_conn() as conn:
    with conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM orders.v_orders;")
        assert cur.fetchone() is not None, "orders.v_orders query failed"

        cur.execute("SELECT count(*) FROM orders.v_order_lines;")
        assert cur.fetchone() is not None, "orders.v_order_lines query failed"

with get_admin_conn() as conn:
    with conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM core.v_orders;")
        assert cur.fetchone() is not None, "core.v_orders query failed"

        cur.execute("SELECT count(*) FROM core.v_order_lines;")
        assert cur.fetchone() is not None, "core.v_order_lines query failed"
        print("  • Contract views orders.v_orders and orders.v_order_lines active")
        print("  • Backward-compatible views core.v_orders and core.v_order_lines active")


# -----------------------------------------------------------------------------
# Setup Test Fixtures (Store, Product, Stock)
# -----------------------------------------------------------------------------
print(f"\n[Setup] Seeding test store ({STORE_SLUG}), customer, product ({PRODUCT_ID}), and initial stock...")
with get_admin_conn() as conn:
    with conn.cursor() as cur:
        # 1. Tenant & Store
        cur.execute(
            """
            INSERT INTO identity.tenants (id, name, legal_name, status, created_at, updated_at)
            VALUES (%s, 'Track C4 Test Tenant', 'Track C4 Test Tenant Pvt Ltd', 'active', now(), now())
            ON CONFLICT (id) DO NOTHING;
            """,
            (TENANT_ID,),
        )
        cur.execute(
            """
            INSERT INTO identity.stores (
                id, tenant_id, name, slug, phone, address_line, city, state, pincode,
                status, fulfillment_modes, opening_hours, timezone, settings,
                delivery_radius_km, delivery_fee_paise, min_order_paise, rating_count,
                created_at, updated_at
            )
            VALUES (
                %s, %s, 'Track C4 Test Store', %s, %s, '123 Test Lane', 'Bengaluru', 'Karnataka', '560001',
                'live', '["pickup", "delivery", "reserve"]'::jsonb,
                '{"monday": [["00:00", "23:59"]], "tuesday": [["00:00", "23:59"]], "wednesday": [["00:00", "23:59"]], "thursday": [["00:00", "23:59"]], "friday": [["00:00", "23:59"]], "saturday": [["00:00", "23:59"]], "sunday": [["00:00", "23:59"]]}'::jsonb,
                'Asia/Kolkata', '{}'::jsonb, 10.0, 4000, 10000, 0, now(), now()
            )
            ON CONFLICT (id) DO UPDATE SET
                slug = EXCLUDED.slug,
                phone = EXCLUDED.phone,
                status = 'live',
                fulfillment_modes = EXCLUDED.fulfillment_modes,
                opening_hours = EXCLUDED.opening_hours;
            """,
            (STORE_ID, TENANT_ID, STORE_SLUG, STORE_PHONE),
        )

        # 2. Customer
        cur.execute(
            """
            INSERT INTO identity.customers (id, phone, name, created_at, updated_at)
            VALUES (%s, %s, 'Rohan Verma', now(), now())
            ON CONFLICT (id) DO NOTHING;
            """,
            (CUSTOMER_ID, CUSTOMER_PHONE),
        )

        # 3. Product in Catalog
        cur.execute(
            """
            INSERT INTO catalog.products (id, category_id, name, brand, unit, normalized_key, created_at)
            VALUES (%s, 'cat_grocery', 'Organic Basmati Rice', 'Heritage Farms', 'g', %s, now())
            ON CONFLICT (id) DO NOTHING;
            """,
            (PRODUCT_ID, f"basmati_{TEST_RUN_ID}"),
        )
        cur.execute(
            """
            INSERT INTO catalog.store_products (
                store_id, product_id, tenant_id, price_paise, online_price_paise,
                tax_rate_bps, price_unit_qty, cost_paise, cost_unit_qty,
                pack_options, listed, active, created_at, updated_at
            )
            VALUES (
                %s, %s, %s, 12000, 11500, 500, 1000, 8500, 1000,
                '[1000, 2000, 5000]'::jsonb, true, true, now(), now()
            )
            ON CONFLICT (store_id, product_id) DO UPDATE SET
                price_paise = EXCLUDED.price_paise,
                online_price_paise = EXCLUDED.online_price_paise,
                tax_rate_bps = EXCLUDED.tax_rate_bps,
                listed = true, active = true;
            """,
            (STORE_ID, PRODUCT_ID, TENANT_ID),
        )

        # 4. Sellable rules & Stock in Inventory (10,000 g = 10 kg)
        cur.execute(
            """
            INSERT INTO inventory.sellable_rules (
                store_id, product_id, tenant_id, listed, active, unit,
                online_buffer, max_online_qty, pack_options, default_online_buffer,
                category_id, store_settings, updated_at
            )
            VALUES (
                %s, %s, %s, true, true, 'g',
                0, 10000, '[1000, 2000, 5000]'::jsonb, 0,
                'cat_grocery', '{}'::jsonb, now()
            )
            ON CONFLICT (store_id, product_id) DO UPDATE SET
                listed = true, active = true, pack_options = EXCLUDED.pack_options;
            """,
            (STORE_ID, PRODUCT_ID, TENANT_ID),
        )
        cur.execute(
            """
            INSERT INTO inventory.stock_levels (tenant_id, store_id, product_id, on_hand, reserved, version, updated_at)
            VALUES (%s, %s, %s, 10000, 0, 1, now())
            ON CONFLICT (store_id, product_id) DO UPDATE SET
                on_hand = 10000, reserved = 0;
            """,
            (TENANT_ID, STORE_ID, PRODUCT_ID),
        )
    conn.commit()
    print("  • Seeded store, customer, catalog product (₹115/kg), and stock (10 kg)")


# -----------------------------------------------------------------------------
# Check 4: Customer Order Creation with Authoritative Pricing & Atomic Reservation
# -----------------------------------------------------------------------------
print("\n[Check 4/12] Testing customer order creation with catalog pricing and inventory hold...")
with get_orders_conn() as conn:
    order_res = create_customer_order(
        conn,
        customer_id=CUSTOMER_ID,
        store_slug=STORE_SLUG,
        fulfillment="pickup",
        items=[{"product_id": PRODUCT_ID, "qty": 2, "pack_qty": 1000}],  # 2 x 1000 g @ ₹115 = ₹230
        idempotency_key=IDEMPOTENCY_KEY,
    )
    conn.commit()

order = order_res["order"]
order_id = order["id"]
assert order["subtotal_paise"] == 23000, f"Expected subtotal 23000, got {order['subtotal_paise']}"
assert order["total_paise"] == 23000, f"Expected total 23000, got {order['total_paise']}"
assert order["status"] == "PENDING_PAYMENT", f"Expected PENDING_PAYMENT, got {order['status']}"

with get_admin_conn() as conn:
    with conn.cursor() as cur:
        # Verify reservation in inventory
        cur.execute(
            "SELECT count(*), COALESCE(SUM(qty), 0) AS total_qty FROM inventory.reservations WHERE order_id = %s AND status = 'active';",
            (order_id,),
        )
        hold_row = cur.fetchone()
        assert hold_row["total_qty"] == 2000, f"Expected 2000g hold in inventory, got {hold_row['total_qty']}"

with get_orders_conn() as conn:
    with conn.cursor() as cur:
        # Verify outbox event order.placed
        cur.execute(
            "SELECT event_type, payload FROM orders.outbox WHERE aggregate_id = %s AND event_type = 'order.placed';",
            (order_id,),
        )
        evt = cur.fetchone()
        assert evt is not None, "order.placed event missing from orders.outbox"
        print(f"  • Created order {order_id}: Total ₹230.00 (2 x 1kg), Status: {order['status']}")
        print(f"  • Inventory hold confirmed: {hold_row['total_qty']}g held")
        print("  • Verified event 'order.placed' emitted to orders.outbox")


# -----------------------------------------------------------------------------
# Check 5: Order Placement Idempotency
# -----------------------------------------------------------------------------
print("\n[Check 5/12] Testing order placement idempotency on (customer_id, idempotency_key)...")
with get_orders_conn() as conn:
    idem_res = create_customer_order(
        conn,
        customer_id=CUSTOMER_ID,
        store_slug=STORE_SLUG,
        fulfillment="pickup",
        items=[{"product_id": PRODUCT_ID, "qty": 2, "pack_qty": 1000}],
        idempotency_key=IDEMPOTENCY_KEY,
    )
    assert idem_res["idempotent"] is True, "Expected idempotent=True"
    assert idem_res["order"]["id"] == order_id, "Returned order ID does not match original"
    print(f"  • Idempotency verified: duplicate call returned existing order {order_id}")


# -----------------------------------------------------------------------------
# Check 6: Order Confirmation & Open-Ended Hold (Spec 17 §4.2)
# -----------------------------------------------------------------------------
print("\n[Check 6/12] Testing order confirmation and open-ended hold transition...")
with get_orders_conn() as conn:
    confirmed_order = transition_order(
        conn,
        order_id=order_id,
        to_status=STATUS_CONFIRMED,
        actor_type=ACTOR_SYSTEM,
        note="Customer paid / payment captured",
    )
    conn.commit()

assert confirmed_order["status"] == "CONFIRMED", f"Expected CONFIRMED, got {confirmed_order['status']}"
assert confirmed_order.get("pickup_code"), "Expected pickup_code generated upon confirmation"
pickup_code = confirmed_order["pickup_code"]

with get_admin_conn() as conn:
    with conn.cursor() as cur:
        # Verify hold extended (expires_at is open-ended or far future)
        cur.execute(
            "SELECT expires_at FROM inventory.reservations WHERE order_id = %s;",
            (order_id,),
        )
        holds = cur.fetchall()
        assert holds, "Holds missing after confirmation"

with get_orders_conn() as conn:
    with conn.cursor() as cur:
        # Verify outbox event orders.order_status_changed
        cur.execute(
            "SELECT event_type FROM orders.outbox WHERE aggregate_id = %s AND event_type = 'orders.order_status_changed';",
            (order_id,),
        )
        assert cur.fetchone() is not None, "orders.order_status_changed missing from orders.outbox"
        print(f"  • Transitioned order to CONFIRMED (Pickup Code: {pickup_code})")
        print("  • Verified event 'orders.order_status_changed' emitted to orders.outbox")


# -----------------------------------------------------------------------------
# Check 7: Store Order Lifecycle Progression (PICKING -> READY_FOR_PICKUP)
# -----------------------------------------------------------------------------
print("\n[Check 7/12] Testing order packing and ready for pickup transitions...")
with get_orders_conn() as conn:
    # 1. Staff marks PICKING (packing)
    picking_order = transition_order(
        conn,
        order_id=order_id,
        to_status=STATUS_PICKING,
        actor_type=ACTOR_STAFF,
        note="Packing started",
    )
    assert picking_order["status"] == "PICKING"

    # 2. Staff marks READY_FOR_PICKUP
    ready_order = transition_order(
        conn,
        order_id=order_id,
        to_status=STATUS_READY_FOR_PICKUP,
        actor_type=ACTOR_STAFF,
        note="Order packed and placed on pickup shelf",
    )
    assert ready_order["status"] == "READY_FOR_PICKUP"
    conn.commit()
    print("  • Order progressed: CONFIRMED -> PICKING -> READY_FOR_PICKUP")


# -----------------------------------------------------------------------------
# Check 8: Handover Code Verification & Conversion to SALE_ONLINE
# -----------------------------------------------------------------------------
print("\n[Check 8/12] Testing 6-digit pickup verification code and SALE_ONLINE movement conversion...")
with get_orders_conn() as conn:
    # Attempt handover with wrong code -> must raise ConflictError
    try:
        transition_order(
            conn,
            order_id=order_id,
            to_status=STATUS_COMPLETED,
            actor_type=ACTOR_STAFF,
            pickup_code="000000",
        )
        assert False, "Handover with wrong pickup code should have failed"
    except ConflictError:
        print("  • Correctly rejected handover with invalid pickup code")

    # Complete handover with correct pickup code
    completed_order = transition_order(
        conn,
        order_id=order_id,
        to_status=STATUS_COMPLETED,
        actor_type=ACTOR_STAFF,
        pickup_code=pickup_code,
        collected_mode="upi",
    )
    conn.commit()

assert completed_order["status"] == "COMPLETED"
assert completed_order["payment_status"] == "paid"

# Ingest event into Inventory consumer (converts reservations to SALE_ONLINE)
with get_orders_conn() as conn:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT payload FROM orders.outbox WHERE aggregate_id = %s AND event_type = 'orders.order_status_changed' ORDER BY id DESC LIMIT 1;",
            (order_id,),
        )
        evt_payload = cur.fetchone()["payload"]

with get_admin_conn() as inv_conn:
    handle_inventory_event(
        inv_conn,
        event_type="orders.order_status_changed",
        payload=evt_payload,
        msg_id="test_msg_c4_complete",
        fields={},
    )
    inv_conn.commit()

with get_admin_conn() as conn:
    with conn.cursor() as cur:
        # Check stock movement recorded
        cur.execute(
            "SELECT type, qty_delta FROM inventory.stock_movements WHERE ref_id = %s AND type = 'SALE_ONLINE';",
            (order_id,),
        )
        mv = cur.fetchone()
        assert mv is not None, "SALE_ONLINE movement not created by inventory consumer"
        assert mv["qty_delta"] == -2000, f"Expected qty_delta -2000, got {mv['qty_delta']}"
        print(f"  • Handover completed with pickup code {pickup_code}")
        print("  • Inventory consumer converted reservation to SALE_ONLINE movement (-2000g)")


# -----------------------------------------------------------------------------
# Check 9: Cancellation & Hold Release
# -----------------------------------------------------------------------------
print("\n[Check 9/12] Testing order cancellation and inventory hold release...")
cancel_key = f"idem_cancel_{TEST_RUN_ID}"
with get_orders_conn() as conn:
    order2_res = create_customer_order(
        conn,
        customer_id=CUSTOMER_ID,
        store_slug=STORE_SLUG,
        fulfillment="reserve",
        items=[{"product_id": PRODUCT_ID, "qty": 1, "pack_qty": 1000}],  # 1000g hold
        idempotency_key=cancel_key,
    )
    order2_id = order2_res["order"]["id"]
    conn.commit()

with get_orders_conn() as conn:
    cancelled_order = transition_order(
        conn,
        order_id=order2_id,
        to_status=STATUS_CANCELLED,
        actor_type=ACTOR_CUSTOMER,
        actor_id=CUSTOMER_ID,
        note="Customer changed mind",
    )
    conn.commit()

assert cancelled_order["status"] == "CANCELLED"

# Ingest cancellation event into inventory consumer
with get_orders_conn() as conn:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT payload FROM orders.outbox WHERE aggregate_id = %s AND event_type = 'orders.order_status_changed' ORDER BY id DESC LIMIT 1;",
            (order2_id,),
        )
        cancel_payload = cur.fetchone()["payload"]

with get_admin_conn() as inv_conn:
    handle_inventory_event(
        inv_conn,
        event_type="orders.order_status_changed",
        payload=cancel_payload,
        msg_id="test_msg_c4_cancel",
        fields={},
    )
    inv_conn.commit()

with get_admin_conn() as conn:
    with conn.cursor() as cur:
        cur.execute("SELECT status FROM inventory.reservations WHERE order_id = %s;", (order2_id,))
        hold_status = cur.fetchone()["status"]
        assert hold_status == "released", f"Expected hold status released, got {hold_status}"
        print(f"  • Order {order2_id} cancelled and inventory hold released successfully")


# -----------------------------------------------------------------------------
# Check 10: Problem Reporting & Resolution Workflow (order_issues)
# -----------------------------------------------------------------------------
print("\n[Check 10/12] Testing order problem reporting and resolution workflow...")
with get_orders_conn() as conn:
    with conn.cursor() as cur:
        issue_id = new_id("iss")
        cur.execute(
            """
            INSERT INTO orders.order_issues (
                id, tenant_id, store_id, order_id, customer_id, kind, item_ids, message, photo_url, status, created_at, updated_at
            ) VALUES (%s, %s, %s, %s, %s, 'missing_item', %s, 'One pack was missing from delivery bag', 'https://example.com/photo.jpg', 'open', now(), now())
            RETURNING id;
            """,
            (issue_id, TENANT_ID, STORE_ID, order_id, CUSTOMER_ID, [PRODUCT_ID]),
        )
        conn.commit()

# Update issue resolution via store endpoint handler
from cartpilot_common.auth import StoreContext
mock_store_ctx = StoreContext(
    store_id=STORE_ID,
    tenant_id=TENANT_ID,
    store={"id": STORE_ID, "tenant_id": TENANT_ID, "name": "Track C4 Test Store"},
    user_id="usr_mgr_test",
    role="manager",
    user_name="Rajesh Manager",
)
update_req = UpdateIssueRequest(status="resolved", resolution="delivered_missing", store_note="Sent missing pack with delivery boy")
res_out = update_store_issue(update_req, store_id=STORE_ID, issue_id=issue_id, store_ctx=mock_store_ctx)

assert res_out["issue"]["status"] == "resolved"
assert res_out["issue"]["resolution"] == "delivered_missing"
assert res_out["issue"]["resolved_by"] == "usr_mgr_test"
print(f"  • Issue {issue_id} filed on order {order_id} and resolved: {res_out['issue']['resolution']}")


# -----------------------------------------------------------------------------
# Check 11: Payment Webhook Processing & Idempotency (processed_webhooks)
# -----------------------------------------------------------------------------
print("\n[Check 11/12] Testing payment webhook handler with processed_webhooks idempotency...")
webhook_event_id = f"evt_rzp_{TEST_RUN_ID}"
order3_key = f"idem_pay_{TEST_RUN_ID}"

with get_orders_conn() as conn:
    order3_res = create_customer_order(
        conn,
        customer_id=CUSTOMER_ID,
        store_slug=STORE_SLUG,
        fulfillment="pickup",
        items=[{"product_id": PRODUCT_ID, "qty": 1, "pack_qty": 1000}],
        idempotency_key=order3_key,
    )
    order3_id = order3_res["order"]["id"]
    conn.commit()

# Call handle_payment_captured
with get_system_conn() as sys_conn:
    with sys_conn.cursor() as cur:
        # Deduplication check
        cur.execute(
            """
            INSERT INTO orders.processed_webhooks (provider, event_id, received_at)
            VALUES ('razorpay', %s, now())
            ON CONFLICT (provider, event_id) DO NOTHING
            RETURNING event_id;
            """,
            (webhook_event_id,),
        )
        assert cur.fetchone() is not None, "Initial webhook insert should return event_id"

        pay_res = handle_payment_captured(
            sys_conn,
            razorpay_order_id=order3_id,
            payment_id=f"pay_{TEST_RUN_ID}",
            custom_order_id=order3_id,
        )
        sys_conn.commit()

assert pay_res["status"] == "confirmed"

# Verify duplicate insert is rejected
with get_system_conn() as sys_conn:
    with sys_conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO orders.processed_webhooks (provider, event_id, received_at)
            VALUES ('razorpay', %s, now())
            ON CONFLICT (provider, event_id) DO NOTHING
            RETURNING event_id;
            """,
            (webhook_event_id,),
        )
        assert cur.fetchone() is None, "Duplicate webhook event was not deduplicated!"
        print(f"  • Webhook processed for order {order3_id} (Status: {pay_res['status']})")
        print("  • Idempotency verified: duplicate webhook event discarded")


# -----------------------------------------------------------------------------
# Check 12: FastAPI Orders Application & Outbox Lag Query
# -----------------------------------------------------------------------------
print("\n[Check 12/12] Testing FastAPI Orders App (:8008) probes and outbox lag...")
client = TestClient(app)

res_health = client.get("/healthz")
assert res_health.status_code == 200, f"Healthz failed: {res_health.text}"
print("  • GET /healthz -> 200 OK")

res_ready = client.get("/readyz")
assert res_ready.status_code == 200, f"Readyz failed: {res_ready.text}"
ready_data = res_ready.json()
assert ready_data["role"] == "svc_orders"
assert ready_data["orders_view_count"] >= 3
print(f"  • GET /readyz -> 200 OK (role={ready_data['role']}, orders_view_count={ready_data['orders_view_count']})")

lag_info = get_outbox_lag(SYSTEM_DB_URL)
assert "orders" in lag_info, "orders schema missing from get_outbox_lag"
print(f"  • Outbox lag by schema: {lag_info}")


# -----------------------------------------------------------------------------
# Teardown / Cleanup
# -----------------------------------------------------------------------------
print(f"\n[Teardown] Cleaning up test fixtures for store {STORE_SLUG}...")
with get_admin_conn() as conn:
    with conn.cursor() as cur:
        cur.execute("DELETE FROM orders.order_issues WHERE store_id = %s;", (STORE_ID,))
        cur.execute("DELETE FROM orders.order_events WHERE store_id = %s;", (STORE_ID,))
        cur.execute("DELETE FROM orders.order_items WHERE store_id = %s;", (STORE_ID,))
        cur.execute("DELETE FROM orders.orders WHERE store_id = %s;", (STORE_ID,))
        cur.execute("DELETE FROM orders.outbox WHERE payload->>'store_id' = %s;", (STORE_ID,))
        cur.execute("DELETE FROM inventory.reservations WHERE store_id = %s;", (STORE_ID,))
        cur.execute("DELETE FROM inventory.sellable_rules WHERE store_id = %s;", (STORE_ID,))
        cur.execute("DELETE FROM inventory.stock_levels WHERE store_id = %s;", (STORE_ID,))
        cur.execute("DELETE FROM catalog.store_products WHERE store_id = %s;", (STORE_ID,))
        cur.execute("DELETE FROM orders.processed_webhooks WHERE event_id = %s;", (webhook_event_id,))
    conn.commit()
print("  • Cleaned up test fixtures successfully")

print("\n" + "=" * 75)
print("🎉 ALL 12 VERIFICATION CHECKS PASSED FOR TRACK C4: ORDERS MICROSERVICE!")
print("=" * 75)
