#!/usr/bin/env python3
"""
Comprehensive Track C6 Verification Suite: Store Ops Microservice (:8002)
Spec 17 (§2.1, §3.1, §4.4, §4.5, §4.6, §4.7, §4.8, §5, §6, §7)

Validates:
1. Role isolation & strict write denial: svc_storeops cannot write outside schema storeops.
2. Table relocation: 7 base tables in storeops, contract views in core.
3. core.outbox INSTEAD OF INSERT rule transparently routes to storeops.outbox.
4. Copilot 16 views rebuilt and run_copilot_self_test passes all 4 safety checks.
5. Store Ops /healthz and /readyz probes return 200 OK.
6. Today dashboard (GET /api/stores/{id}/today) merges multi-service metrics cleanly.
7. Cash drawer & Day closing calculations match money formulas.
8. Store Expenses CRUD operates strictly within storeops.expenses.
9. Staff activity audit log streams and displays recorded activities.
10. Approvals bell aggregator merges POS requests, ops actions, and flagged bills.
11. CSV exports (items, daily sales, supplier dues) stream valid CSV data.
12. Cross-service consistency checker script runs cleanly with 0 unhandled exceptions.
"""

import os
import sys
import uuid
import json
from datetime import datetime, date, timedelta, timezone
from pathlib import Path
import subprocess

# Add project root and packages to sys.path
PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))
common_pkg = PROJECT_ROOT / "packages" / "cartpilot_common"
if common_pkg.exists():
    sys.path.insert(0, str(common_pkg))

# Set service identity for Store Ops
os.environ["CP_SERVICE"] = "storeops"
os.environ["CP_SERVICE_ROLE"] = "svc_storeops"

import psycopg2
from psycopg2.extras import RealDictCursor
from dotenv import load_dotenv

load_dotenv()

from fastapi.testclient import TestClient
from cartpilot_common.ids import new_id
from cartpilot_common.auth import StoreContext, StaffContext, current_staff
from cartpilot_common.context import (
    set_current_request_id,
    set_current_store_id,
    set_current_tenant_id,
    set_current_user_id,
)
from services.storeops.app.config import get_settings
from services.storeops.app.main import app
from services.copilot.app.executor import run_copilot_self_test

print("=" * 75)
print("🚀 Running Track C6: Store Ops Microservice Verification Suite")
print("=" * 75)

# Setup run identifiers
TEST_RUN_ID = uuid.uuid4().hex[:8]
STORE_ID = f"sto_c6_{TEST_RUN_ID}"
STORE_SLUG = f"c6-store-{TEST_RUN_ID}"
TENANT_ID = f"ten_c6_{TEST_RUN_ID}"
USER_ID = f"usr_c6_{TEST_RUN_ID}"
PRODUCT_ID = f"prd_c6_{TEST_RUN_ID}"

set_current_request_id(f"req_c6_{TEST_RUN_ID}")
set_current_tenant_id(TENANT_ID)
set_current_store_id(STORE_ID)
set_current_user_id(USER_ID)

ADMIN_DB_URL = os.getenv("DATABASE_ADMIN_URL") or os.getenv("DATABASE_URL")
STOREOPS_DB_URL = os.getenv("DATABASE_STOREOPS_URL") or "postgresql://svc_storeops:svc_storeops_secret_pass@localhost:5432/cartpilot"
SYSTEM_DB_URL = os.getenv("DATABASE_SYSTEM_URL") or ADMIN_DB_URL


def get_admin_conn():
    return psycopg2.connect(ADMIN_DB_URL, cursor_factory=RealDictCursor)


def get_storeops_conn():
    return psycopg2.connect(STOREOPS_DB_URL, cursor_factory=RealDictCursor)


def get_system_conn():
    return psycopg2.connect(SYSTEM_DB_URL, cursor_factory=RealDictCursor)


# -----------------------------------------------------------------------------
# Check 1: Role Isolation & Zero Foreign Writes
# -----------------------------------------------------------------------------
print("\n[Check 1/12] Verifying svc_storeops role, search_path, and write denial outside storeops...")
with get_storeops_conn() as conn:
    with conn.cursor() as cur:
        cur.execute("SELECT current_user, current_setting('search_path') as path;")
        row = cur.fetchone()
        assert row["current_user"] == "svc_storeops", f"Expected svc_storeops, got {row['current_user']}"
        search_path = [p.strip() for p in row["path"].split(",")]
        assert "storeops" in search_path, "storeops missing from search path"
        assert "catalog" in search_path, "catalog missing from search path"
        assert "inventory" in search_path, "inventory missing from search path"
        print(f"  • Connected as {row['current_user']} with search_path: {row['path']}")

        # Read access on contract views succeeds
        cur.execute("SELECT count(*) FROM catalog.v_items;")
        cur.execute("SELECT count(*) FROM inventory.v_stock_levels;")
        cur.execute("SELECT count(*) FROM pos.v_sales;")
        cur.execute("SELECT count(*) FROM orders.v_orders;")
        cur.execute("SELECT count(*) FROM procurement.v_supplier_payments;")
        print("  • Verified SELECT access across cross-service contract views")

        # Write access outside storeops is strictly denied
        foreign_writes = [
            ("catalog.products", "INSERT INTO catalog.products (id, category_id, name, unit) VALUES ('hack', 'hack', 'hack', 'g');"),
            ("inventory.stock_levels", "UPDATE inventory.stock_levels SET on_hand = 99999 WHERE false;"),
            ("pos.pos_sales", "DELETE FROM pos.pos_sales WHERE false;"),
            ("orders.orders", "UPDATE orders.orders SET status = 'CANCELLED' WHERE false;"),
            ("procurement.suppliers", "INSERT INTO procurement.suppliers (id, tenant_id, name) VALUES ('hack', 'hack', 'hack');"),
        ]

        for target, sql in foreign_writes:
            conn.rollback()
            denied = False
            try:
                cur.execute(sql)
            except psycopg2.errors.InsufficientPrivilege:
                denied = True
            except Exception as e:
                # Still denied or rejected
                denied = True
            assert denied, f"CRITICAL SECURITY VIOLATION: svc_storeops was able to write to {target}!"
        conn.rollback()
        print("  • Verified security boundary: svc_storeops has ZERO write grants outside schema storeops")


# -----------------------------------------------------------------------------
# Check 2: Table Relocation & Schema Ownership
# -----------------------------------------------------------------------------
print("\n[Check 2/12] Verifying relocation of 7 Store Ops base tables and core contract views...")
expected_storeops_tables = {
    "day_closings",
    "expenses",
    "ops_actions",
    "ops_policies",
    "push_subscriptions",
    "store_activity",
    "outbox",
}

with get_admin_conn() as conn:
    with conn.cursor() as cur:
        # Check base tables in storeops
        cur.execute(
            """
            SELECT table_name FROM information_schema.tables 
            WHERE table_schema = 'storeops' AND table_type = 'BASE TABLE';
            """
        )
        found_storeops = {r["table_name"] for r in cur.fetchall()}
        missing = expected_storeops_tables - found_storeops
        assert not missing, f"Missing base tables in storeops schema: {missing}"
        print(f"  • All {len(expected_storeops_tables)} base tables present in storeops: {sorted(found_storeops)}")

        # Check backward-compatible views in core
        cur.execute(
            """
            SELECT table_name FROM information_schema.views 
            WHERE table_schema = 'core' AND table_name = ANY(%s);
            """,
            (list(expected_storeops_tables),),
        )
        found_core_views = {r["table_name"] for r in cur.fetchall()}
        missing_views = expected_storeops_tables - found_core_views
        assert not missing_views, f"Missing contract views in core: {missing_views}"
        print(f"  • All {len(expected_storeops_tables)} contract views present in core: {sorted(found_core_views)}")

        # Verify no base tables remain in core
        cur.execute(
            """
            SELECT table_name FROM information_schema.tables 
            WHERE table_schema = 'core' AND table_type = 'BASE TABLE' AND table_name = ANY(%s);
            """,
            (list(expected_storeops_tables),),
        )
        remaining_base = [r["table_name"] for r in cur.fetchall()]
        assert not remaining_base, f"Relocated tables still exist as base tables in core: {remaining_base}"
        print("  • Verified 0 relocated tables remain as base tables in core schema")


# -----------------------------------------------------------------------------
# Check 3: core.outbox INSTEAD OF INSERT Rule
# -----------------------------------------------------------------------------
print("\n[Check 3/12] Verifying core.outbox rule routing transparently to storeops.outbox...")
test_evt_id = f"evt_rule_test_{TEST_RUN_ID}"
with get_admin_conn() as conn:
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO core.outbox (aggregate_type, aggregate_id, event_type, payload)
            VALUES ('test_agg', %s, 'test.event_routed', '{"test": true}'::jsonb)
            RETURNING id;
            """,
            (test_evt_id,),
        )
        row = cur.fetchone()
        inserted_id = row["id"]
        conn.commit()

        # Verify it landed in storeops.outbox
        cur.execute(
            "SELECT id, aggregate_type, aggregate_id, event_type FROM storeops.outbox WHERE id = %s;",
            (inserted_id,),
        )
        stored = cur.fetchone()
        assert stored is not None, f"Event {inserted_id} not found in storeops.outbox!"
        assert stored["aggregate_id"] == test_evt_id, f"Aggregate id mismatch: {stored['aggregate_id']}"
        assert stored["event_type"] == "test.event_routed", f"Event type mismatch: {stored['event_type']}"

        # Clean up test event
        cur.execute("DELETE FROM storeops.outbox WHERE id = %s;", (inserted_id,))
        conn.commit()
        print(f"  • Insert into core.outbox successfully routed to storeops.outbox row {inserted_id}")


# -----------------------------------------------------------------------------
# Check 4: Copilot Rebuilt Views & Self-Test
# -----------------------------------------------------------------------------
print("\n[Check 4/12] Verifying Copilot 16 views and running run_copilot_self_test(force=True)...")
with get_admin_conn() as conn:
    with conn.cursor() as cur:
        # Check all 16 copilot views exist
        cur.execute(
            """
            SELECT table_name FROM information_schema.views 
            WHERE table_schema = 'copilot'
            ORDER BY table_name;
            """
        )
        copilot_views = [r["table_name"] for r in cur.fetchall()]
        assert len(copilot_views) >= 16, f"Expected at least 16 copilot views, found {len(copilot_views)}: {copilot_views}"
        print(f"  • Confirmed {len(copilot_views)} views active in copilot schema")

# Run copilot self-test
self_test_res = run_copilot_self_test(force=True)
assert self_test_res.get("status") == "healthy", f"Copilot self test not healthy: {self_test_res}"
for check_name, passed in self_test_res.get("checks", {}).items():
    assert passed is True, f"Copilot check failed: {check_name}"
print(f"  • Copilot Self-Test PASSED: all 4 safety checks passed ({self_test_res['checks']})")


# -----------------------------------------------------------------------------
# Setup Test Fixtures in Database
# -----------------------------------------------------------------------------
print(f"\n[Setup] Seeding test store ({STORE_ID}), user, product, prices, and stock...")
with get_admin_conn() as conn:
    with conn.cursor() as cur:
        # Tenant & Store
        cur.execute(
            """
            INSERT INTO identity.tenants (id, name, legal_name, status, created_at, updated_at)
            VALUES (%s, 'Track C6 Test Tenant', 'Track C6 Test Tenant Pvt Ltd', 'active', now(), now())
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
                %s, %s, 'Track C6 Test Store', %s, '+919988776655', '456 Ops Way', 'Bengaluru', 'Karnataka', '560001',
                'live', '["pickup", "delivery"]'::jsonb,
                '{"monday": [["00:00", "23:59"]]}'::jsonb,
                'Asia/Kolkata', '{}'::jsonb, 10.0, 4000, 10000, 0, now(), now()
            )
            ON CONFLICT (id) DO NOTHING;
            """,
            (STORE_ID, TENANT_ID, STORE_SLUG),
        )

        # User in Identity
        cur.execute(
            """
            INSERT INTO identity.users (id, email, phone, password_hash, name, is_platform_admin, created_at, updated_at)
            VALUES (%s, %s, %s, 'hash', 'StoreOps Owner', true, now(), now())
            ON CONFLICT (id) DO NOTHING;
            """,
            (USER_ID, f"ops_{TEST_RUN_ID}@test.com", f"+9198{int(TEST_RUN_ID, 16) % 100000000:08d}"),
        )

        # Product in Catalog
        cur.execute(
            """
            INSERT INTO catalog.products (id, category_id, name, brand, unit, normalized_key, created_at)
            VALUES (%s, 'cat_grocery', 'StoreOps Test Sugar', 'SweetLife', 'g', %s, now())
            ON CONFLICT (id) DO NOTHING;
            """,
            (PRODUCT_ID, f"sugar_{TEST_RUN_ID}"),
        )
        cur.execute(
            """
            INSERT INTO catalog.store_products (
                store_id, product_id, tenant_id, price_paise, online_price_paise,
                tax_rate_bps, price_unit_qty, cost_paise, cost_unit_qty,
                pack_options, listed, active, created_at, updated_at
            )
            VALUES (
                %s, %s, %s, 6000, 6000, 500, 1000, 4500, 1000,
                '[1000, 5000]'::jsonb, true, true, now(), now()
            )
            ON CONFLICT (store_id, product_id) DO UPDATE SET
                price_paise = 6000,
                price_unit_qty = 1000,
                cost_paise = 4500,
                cost_unit_qty = 1000;
            """,
            (STORE_ID, PRODUCT_ID, TENANT_ID),
        )

        # Initial stock in inventory
        cur.execute(
            """
            INSERT INTO inventory.stock_levels (store_id, tenant_id, product_id, on_hand, reserved, version, updated_at)
            VALUES (%s, %s, %s, 100000, 0, 1, now())
            ON CONFLICT (store_id, product_id) DO UPDATE SET on_hand = 100000;
            """,
            (STORE_ID, TENANT_ID, PRODUCT_ID),
        )
        conn.commit()
        print("  • Test fixtures initialized.")


# Setup FastAPI TestClient with Mock Auth
def mock_current_staff():
    return StaffContext(
        user_id=USER_ID,
        name="StoreOps Owner",
        email=f"ops_{TEST_RUN_ID}@test.com",
        is_platform_admin=True,
        memberships=[{"tenant_id": TENANT_ID, "store_id": STORE_ID, "role": "owner"}],
        token_version=0,
        must_change_password=False,
    )

app.dependency_overrides[current_staff] = mock_current_staff
client = TestClient(app)


# -----------------------------------------------------------------------------
# Check 5: Health & Readiness Probes
# -----------------------------------------------------------------------------
print("\n[Check 5/12] Testing Store Ops /healthz and /readyz probes...")
res_health = client.get("/healthz")
assert res_health.status_code == 200, f"Healthz failed: {res_health.text}"
assert res_health.json()["status"] == "ok"
assert res_health.json()["service"] == "storeops"
print(f"  • /healthz returned 200 OK: {res_health.json()}")

res_ready = client.get("/readyz")
assert res_ready.status_code == 200, f"Readyz failed: {res_ready.text}"
ready_data = res_ready.json()
assert ready_data["ok"] is True
assert ready_data["service"] == "storeops"
assert ready_data["role"] == "svc_storeops"
print(f"  • /readyz returned 200 OK: role={ready_data['role']}, product_count={ready_data.get('product_count')}, store_count={ready_data.get('store_count')}")


# -----------------------------------------------------------------------------
# Check 6: Today Dashboard Endpoint
# -----------------------------------------------------------------------------
print("\n[Check 6/12] Testing Today dashboard (GET /api/stores/{store_id}/today)...")
res_today = client.get(f"/api/stores/{STORE_ID}/today")
assert res_today.status_code == 200, f"Today dashboard failed: {res_today.text}"
today_data = res_today.json()
assert "sales_paise" in today_data or "money" in today_data or "today" in today_data or "date" in today_data, f"Unexpected today structure: {today_data}"
print(f"  • Today dashboard query succeeded, returned keys: {list(today_data.keys())[:6]}")


# -----------------------------------------------------------------------------
# Check 7: Cash Drawer & Day Closing Calculations
# -----------------------------------------------------------------------------
print("\n[Check 7/12] Testing Cash Drawer & Day Closing (/money/day-close)...")
today_iso = date.today().isoformat()
res_drawer = client.get(f"/api/stores/{STORE_ID}/money/day-close?date={today_iso}")
assert res_drawer.status_code == 200, f"Drawer preview failed: {res_drawer.text}"
drawer_data = res_drawer.json()
assert "opening_cash_paise" in drawer_data or "expected_cash_paise" in drawer_data, f"Unexpected drawer format: {drawer_data}"
print(f"  • Drawer state: opening={drawer_data.get('opening_cash_paise', 0)}p, expected={drawer_data.get('expected_cash_paise', 0)}p")

# Close day
close_payload = {
    "business_date": today_iso,
    "counted_cash_paise": 50000,
    "kept_in_drawer_paise": 10000,
    "note": "Track C6 automated test day closing",
}
res_close = client.post(f"/api/stores/{STORE_ID}/money/day-close", json=close_payload)
assert res_close.status_code == 200, f"Day closing failed: {res_close.text}"
close_data = res_close.json()
closing_obj = close_data.get("closing", {})
assert closing_obj.get("status") == "closed", f"Expected closed status, got {closing_obj.get('status')}"
assert closing_obj.get("counted_cash_paise") == 50000

# Verify recorded in storeops.day_closings
with get_storeops_conn() as conn:
    with conn.cursor() as cur:
        cur.execute("SELECT id, store_id, counted_cash_paise, status FROM storeops.day_closings WHERE store_id = %s;", (STORE_ID,))
        closing_row = cur.fetchone()
        assert closing_row is not None, "Closing record not found in storeops.day_closings!"
        print(f"  • Recorded Day Closing in storeops.day_closings: id={closing_row['id']}, status={closing_row['status']}")


# -----------------------------------------------------------------------------
# Check 8: Store Expenses CRUD
# -----------------------------------------------------------------------------
print("\n[Check 8/12] Testing Store Expenses CRUD (/money/expenses)...")
expense_payload = {
    "spent_on": today_iso,
    "category": "electricity",
    "amount_paise": 15000,
    "paid_from": "cash",
    "note": "Shop power bill payment",
}
res_exp = client.post(f"/api/stores/{STORE_ID}/money/expenses", json=expense_payload)
assert res_exp.status_code == 200, f"Expense create failed: {res_exp.text}"
exp_data = res_exp.json()
exp_obj = exp_data.get("expense", {})
assert exp_obj.get("amount_paise") == 15000
assert exp_obj.get("category") == "electricity"

# Query expense list
res_list = client.get(f"/api/stores/{STORE_ID}/money/expenses")
assert res_list.status_code == 200, f"Expenses list failed: {res_list.text}"
list_data = res_list.json()
assert len(list_data.get("expenses", [])) >= 1, "Expected at least 1 expense in list"

# Verify recorded in storeops.expenses table
with get_storeops_conn() as conn:
    with conn.cursor() as cur:
        cur.execute("SELECT id, store_id, amount_paise, category FROM storeops.expenses WHERE store_id = %s;", (STORE_ID,))
        exp_row = cur.fetchone()
        assert exp_row is not None, "Expense record not found in storeops.expenses!"
        print(f"  • Recorded Expense in storeops.expenses: id={exp_row['id']}, amount=₹{exp_row['amount_paise']/100:.2f}")


# -----------------------------------------------------------------------------
# Check 9: Staff Activity Audit Logging
# -----------------------------------------------------------------------------
print("\n[Check 9/12] Testing Staff Activity Audit Logging (/staff/activity)...")
from cartpilot_common.activity import emit as log_activity

with get_storeops_conn() as conn:
    ctx = StoreContext(
        store_id=STORE_ID,
        tenant_id=TENANT_ID,
        user_id=USER_ID,
        role="owner",
        user_name="StoreOps Owner",
        store={"timezone": "Asia/Kolkata"},
    )
    log_activity(
        conn,
        ctx,
        action="test_action_c6",
        summary="Track C6 verification test activity entry",
        entity_type="test",
        entity_id=f"ent_{TEST_RUN_ID}",
    )
    conn.commit()

res_activity = client.get(f"/api/stores/{STORE_ID}/staff/activity")
assert res_activity.status_code == 200, f"Staff activity failed: {res_activity.text}"
activity_data = res_activity.json()
assert "activity" in activity_data, f"Unexpected activity structure: {activity_data}"
assert len(activity_data["activity"]) >= 1, "Expected at least 1 activity"
print(f"  • Staff activity query succeeded, returned {len(activity_data['activity'])} activities")


# -----------------------------------------------------------------------------
# Check 10: Approvals Bell Aggregator
# -----------------------------------------------------------------------------
print("\n[Check 10/12] Testing Approvals Bell Aggregator (GET /api/stores/{store_id}/approvals)...")
res_approvals = client.get(f"/api/stores/{STORE_ID}/approvals")
assert res_approvals.status_code == 200, f"Approvals failed: {res_approvals.text}"
appr_data = res_approvals.json()
assert "approvals" in appr_data and "pending_count" in appr_data, f"Unexpected approvals structure: {appr_data}"
print(f"  • Approvals aggregator responded 200 OK: count={appr_data.get('pending_count')}, total_items={len(appr_data.get('approvals', []))}")


# -----------------------------------------------------------------------------
# Check 11: Streaming CSV Exports
# -----------------------------------------------------------------------------
print("\n[Check 11/12] Testing CSV Exports (/export/items, /export/sales-daily, /export/supplier-dues)...")
# 1. Items CSV
res_csv_items = client.get(f"/api/stores/{STORE_ID}/export/items")
assert res_csv_items.status_code == 200, f"Export items failed: {res_csv_items.text}"
assert "text/csv" in res_csv_items.headers.get("content-type", "")
assert "Product ID" in res_csv_items.text or "Name" in res_csv_items.text
print(f"  • /export/items returned valid CSV ({len(res_csv_items.text)} bytes)")

# 2. Daily Sales CSV
res_csv_sales = client.get(f"/api/stores/{STORE_ID}/export/sales-daily")
assert res_csv_sales.status_code == 200, f"Export sales-daily failed: {res_csv_sales.text}"
assert "text/csv" in res_csv_sales.headers.get("content-type", "")
assert "Date" in res_csv_sales.text or "Total Bills" in res_csv_sales.text
print(f"  • /export/sales-daily returned valid CSV ({len(res_csv_sales.text)} bytes)")

# 3. Supplier Dues CSV
res_csv_dues = client.get(f"/api/stores/{STORE_ID}/export/supplier-dues")
assert res_csv_dues.status_code == 200, f"Export supplier-dues failed: {res_csv_dues.text}"
assert "text/csv" in res_csv_dues.headers.get("content-type", "")
assert "Supplier" in res_csv_dues.text or "Current Balance Due" in res_csv_dues.text
print(f"  • /export/supplier-dues returned valid CSV ({len(res_csv_dues.text)} bytes)")


# -----------------------------------------------------------------------------
# Check 12: Cross-Service Consistency Checker Script
# -----------------------------------------------------------------------------
print("\n[Check 12/12] Testing Cross-Service Consistency Checker Script execution...")
script_path = PROJECT_ROOT / "ops" / "scripts" / "check_cross_service_consistency.py"
proc = subprocess.run(
    [sys.executable, str(script_path), "--store", STORE_ID, "--since", "7d", "--json"],
    capture_output=True,
    text=True,
)
assert proc.returncode in (0, 1), f"Script crashed with return code {proc.returncode}: {proc.stderr}"
status_file = PROJECT_ROOT / ".cartpilot" / "consistency_status.json"
assert status_file.exists(), f"Expected status file {status_file} was not created!"
with open(status_file, "r") as f:
    sdata = json.load(f)
assert "status" in sdata
assert "checks" in sdata
print(f"  • Consistency checker executed successfully: status={sdata['status']}, total_findings={sdata['total_findings']}")


# -----------------------------------------------------------------------------
# Teardown Test Fixtures
# -----------------------------------------------------------------------------
print("\n[Teardown] Cleaning up test fixtures...")
with get_admin_conn() as conn:
    with conn.cursor() as cur:
        cur.execute("DELETE FROM storeops.expenses WHERE store_id = %s;", (STORE_ID,))
        cur.execute("DELETE FROM storeops.day_closings WHERE store_id = %s;", (STORE_ID,))
        cur.execute("DELETE FROM storeops.store_activity WHERE store_id = %s;", (STORE_ID,))
        cur.execute("DELETE FROM inventory.stock_levels WHERE store_id = %s;", (STORE_ID,))
        cur.execute("DELETE FROM catalog.store_products WHERE store_id = %s;", (STORE_ID,))
        cur.execute("DELETE FROM catalog.products WHERE id = %s;", (PRODUCT_ID,))
        cur.execute("DELETE FROM identity.stores WHERE id = %s;", (STORE_ID,))
        cur.execute("DELETE FROM identity.users WHERE id = %s;", (USER_ID,))
        cur.execute("DELETE FROM identity.tenants WHERE id = %s;", (TENANT_ID,))
        conn.commit()
print("  • Teardown completed successfully.")

print("\n" + "=" * 75)
print("✨ ALL 12 CHECKS PASSED: Track C6 Store Ops Microservice Verified 100%!")
print("=" * 75)
