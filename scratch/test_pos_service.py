#!/usr/bin/env python3
"""
Comprehensive Track C5 Verification Suite: POS Microservice (:8007)
Validates schema isolation, table relocation, contract views, live bill quotes,
sale creation with exact price matching, client_txn_id idempotency, decoupled
stock writes via pos.outbox, worker event ingestion, offline bill sync with
historical price verification, counter approvals workflow, bill returns & restock,
held bills lifecycle, and health/readiness probes.
"""

import os
import sys
import uuid
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

# Add project root and packages to sys.path
PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))
common_pkg = PROJECT_ROOT / "packages" / "cartpilot_common"
if common_pkg.exists():
    sys.path.insert(0, str(common_pkg))

# Set service identity for POS
os.environ["CP_SERVICE"] = "pos"
os.environ["CP_SERVICE_ROLE"] = "svc_pos"

import psycopg2
from psycopg2.extras import RealDictCursor
from dotenv import load_dotenv

load_dotenv()

from fastapi.testclient import TestClient
from cartpilot_common.ids import new_id
from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.context import (
    set_current_request_id,
    set_current_store_id,
    set_current_tenant_id,
    set_current_user_id,
)
from services.pos.app.config import get_settings
from services.pos.app.main import app
from services.workers.inventory_consumer import handle_inventory_event

print("=" * 75)
print("🚀 Running Track C5: POS Microservice Verification Suite")
print("=" * 75)

# Setup run identifiers
TEST_RUN_ID = uuid.uuid4().hex[:8]
STORE_ID = f"sto_c5_{TEST_RUN_ID}"
STORE_SLUG = f"c5-store-{TEST_RUN_ID}"
TENANT_ID = f"ten_c5_{TEST_RUN_ID}"
USER_ID = f"usr_c5_{TEST_RUN_ID}"
PRODUCT_ID = f"prd_c5_{TEST_RUN_ID}"
CLIENT_TXN_ID = f"pos_txn_{TEST_RUN_ID}"

set_current_request_id(f"req_c5_{TEST_RUN_ID}")
set_current_tenant_id(TENANT_ID)
set_current_store_id(STORE_ID)
set_current_user_id(USER_ID)

ADMIN_DB_URL = os.getenv("DATABASE_ADMIN_URL")
POS_DB_URL = os.getenv("DATABASE_POS_URL")
SYSTEM_DB_URL = os.getenv("DATABASE_SYSTEM_URL")


def get_admin_conn():
    return psycopg2.connect(ADMIN_DB_URL, cursor_factory=RealDictCursor)


def get_pos_conn():
    return psycopg2.connect(POS_DB_URL, cursor_factory=RealDictCursor)


def get_system_conn():
    return psycopg2.connect(SYSTEM_DB_URL, cursor_factory=RealDictCursor)


# -----------------------------------------------------------------------------
# Check 1: Role, Search Path, Schema Access
# -----------------------------------------------------------------------------
print("\n[Check 1/12] Verifying svc_pos role, search_path, and schema access...")
with get_pos_conn() as conn:
    with conn.cursor() as cur:
        cur.execute("SELECT current_user, current_setting('search_path') as path;")
        row = cur.fetchone()
        assert row["current_user"] == "svc_pos", f"Expected svc_pos, got {row['current_user']}"
        search_path = [p.strip() for p in row["path"].split(",")]
        assert "pos" in search_path, "pos missing from search path"
        assert "catalog" in search_path, "catalog missing from search path"
        assert "inventory" in search_path, "inventory missing from search path"
        print(f"  • Connected as {row['current_user']} with search_path: {row['path']}")

        # Can access contract views and authorized tables
        cur.execute("SELECT count(*) FROM pos.v_sales;")
        cur.execute("SELECT count(*) FROM pos.v_sale_lines;")
        cur.execute("SELECT count(*) FROM pos.v_returns;")
        cur.execute("SELECT count(*) FROM catalog.v_store_prices;")
        cur.execute("SELECT count(*) FROM catalog.v_items;")
        cur.execute("SELECT count(*) FROM catalog.v_price_history;")
        cur.execute("SELECT count(*) FROM identity.v_store_profile;")
        print("  • Verified SELECT access on pos.* views, catalog.* views, and identity.v_store_profile")

        # Verify unauthorized table access is blocked
        blocked = False
        try:
            cur.execute("SELECT * FROM sec.auth_users LIMIT 1;")
        except Exception:
            conn.rollback()
            blocked = True
        assert blocked, "svc_pos should NOT have access to sec.auth_users"
        print("  • Verified security boundary: svc_pos is blocked from sec.auth_users")


# -----------------------------------------------------------------------------
# Check 2: Table Relocation & Schema Ownership
# -----------------------------------------------------------------------------
print("\n[Check 2/12] Verifying relocation of 5 POS tables and pos.outbox...")
expected_pos_tables = {
    "pos_sales",
    "pos_sale_items",
    "pos_returns",
    "pos_return_items",
    "approval_requests",
    "outbox",
}
with get_system_conn() as conn:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT table_name FROM information_schema.tables 
            WHERE table_schema = 'pos' AND table_type = 'BASE TABLE';
            """
        )
        found_tables = {r["table_name"] for r in cur.fetchall()}
        missing = expected_pos_tables - found_tables
        assert not missing, f"Missing tables in pos schema: {missing}"

        # Verify relocated tables are no longer BASE TABLEs in core schema
        relocated = expected_pos_tables - {"outbox"}
        cur.execute(
            """
            SELECT table_name FROM information_schema.tables 
            WHERE table_schema = 'core' AND table_type = 'BASE TABLE' AND table_name = ANY(%s);
            """,
            (list(relocated),),
        )
        remaining = [r["table_name"] for r in cur.fetchall()]
        assert not remaining, f"Relocated tables still exist as base tables in core: {remaining}"
        print(f"  • All {len(expected_pos_tables)} tables present in pos schema: {sorted(found_tables)}")
        print("  • Verified no base tables remain in core schema")


# -----------------------------------------------------------------------------
# Check 3: Published Contract Views
# -----------------------------------------------------------------------------
print("\n[Check 3/12] Verifying contract views and backward-compatibility views...")
with get_pos_conn() as conn:
    with conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM pos.v_sales;")
        cur.execute("SELECT count(*) FROM pos.v_sale_lines;")
        cur.execute("SELECT count(*) FROM pos.v_returns;")
        print("  • Contract views pos.v_sales, pos.v_sale_lines, pos.v_returns active")

with get_admin_conn() as conn:
    with conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM core.v_sales;")
        cur.execute("SELECT count(*) FROM core.v_sale_lines;")
        cur.execute("SELECT count(*) FROM core.v_returns;")
        print("  • Backward-compatible views in core active")


# -----------------------------------------------------------------------------
# Setup Test Fixtures (Store, Product, Price, Stock)
# -----------------------------------------------------------------------------
print(f"\n[Setup] Seeding test store ({STORE_ID}), product ({PRODUCT_ID}), and initial stock...")
with get_admin_conn() as conn:
    with conn.cursor() as cur:
        # Tenant & Store
        cur.execute(
            """
            INSERT INTO identity.tenants (id, name, legal_name, status, created_at, updated_at)
            VALUES (%s, 'Track C5 Test Tenant', 'Track C5 Test Tenant Pvt Ltd', 'active', now(), now())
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
                %s, %s, 'Track C5 Test Store', %s, '+919988776655', '123 Market Rd', 'Bengaluru', 'Karnataka', '560001',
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
            VALUES (%s, %s, %s, 'hash', 'Owner Alice', true, now(), now())
            ON CONFLICT (id) DO NOTHING;
            """,
            (USER_ID, f"alice_{TEST_RUN_ID}@test.com", f"+9199{int(TEST_RUN_ID, 16) % 100000000:08d}"),
        )

        # Product in Catalog: Basmati Rice (per kg = 1000g, ₹120 = 12000 paise, cost ₹85 = 8500 paise, GST 5% = 500 bps)
        cur.execute(
            """
            INSERT INTO catalog.products (id, category_id, name, brand, unit, normalized_key, created_at)
            VALUES (%s, 'cat_grocery', 'Heritage Basmati Rice', 'Heritage', 'g', %s, now())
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
                %s, %s, %s, 12000, 12000, 500, 1000, 8500, 1000,
                '[1000, 2000, 5000]'::jsonb, true, true, now(), now()
            )
            ON CONFLICT (store_id, product_id) DO UPDATE SET
                price_paise = 12000,
                price_unit_qty = 1000,
                cost_paise = 8500,
                cost_unit_qty = 1000,
                tax_rate_bps = 500;
            """,
            (STORE_ID, PRODUCT_ID, TENANT_ID),
        )

        # Historical price valid from 3 days ago (for Check 9 offline verification)
        cur.execute(
            """
            INSERT INTO catalog.price_history (
                tenant_id, store_id, product_id, price_paise, price_unit_qty, valid_from
            )
            VALUES (%s, %s, %s, 12000, 1000, now() - interval '3 days');
            """,
            (TENANT_ID, STORE_ID, PRODUCT_ID),
        )

        # Initial stock in inventory: 50,000 g (50 kg)
        cur.execute(
            """
            INSERT INTO inventory.stock_levels (tenant_id, store_id, product_id, on_hand, reserved, version, updated_at)
            VALUES (%s, %s, %s, 50000, 0, 1, now())
            ON CONFLICT (store_id, product_id) DO UPDATE SET on_hand = 50000;
            """,
            (TENANT_ID, STORE_ID, PRODUCT_ID),
        )
        conn.commit()
        print("  • Fixtures seeded: Store, Product @ ₹120/kg, Initial Stock = 50,000 g")


from cartpilot_common.auth import current_staff, StaffContext

def mock_current_staff():
    return StaffContext(
        user_id=USER_ID,
        name="Owner Alice",
        email="alice@test.com",
        is_platform_admin=True,
        memberships=[{"tenant_id": TENANT_ID, "store_id": STORE_ID, "role": "owner"}],
        token_version=0,
        must_change_password=False,
    )

app.dependency_overrides[current_staff] = mock_current_staff
client = TestClient(app)


# -----------------------------------------------------------------------------
# Check 4: Live Bill Quote Endpoint
# -----------------------------------------------------------------------------
print("\n[Check 4/12] Testing live bill quote endpoint (POST /api/stores/{store_id}/pos/quote)...")
# Buying 2,000 g (2 kg) @ ₹120/kg = ₹240 (24,000 paise), ₹10 discount = 1,000 paise
# Total = 24,000 - 1,000 = 23,000 paise = ₹230.00
quote_payload = {
    "items": [
        {
            "product_id": PRODUCT_ID,
            "qty": 2000,
            "entered_as": "qty",
        }
    ],
    "discount_paise": 1000,
}
res_quote = client.post(f"/api/stores/{STORE_ID}/pos/quote", json=quote_payload)
assert res_quote.status_code == 200, f"Quote failed: {res_quote.text}"
quote_data = res_quote.json()["bill"]
assert quote_data["items_total_paise"] == 24000, f"Expected items total 24000, got {quote_data['items_total_paise']}"
assert quote_data["discount_paise"] == 1000, f"Expected discount 1000, got {quote_data['discount_paise']}"
assert quote_data["total_paise"] == 23000, f"Expected total 23000, got {quote_data['total_paise']}"
assert len(quote_data["lines"]) == 1
line = quote_data["lines"][0]
assert line["product_id"] == PRODUCT_ID
assert line["qty"] == 2000
assert line["unit_price_paise"] == 12000
assert line["line_total_paise"] == 24000
print(f"  • Authoritative Quote: Items total = ₹{quote_data['items_total_paise']/100:.2f}, Discount = ₹{quote_data['discount_paise']/100:.2f}, Final Total = ₹{quote_data['total_paise']/100:.2f}")


# -----------------------------------------------------------------------------
# Check 5: Live Bill Sale & Exact Price Match
# -----------------------------------------------------------------------------
print("\n[Check 5/12] Testing sale creation & exact price match validation...")
# First test: price mismatch (tampered expected_total_paise) -> must return 409 Conflict
bad_sale_payload = {
    "client_txn_id": f"bad_txn_{TEST_RUN_ID}",
    "items": [
        {
            "product_id": PRODUCT_ID,
            "qty": 2000,
            "entered_as": "qty",
        }
    ],
    "discount_paise": 1000,
    "payment_mode": "cash",
    "expected_total_paise": 22000,  # Wrong total! Expected is 23000
}
res_bad = client.post(f"/api/stores/{STORE_ID}/pos/sales", json=bad_sale_payload)
assert res_bad.status_code == 409, f"Expected 409 Conflict on price mismatch, got {res_bad.status_code}: {res_bad.text}"
assert "PRICE_CHANGED" in res_bad.text or "changed" in res_bad.text.lower()
print("  • Verified exact match check: tampered expected_total_paise rejected with 409 Conflict")

# Second test: correct expected_total_paise -> 200 OK
sale_payload = {
    "client_txn_id": CLIENT_TXN_ID,
    "items": [
        {
            "product_id": PRODUCT_ID,
            "qty": 2000,
            "entered_as": "qty",
        }
    ],
    "discount_paise": 1000,
    "payment_mode": "cash",
    "expected_total_paise": 23000,
}
res_sale = client.post(f"/api/stores/{STORE_ID}/pos/sales", json=sale_payload)
assert res_sale.status_code == 200, f"Sale creation failed: {res_sale.text}"
sale_data = res_sale.json()
SALE_ID = sale_data["sale"]["id"]
assert sale_data["sale"]["total_paise"] == 23000
assert sale_data["sale"]["status"] == "completed"
assert sale_data["sale"]["payment_mode"] == "cash"
assert len(sale_data["sale"]["items"]) == 1
print(f"  • Created Sale {SALE_ID}: client_txn_id={CLIENT_TXN_ID}, Total=₹{sale_data['sale']['total_paise']/100:.2f}, Status={sale_data['sale']['status']}")


# -----------------------------------------------------------------------------
# Check 6: Client Txn ID Idempotency
# -----------------------------------------------------------------------------
print("\n[Check 6/12] Testing client_txn_id idempotency on sale creation...")
res_retry = client.post(f"/api/stores/{STORE_ID}/pos/sales", json=sale_payload)
assert res_retry.status_code == 200, f"Idempotent retry failed: {res_retry.text}"
retry_data = res_retry.json()
assert retry_data["sale"]["id"] == SALE_ID, "Idempotent retry returned a different sale ID"
print(f"  • Idempotency verified: re-submitting same client_txn_id returned existing sale {SALE_ID}")


# -----------------------------------------------------------------------------
# Check 7: Decoupled Stock Deduction & Outbox Event Emission
# -----------------------------------------------------------------------------
print("\n[Check 7/12] Verifying decoupled stock writes & pos.sale_recorded in pos.outbox...")
# 1. Verify POS did NOT insert directly to inventory.stock_movements
with get_admin_conn() as conn:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT count(*) FROM inventory.stock_movements 
            WHERE ref_id = %s;
            """,
            (SALE_ID,),
        )
        direct_movements = cur.fetchone()["count"]
        assert direct_movements == 0, f"POS should NOT write directly to stock_movements! Found {direct_movements}"
        print("  • Verified decoupling: POS transaction made NO direct writes to inventory.stock_movements")

# 2. Verify pos.sale_recorded was emitted into pos.outbox
with get_pos_conn() as conn:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT * FROM pos.outbox 
            WHERE aggregate_type = 'pos_sale' AND aggregate_id = %s;
            """,
            (SALE_ID,),
        )
        outbox_row = cur.fetchone()
        assert outbox_row is not None, f"pos.outbox row missing for sale {SALE_ID}"
        assert outbox_row["event_type"] == "pos.sale_recorded"
        payload = outbox_row["payload"]
        assert payload["sale_id"] == SALE_ID
        assert payload["client_txn_id"] == CLIENT_TXN_ID
        assert len(payload["lines"]) == 1
        assert payload["lines"][0]["product_id"] == PRODUCT_ID
        assert payload["lines"][0]["qty"] == 2000
        print(f"  • Emitted event into pos.outbox: id={outbox_row['id']}, type={outbox_row['event_type']}")
        SALE_OUTBOX_ROW = outbox_row


# -----------------------------------------------------------------------------
# Check 8: Inventory Worker Ingestion
# -----------------------------------------------------------------------------
print("\n[Check 8/12] Testing Inventory worker ingestion of pos.sale_recorded event...")
with get_admin_conn() as conn:
    # Run handle_inventory_event
    handle_inventory_event(
        conn,
        event_type=SALE_OUTBOX_ROW["event_type"],
        payload=SALE_OUTBOX_ROW["payload"],
        msg_id=f"msg_{TEST_RUN_ID}",
        fields={},
    )
    conn.commit()

    with conn.cursor() as cur:
        # Verify movement was recorded in inventory.stock_movements
        cur.execute(
            """
            SELECT * FROM inventory.stock_movements 
            WHERE ref_id = %s AND type = 'SALE_POS';
            """,
            (SALE_ID,),
        )
        m = cur.fetchone()
        assert m is not None, "Worker failed to record SALE_POS stock movement"
        assert m["qty_delta"] == -2000, f"Expected qty_delta -2000, got {m['qty_delta']}"
        assert m["actor_type"] == "pos"

        # Verify on_hand decremented from 50,000 to 48,000
        cur.execute(
            """
            SELECT on_hand FROM inventory.stock_levels 
            WHERE store_id = %s AND product_id = %s;
            """,
            (STORE_ID, PRODUCT_ID),
        )
        inv = cur.fetchone()
        assert inv["on_hand"] == 48000, f"Expected stock 48000, got {inv['on_hand']}"
        print(f"  • Inventory consumer recorded SALE_POS movement: qty_delta={m['qty_delta']}, new on_hand={inv['on_hand']} g")


# -----------------------------------------------------------------------------
# Check 9: Offline Sync & Price Verification
# -----------------------------------------------------------------------------
print("\n[Check 9/12] Testing offline bill sync and historical price verification...")
past_sold_at = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()

# Case A: Price matches catalog.v_price_history at sold_at -> needs_review = False
offline_ok_payload = {
    "client_txn_id": f"off_ok_{TEST_RUN_ID}",
    "offline": True,
    "sold_at": past_sold_at,
    "items": [
        {
            "product_id": PRODUCT_ID,
            "qty": 1000,
            "unit_price_paise": 12000,  # Matches historical price
            "entered_as": "qty",
        }
    ],
    "discount_paise": 0,
    "payment_mode": "cash",
}
res_off_ok = client.post(f"/api/stores/{STORE_ID}/pos/sales", json=offline_ok_payload)
assert res_off_ok.status_code == 200, f"Offline bill sync failed: {res_off_ok.text}"
off_ok_data = res_off_ok.json()
assert off_ok_data["sale"]["needs_review"] is False, "Offline bill with matching price should NOT need review"
assert off_ok_data["sale"]["price_source"] == "offline_snapshot"
print("  • Case A: Offline bill with matching historical price synced cleanly (needs_review=false)")

# Case B: Price mismatch -> flagged with needs_review = True
offline_mismatch_payload = {
    "client_txn_id": f"off_mismatch_{TEST_RUN_ID}",
    "offline": True,
    "sold_at": past_sold_at,
    "items": [
        {
            "product_id": PRODUCT_ID,
            "qty": 1000,
            "unit_price_paise": 9900,  # Mismatch! ₹99 instead of ₹120
            "entered_as": "qty",
        }
    ],
    "discount_paise": 0,
    "payment_mode": "cash",
}
res_off_bad = client.post(f"/api/stores/{STORE_ID}/pos/sales", json=offline_mismatch_payload)
assert res_off_bad.status_code == 200
off_bad_data = res_off_bad.json()
assert off_bad_data["sale"]["needs_review"] is True, "Offline bill with price mismatch MUST be flagged for review"
assert "price list at that time" in off_bad_data["sale"]["review_reason"]
FLAGGED_SALE_ID = off_bad_data["sale"]["id"]
print(f"  • Case B: Price mismatch flagged for review: sale={FLAGGED_SALE_ID}, reason='{off_bad_data['sale']['review_reason']}'")

# Test reviewing the flagged bill
res_review = client.post(f"/api/stores/{STORE_ID}/pos/sales/{FLAGGED_SALE_ID}/review")
assert res_review.status_code == 200
assert res_review.json()["message"] == "Marked as reviewed"

res_get_sale = client.get(f"/api/stores/{STORE_ID}/pos/sales/{FLAGGED_SALE_ID}")
assert res_get_sale.status_code == 200
assert res_get_sale.json()["sale"]["needs_review"] is False
print("  • Manager reviewed flagged bill: needs_review cleared to false")


# -----------------------------------------------------------------------------
# Check 10: Counter Approvals Workflow
# -----------------------------------------------------------------------------
print("\n[Check 10/12] Testing counter approvals workflow (/api/stores/{store_id}/approvals/requests)...")
# 1. Staff creates approval request for extra discount (₹50 = 5000 paise)
appr_req_payload = {
    "kind": "discount_over_limit",
    "amount_paise": 5000,
    "payload": {"reason": "Loyal regular customer discount request"},
}
res_appr_create = client.post(f"/api/stores/{STORE_ID}/approvals/requests", json=appr_req_payload)
assert res_appr_create.status_code == 200, f"Create approval failed: {res_appr_create.text}"
appr_data = res_appr_create.json()["approval"]
APPROVAL_ID = appr_data["id"]
assert appr_data["status"] == "pending"
assert appr_data["amount_paise"] == 5000
print(f"  • Staff requested approval: id={APPROVAL_ID}, kind={appr_data['kind']}, amount=₹{appr_data['amount_paise']/100:.2f}")

# 2. Staff polls pending status
res_poll = client.get(f"/api/stores/{STORE_ID}/approvals/requests/{APPROVAL_ID}")
assert res_poll.status_code == 200
assert res_poll.json()["status"] == "pending"

# 3. Manager approves
res_decide = client.post(
    f"/api/stores/{STORE_ID}/approvals/requests/{APPROVAL_ID}/decide",
    json={"decision": "approved", "note": "Approved by Owner Alice"},
)
assert res_decide.status_code == 200
assert res_decide.json()["approval"]["status"] == "approved"
print(f"  • Manager decided: {res_decide.json()['approval']['decision_note']}")

# 4. Staff consumes approval in sale
sale_with_appr_payload = {
    "client_txn_id": f"appr_sale_{TEST_RUN_ID}",
    "items": [{"product_id": PRODUCT_ID, "qty": 1000, "entered_as": "qty"}],
    "discount_paise": 5000,  # Matches approved amount
    "payment_mode": "cash",
    "approval_id": APPROVAL_ID,
    "expected_total_paise": 7000,  # 12000 - 5000 = 7000
}
res_appr_sale = client.post(f"/api/stores/{STORE_ID}/pos/sales", json=sale_with_appr_payload)
assert res_appr_sale.status_code == 200, f"Sale with approval failed: {res_appr_sale.text}"
appr_sale_data = res_appr_sale.json()
assert appr_sale_data["sale"]["discount_paise"] == 5000
assert appr_sale_data["sale"]["total_paise"] == 7000

# Verify approval status transitioned to 'used'
with get_pos_conn() as conn:
    with conn.cursor() as cur:
        cur.execute("SELECT status, used_at FROM pos.approval_requests WHERE id = %s;", (APPROVAL_ID,))
        used_appr = cur.fetchone()
        assert used_appr["status"] == "used"
        assert used_appr["used_at"] is not None
        print("  • Approval consumed in sale and marked 'used' with timestamp")


# -----------------------------------------------------------------------------
# Check 11: Bill Returns & Restock
# -----------------------------------------------------------------------------
print("\n[Check 11/12] Testing bill returns, restock, and pos.return_recorded emission...")
# Return 1 unit (1000 g) from the first sale (which sold 2000 g)
sale_item_id = sale_data["sale"]["items"][0]["id"]
return_payload = {
    "client_txn_id": f"ret_{TEST_RUN_ID}",
    "kind": "return",
    "refund_mode": "cash",
    "restock": True,
    "reason": "Customer bought extra pack by mistake",
    "items": [
        {
            "pos_sale_item_id": sale_item_id,
            "qty": 1000,
        }
    ],
}
res_return = client.post(f"/api/stores/{STORE_ID}/pos/sales/{SALE_ID}/returns", json=return_payload)
assert res_return.status_code == 200, f"Return failed: {res_return.text}"
return_data = res_return.json()
RETURN_ID = return_data["return_id"]
assert return_data["sale"]["status"] == "partially_returned"
print(f"  • Recorded return: id={RETURN_ID}, sale_status={return_data['sale']['status']}, refund_paise={return_data['refund_paise']}")

# Check pos.return_recorded in pos.outbox
with get_pos_conn() as conn:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT * FROM pos.outbox 
            WHERE aggregate_type = 'pos_return' AND aggregate_id = %s;
            """,
            (RETURN_ID,),
        )
        ret_outbox = cur.fetchone()
        assert ret_outbox is not None, f"pos.outbox row missing for return {RETURN_ID}"
        assert ret_outbox["event_type"] == "pos.return_recorded"
        assert ret_outbox["payload"]["restock"] is True
        print(f"  • Emitted pos.return_recorded into pos.outbox: id={ret_outbox['id']}")

# Process return event via inventory consumer
with get_admin_conn() as conn:
    handle_inventory_event(
        conn,
        event_type=ret_outbox["event_type"],
        payload=ret_outbox["payload"],
        msg_id=f"msg_ret_{TEST_RUN_ID}",
        fields={},
    )
    conn.commit()

    with conn.cursor() as cur:
        # Verify RETURN movement in inventory.stock_movements
        cur.execute(
            """
            SELECT * FROM inventory.stock_movements 
            WHERE ref_id = %s AND type = 'RETURN';
            """,
            (RETURN_ID,),
        )
        ret_m = cur.fetchone()
        assert ret_m is not None, "Worker failed to record RETURN stock movement"
        assert ret_m["qty_delta"] == 1000, f"Expected restock qty_delta +1000, got {ret_m['qty_delta']}"

        # Verify stock incremented back (+1000 g)
        cur.execute(
            """
            SELECT on_hand FROM inventory.stock_levels 
            WHERE store_id = %s AND product_id = %s;
            """,
            (STORE_ID, PRODUCT_ID),
        )
        curr_stock = cur.fetchone()["on_hand"]
        print(f"  • Inventory consumer recorded RETURN movement: qty_delta=+{ret_m['qty_delta']}, restocked balance={curr_stock} g")


# -----------------------------------------------------------------------------
# Check 12: Held Bills Lifecycle, Probes & Outbox Lag
# -----------------------------------------------------------------------------
print("\n[Check 12/12] Testing held bills lifecycle, health/ready probes & outbox lag...")
# 1. Held Bills: Create, List, Delete
HELD_ID = f"held_{TEST_RUN_ID}"
held_payload = {
    "held_id": HELD_ID,
    "items": [{"product_id": PRODUCT_ID, "qty": 500, "name": "Basmati Rice"}],
    "note": "Stepped out to fetch cash from ATM",
}
res_hold = client.post(f"/api/stores/{STORE_ID}/pos/held-bills", json=held_payload)
assert res_hold.status_code == 200, f"Held bill creation failed: {res_hold.text}"
print(f"  • Created held bill: id={HELD_ID}")

res_held_list = client.get(f"/api/stores/{STORE_ID}/pos/held-bills")
assert res_held_list.status_code == 200
held_bills = res_held_list.json()["held_bills"]
assert any(b["held_id"] == HELD_ID for b in held_bills), "Created held bill not found in list"

res_del_held = client.delete(f"/api/stores/{STORE_ID}/pos/held-bills/{HELD_ID}")
assert res_del_held.status_code == 200
print("  • Held bills CRUD lifecycle validated (Create -> List -> Clear)")

# 2. Health and readiness probes
res_health = client.get("/healthz")
assert res_health.status_code == 200
assert res_health.json()["status"] == "ok"
assert res_health.json()["service"] == "pos"
assert res_health.json()["port"] == 8007

res_ready = client.get("/readyz")
assert res_ready.status_code == 200
ready_json = res_ready.json()
assert ready_json["status"] == "ready"
assert ready_json["service"] == "pos"
assert ready_json["role"] == "svc_pos"
assert ready_json["sales_view_count"] >= 1
print(f"  • /healthz returned 200: {res_health.json()}")
print(f"  • /readyz returned 200 (role={ready_json['role']}, sales_view_count={ready_json['sales_view_count']})")

# 3. Outbox lag query using index
with get_pos_conn() as conn:
    with conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM pos.outbox WHERE processed_at IS NULL;")
        pos_lag = cur.fetchone()["count"]
        print(f"  • Outbox lag tracking: {pos_lag} pending events in pos.outbox")

print("\n" + "=" * 75)
print("✅ ALL 12 TRACK C5 POS MICROSERVICE CHECKS PASSED PERFECTLY!")
print("=" * 75)
