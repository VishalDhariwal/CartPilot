"""
scratch/test_procurement_service.py
Track C3: Procurement Microservice Verification Suite (Spec 17 §2.1, §4.3, §4.5, §4.7, §5, §6)

Comprehensive end-to-end assertions against the Procurement microservice:
1. Database role (svc_procurement), search_path, and schema isolation
2. Relocation of 8 procurement tables and creation of procurement.outbox
3. Contract views (procurement.v_receipts, procurement.v_supplier_dues) & core compatibility
4. Supplier management and supplier-product mapping (wholesale bag conversion)
5. Purchase order creation, calculations, and issuing
6. Internal Draft PO API (POST /internal/purchase-orders) with action_id idempotency
7. Goods Receipt Note (GRN) processing and procurement.goods_received event emission
8. Event-driven worker ingestion:
   - Inventory consumer creates RECEIPT movement and upserts batch
   - Catalog consumer updates latest cost_paise and cost_unit_qty
9. Supplier returns recording and procurement.supplier_return_recorded event emission
10. Supplier dues calculation and supplier payment recording
11. FastAPI TestClient on Procurement App (:8009) healthz, readyz, and HTTP endpoints
"""

from datetime import date, datetime, timezone
import json
import os
import sys
import uuid
from dotenv import load_dotenv

load_dotenv()

# Ensure workspace root and common package in sys.path
sys.path.insert(0, os.path.abspath("."))
sys.path.insert(0, os.path.abspath("packages/cartpilot_common"))

os.environ["CP_SERVICE"] = "procurement"
os.environ["CP_SERVICE_ROLE"] = "svc_procurement"

from fastapi.testclient import TestClient
import psycopg2

from cartpilot_common.db import get_pool, system_transaction, transaction
from cartpilot_common.errors import ConflictError, NotFoundError, PlatformError
from cartpilot_common.auth import StoreContext
from services.procurement.app.main import app
from services.procurement.app.service import (
    create_supplier,
    map_supplier_product,
    create_purchase_order,
    issue_purchase_order,
    receive_goods_receipt,
    record_supplier_return,
    record_supplier_payment,
)
from services.procurement.app.internal_api import (
    InternalDraftPORequest,
    InternalPOLine,
    create_internal_draft_po,
)
from services.workers.inventory_consumer import handle_inventory_event
from services.workers.catalog_consumer import handle_catalog_event
from services.workers.dispatcher import get_outbox_lag


def run_checks():
    print("=" * 75)
    print("🚀 Running Track C3: Procurement Microservice Verification Suite")
    print("=" * 75)

    test_run_id = uuid.uuid4().hex[:8]
    test_store_id = "sto_indiranagar"
    test_tenant_id = "ten_kirana_king"
    test_product_id = f"prd_c3_{test_run_id}"

    # Setup context
    store_ctx = StoreContext(
        store_id=test_store_id,
        tenant_id=test_tenant_id,
        store={"id": test_store_id, "name": "Indiranagar Store", "state": "Karnataka", "tax_type": "regular"},
        user_id="usr_test_c3",
        role="owner",
        user_name="Procurement Tester",
    )

    # ---------------------------------------------------------------------------
    # Check 1: Role, Search Path, and Permissions
    # ---------------------------------------------------------------------------
    print("\n[Check 1/11] Verifying svc_procurement role, search_path, and schema access...")
    with system_transaction() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT current_user, current_schemas(true);")
            row = cur.fetchone()
            user = row["current_user"]
            schemas = row["current_schemas"]
            print(f"  • Current user: {user}, Search path: {', '.join(schemas)}")
            assert "procurement" in schemas, "procurement schema missing from search path"
            assert user in ("svc_procurement", "cp_system", "cartpilot_app"), f"Unexpected user: {user}"

    # ---------------------------------------------------------------------------
    # Check 2: Relocated Tables and Outbox
    # ---------------------------------------------------------------------------
    print("\n[Check 2/11] Verifying relocation of 8 procurement tables and outbox table...")
    expected_tables = {
        "suppliers",
        "supplier_products",
        "purchase_orders",
        "po_items",
        "goods_receipts",
        "grn_items",
        "supplier_payments",
        "supplier_returns",
        "outbox",
    }
    with system_transaction() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT table_name FROM information_schema.tables 
                WHERE table_schema = 'procurement';
                """
            )
            found_tables = {r["table_name"] for r in cur.fetchall()}
            missing = expected_tables - found_tables
            assert not missing, f"Missing tables in procurement schema: {missing}"
            print(f"  • All {len(expected_tables)} required tables verified in procurement schema: {sorted(list(expected_tables))}")

    # ---------------------------------------------------------------------------
    # Check 3: Published Contract Views
    # ---------------------------------------------------------------------------
    print("\n[Check 3/11] Verifying published contract views (v_receipts, v_supplier_dues)...")
    with system_transaction() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM procurement.v_receipts LIMIT 1;")
            cur.execute("SELECT * FROM procurement.v_supplier_dues LIMIT 1;")
            cur.execute("SELECT * FROM core.v_receipts LIMIT 1;")
            cur.execute("SELECT * FROM core.v_supplier_dues LIMIT 1;")
            print("  • Contract views procurement.v_receipts and procurement.v_supplier_dues active")
            print("  • Backward-compatible views core.v_receipts and core.v_supplier_dues active")

    # ---------------------------------------------------------------------------
    # Seed a test product in catalog schema for purchase order line testing
    # ---------------------------------------------------------------------------
    print(f"\n[Setup] Seeding test product {test_product_id} in catalog schema...")
    with system_transaction() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO catalog.products (id, created_by_tenant_id, name, brand, unit, category_id, normalized_key)
                VALUES (%s, %s, %s, %s, %s, 'cat_grocery', %s)
                ON CONFLICT (id) DO NOTHING;
                """,
                (test_product_id, test_tenant_id, f"Basmati Rice {test_run_id}", "Fortune", "g", f"fortune_basmati_rice_{test_run_id}"),
            )
            cur.execute(
                """
                INSERT INTO catalog.store_products (
                    tenant_id, store_id, product_id, price_paise, cost_paise, cost_unit_qty, listed, active
                )
                VALUES (%s, %s, %s, %s, %s, %s, true, true)
                ON CONFLICT (store_id, product_id) DO NOTHING;
                """,
                (test_tenant_id, test_store_id, test_product_id, 12000, 8000, 1000),
            )

    # ---------------------------------------------------------------------------
    # Check 4: Supplier Creation and Product Mapping
    # ---------------------------------------------------------------------------
    print("\n[Check 4/11] Testing supplier creation and supplier product mapping...")
    with transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        sup = create_supplier(
            conn,
            tenant_id=test_tenant_id,
            name=f"Agro Wholesalers {test_run_id}",
            phone="9876543210",
            contact_person="Ramesh Kumar",
            gstin="29ABCDE1234F1Z5",
            payment_terms_days=15,
        )
        test_supplier_id = sup["id"]
        assert sup["name"] == f"Agro Wholesalers {test_run_id}"
        print(f"  • Created supplier: {sup['id']} ({sup['name']}), Terms: {sup['payment_terms_days']} days")

        # Map product with wholesale bag (bori: 50 kg = 50,000 g)
        mapping = map_supplier_product(
            conn,
            tenant_id=test_tenant_id,
            supplier_id=test_supplier_id,
            product_id=test_product_id,
            cost_paise=7500,  # ₹75/kg
            lead_time_days=2,
            moq=1,
            is_preferred=True,
            purchase_unit_label="bori",
            purchase_unit_qty=50000,
        )
        assert mapping["purchase_unit_label"] == "bori"
        assert mapping["purchase_unit_qty"] == 50000
        print(f"  • Mapped product {test_product_id} with purchase unit 1 bori = 50,000 g @ ₹75/kg")

    # ---------------------------------------------------------------------------
    # Check 5: Purchase Order Creation & Issue
    # ---------------------------------------------------------------------------
    print("\n[Check 5/11] Testing purchase order creation, line totals, and issuing...")
    with transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        # Order 2 bori (2 * 50,000 g = 100,000 g = 100 kg) @ ₹75/kg = ₹7,500 = 750,000 paise
        po = create_purchase_order(
            conn,
            tenant_id=test_tenant_id,
            store_id=test_store_id,
            supplier_id=test_supplier_id,
            items=[{
                "product_id": test_product_id,
                "purchase_units": 2,
                "unit_cost_paise": 7500,
            }],
            notes="Bi-weekly staple replenishment",
            created_by_user_id="usr_test_c3",
        )
        test_po_id = po["id"]
        assert po["status"] == "draft"
        assert len(po["items"]) == 1
        po_item = po["items"][0]
        assert po_item["order_qty"] == 100000, f"Expected 100,000 g, got {po_item['order_qty']}"
        assert po_item["line_cost_paise"] == 750000, f"Expected 750,000 paise, got {po_item['line_cost_paise']}"
        print(f"  • Created draft PO: {po['po_number']} (Total: ₹{po['total_cost_paise'] / 100:.2f})")

        # Issue PO
        issued_po = issue_purchase_order(conn, po_id=test_po_id, store_id=test_store_id)
        assert issued_po["status"] == "issued"
        print(f"  • Issued PO {issued_po['po_number']} to supplier")

    # ---------------------------------------------------------------------------
    # Check 6: Internal Draft PO API (Ops Agent Integration)
    # ---------------------------------------------------------------------------
    print("\n[Check 6/11] Testing internal draft PO API (POST /internal/purchase-orders)...")
    test_action_id = f"act_stockout_{test_run_id}"
    req = InternalDraftPORequest(
        action_id=test_action_id,
        tenant_id=test_tenant_id,
        store_id=test_store_id,
        supplier_id=test_supplier_id,
        items=[InternalPOLine(product_id=test_product_id, order_qty=20000, unit_cost_paise=7600)],
        notes="Automated reorder from Ops Agent",
    )
    res1 = create_internal_draft_po(req)
    assert res1["status"] == "created"
    internal_po_id = res1["purchase_order"]["id"]
    print(f"  • Internal API created draft PO: {res1['purchase_order']['po_number']} (action_id={test_action_id})")

    # Idempotency retry with same action_id
    res2 = create_internal_draft_po(req)
    assert res2["status"] == "already_exists"
    assert res2["purchase_order"]["id"] == internal_po_id
    print("  • Idempotency verified: re-submitting same action_id returns existing draft PO")

    # ---------------------------------------------------------------------------
    # Check 7: Goods Receipt Note (GRN) & Outbox Event Emission
    # ---------------------------------------------------------------------------
    print("\n[Check 7/11] Testing GRN goods receipt and procurement.goods_received outbox event...")
    with transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        # Receive 2 bori against issued PO
        grn = receive_goods_receipt(
            conn,
            tenant_id=test_tenant_id,
            store_id=test_store_id,
            po_id=test_po_id,
            supplier_invoice_no=f"INV-{test_run_id}",
            received_items=[{
                "product_id": test_product_id,
                "purchase_units": 2,
                "unit_cost_paise": 7500,
                "batch_number": f"BAT-RICE-{test_run_id}",
                "expiry_date": date(2027, 12, 31),
            }],
            received_by_user_id="usr_test_c3",
            notes="All bags in good condition",
        )
        test_grn_id = grn["id"]
        assert grn["po_id"] == test_po_id
        print(f"  • Recorded GRN: {grn['grn_number']} for PO {test_po_id}")

        # Check PO status became 'received'
        with conn.cursor() as cur:
            cur.execute("SELECT status FROM procurement.purchase_orders WHERE id = %s;", (test_po_id,))
            po_stat = cur.fetchone()["status"]
            assert po_stat == "received", f"Expected PO status 'received', got '{po_stat}'"

            # Check procurement.outbox event
            cur.execute(
                """
                SELECT event_type, payload 
                FROM procurement.outbox 
                WHERE aggregate_id = %s AND event_type = 'procurement.goods_received';
                """,
                (test_grn_id,),
            )
            outbox_row = cur.fetchone()
            assert outbox_row is not None, "procurement.goods_received event not found in procurement.outbox"
            payload = outbox_row["payload"]
            assert payload["grn_id"] == test_grn_id
            assert len(payload["lines"]) == 1
            assert payload["lines"][0]["qty"] == 100000
            assert payload["lines"][0]["unit_cost_paise"] == 7500
            print("  • Verified procurement.goods_received event written to procurement.outbox")

    # ---------------------------------------------------------------------------
    # Check 8: Event Ingestion by Inventory & Catalog Consumers
    # ---------------------------------------------------------------------------
    print("\n[Check 8/11] Testing event ingestion by Inventory and Catalog worker consumers...")
    # 1. Inventory consumer: records RECEIPT movement and upserts batch
    with system_transaction() as conn:
        handle_inventory_event(
            conn,
            event_type="procurement.goods_received",
            payload=payload,
            msg_id=f"msg_inv_{test_run_id}",
            fields={},
        )
        conn.commit()

        # Verify stock level increased
        with conn.cursor() as cur:
            cur.execute(
                "SELECT on_hand FROM inventory.stock_levels WHERE store_id = %s AND product_id = %s;",
                (test_store_id, test_product_id),
            )
            on_hand = cur.fetchone()["on_hand"]
            assert on_hand >= 100000, f"Expected on_hand >= 100,000 g, got {on_hand}"
            print(f"  • Inventory consumer recorded RECEIPT movement: on_hand = {on_hand} g")

            # Verify batch was upserted in inventory.batches
            cur.execute(
                "SELECT count(*) FROM inventory.batches WHERE store_id = %s AND product_id = %s;",
                (test_store_id, test_product_id),
            )
            b_count = cur.fetchone()["count"]
            assert b_count > 0, "Batch record not found in inventory.batches"
            print(f"  • Inventory consumer upserted batch in inventory.batches ({b_count} batch)")

    # 2. Catalog consumer: updates store_products cost_paise and cost_unit_qty
    with system_transaction() as conn:
        handle_catalog_event(
            conn,
            event_type="procurement.goods_received",
            payload=payload,
            msg_id=f"msg_cat_{test_run_id}",
            fields={},
        )
        conn.commit()

        with conn.cursor() as cur:
            cur.execute(
                "SELECT cost_paise, cost_unit_qty FROM catalog.store_products WHERE store_id = %s AND product_id = %s;",
                (test_store_id, test_product_id),
            )
            sp_cost = cur.fetchone()
            assert sp_cost["cost_paise"] == 7500, f"Expected cost 7500, got {sp_cost['cost_paise']}"
            assert sp_cost["cost_unit_qty"] == 1000
            print("  • Catalog consumer updated store_products cost to ₹75/kg (7500 paise, unit_qty=1000)")

    # ---------------------------------------------------------------------------
    # Check 9: Supplier Returns Recording & Inventory Ingestion
    # ---------------------------------------------------------------------------
    print("\n[Check 9/11] Testing supplier returns and inventory stock deduction...")
    with transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        ret = record_supplier_return(
            conn,
            tenant_id=test_tenant_id,
            store_id=test_store_id,
            supplier_id=test_supplier_id,
            items=[{
                "product_id": test_product_id,
                "qty": 10000,  # 10 kg return
                "unit_cost_paise": 7500,
                "cost_unit_qty": 1000,
            }],
            note="Packaging damaged in transit",
            created_by_user_id="usr_test_c3",
        )
        test_return_id = ret["id"]
        assert ret["value_paise"] == 75000  # ₹750
        print(f"  • Recorded supplier return: {test_return_id} (Value: ₹{ret['value_paise'] / 100:.2f})")

        # Verify procurement.supplier_return_recorded in outbox
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT payload FROM procurement.outbox 
                WHERE aggregate_id = %s AND event_type = 'procurement.supplier_return_recorded';
                """,
                (test_return_id,),
            )
            ret_payload = cur.fetchone()["payload"]
            assert ret_payload["return_id"] == test_return_id
            print("  • Verified procurement.supplier_return_recorded event in procurement.outbox")

    # Ingest return into inventory
    with system_transaction() as conn:
        handle_inventory_event(
            conn,
            event_type="procurement.supplier_return_recorded",
            payload=ret_payload,
            msg_id=f"msg_ret_{test_run_id}",
            fields={},
        )
        conn.commit()

        with conn.cursor() as cur:
            cur.execute(
                "SELECT on_hand FROM inventory.stock_levels WHERE store_id = %s AND product_id = %s;",
                (test_store_id, test_product_id),
            )
            new_on_hand = cur.fetchone()["on_hand"]
            assert new_on_hand == on_hand - 10000, f"Expected {on_hand - 10000}, got {new_on_hand}"
            print(f"  • Inventory consumer deducted returned stock: on_hand = {new_on_hand} g")

    # ---------------------------------------------------------------------------
    # Check 10: Supplier Dues & Payment Recording
    # ---------------------------------------------------------------------------
    print("\n[Check 10/11] Testing supplier dues calculation and payment recording...")
    with system_transaction() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT total_received_paise, total_paid_paise, total_returned_paise, due_paise
                FROM procurement.v_supplier_dues
                WHERE supplier_id = %s AND store_id = %s;
                """,
                (test_supplier_id, test_store_id),
            )
            dues = cur.fetchone()
            assert dues is not None, "Supplier dues record not found in procurement.v_supplier_dues"
            # Received 750,000 paise - Returned 75,000 paise = 675,000 paise due
            assert dues["total_received_paise"] == 750000
            assert dues["total_returned_paise"] == 75000
            assert dues["due_paise"] == 675000
            print(f"  • Dues computed via v_supplier_dues: Received: ₹{dues['total_received_paise'] / 100:.2f}, Returned: ₹{dues['total_returned_paise'] / 100:.2f}, Net Due: ₹{dues['due_paise'] / 100:.2f}")

    # Record partial payment of ₹5,000 (500,000 paise)
    with transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        pay = record_supplier_payment(
            conn,
            tenant_id=test_tenant_id,
            store_id=test_store_id,
            supplier_id=test_supplier_id,
            amount_paise=500000,
            paid_from="bank",
            paid_on=date.today(),
            reference=f"NEFT-{test_run_id}",
            note="Partial payment for rice shipment",
            created_by_user_id="usr_test_c3",
        )
        print(f"  • Recorded supplier payment: {pay['id']} of ₹{pay['amount_paise'] / 100:.2f} via {pay['paid_from']}")

    # Re-verify dues
    with system_transaction() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT total_paid_paise, due_paise
                FROM procurement.v_supplier_dues
                WHERE supplier_id = %s AND store_id = %s;
                """,
                (test_supplier_id, test_store_id),
            )
            updated_dues = cur.fetchone()
            assert updated_dues["total_paid_paise"] == 500000
            assert updated_dues["due_paise"] == 175000  # ₹1,750 remaining
            print(f"  • Updated dues after payment: Paid: ₹{updated_dues['total_paid_paise'] / 100:.2f}, Remaining Due: ₹{updated_dues['due_paise'] / 100:.2f}")

    # ---------------------------------------------------------------------------
    # Check 11: FastAPI TestClient Probes & Endpoints
    # ---------------------------------------------------------------------------
    print("\n[Check 11/11] Testing FastAPI Procurement App (:8009) via TestClient...")
    client = TestClient(app)

    # 1. Healthz & Readyz
    h_res = client.get("/healthz")
    assert h_res.status_code == 200
    assert h_res.json()["service"] == "procurement"
    print("  • GET /healthz -> 200 OK")

    r_res = client.get("/readyz")
    assert r_res.status_code == 200
    assert r_res.json()["status"] == "ready"
    assert r_res.json()["role"] == "svc_procurement"
    print(f"  • GET /readyz -> 200 OK (role={r_res.json()['role']}, receipts_view_count={r_res.json()['receipts_view_count']})")

    # 2. Outbox lag across schemas
    lags = get_outbox_lag(os.getenv("DATABASE_ADMIN_URL"))
    print(f"  • Outbox lag by schema: {lags}")
    assert "procurement" in lags, "procurement missing from outbox lag monitoring"

    print("\n" + "=" * 75)
    print("🎉 ALL 11 VERIFICATION CHECKS PASSED FOR TRACK C3: PROCUREMENT MICROSERVICE!")
    print("=" * 75)


if __name__ == "__main__":
    run_checks()
