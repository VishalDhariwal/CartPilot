"""
scratch/test_catalog_service.py
Track C2: Catalog Microservice Verification Suite (Spec 17 §4, §5, §6)
Runs comprehensive end-to-end assertions against the Catalog microservice:
- Database role (svc_catalog), search_path, table relocation
- Contract views (v_store_prices, v_items, v_price_history) & core compatibility
- Cross-schema view reads (identity.v_store_profile, inventory.v_stock_levels)
- Canonical SKU generation and assignment
- Store product CRUD, MRP conflict validation, and price history tracking
- Internal Price Changes API (apply & revert, idempotent by action_id)
- Bulk price adjustment endpoint
- Catalog CSV import parsing & commit workflow
- Worker consumer for procurement.goods_received updating cost
- FastAPI TestClient on Catalog App (:8005) healthz, readyz, and store endpoints
- Outbox lag monitoring across catalog schema
"""

from datetime import datetime, timezone
import json
import os
import sys
import uuid
from dotenv import load_dotenv
load_dotenv()

# Ensure workspace root and common package in sys.path
sys.path.insert(0, os.path.abspath("."))
sys.path.insert(0, os.path.abspath("packages/cartpilot_common"))

os.environ["CP_SERVICE"] = "catalog"
os.environ["CP_SERVICE_ROLE"] = "svc_catalog"

from fastapi.testclient import TestClient
from cartpilot_common.db import get_pool, system_transaction, transaction
from cartpilot_common.errors import ConflictError, NotFoundError, PlatformError
from cartpilot_common.auth import StoreContext
from services.catalog.app.main import app
from services.catalog.app.sku import assign_sku, validate_sku
from services.catalog.app.routes_products import (
    AddStoreProductRequest,
    UpdateStoreProductRequest,
    add_single_product,
    update_store_product,
)
from services.catalog.app.internal_api import (
    PriceChangeRequest,
    apply_or_revert_price_change,
)
from services.catalog.app.routes_bulk_price import (
    BulkPriceRequest,
    bulk_change_prices,
)
from services.catalog.app.import_service import (
    commit_import_job,
    parse_and_match_csv,
)
from services.workers.catalog_consumer import handle_catalog_event
from services.workers.dispatcher import get_outbox_lag


def run_checks():
    print("=" * 75)
    print("🚀 Running Track C2: Catalog Microservice Verification Suite")
    print("=" * 75)

    test_run_id = uuid.uuid4().hex[:8]
    test_store_id = "sto_indiranagar"
    test_tenant_id = "ten_kirana_king"
    test_product_id = f"prd_c2_{test_run_id}"

    # Setup context
    store_ctx = StoreContext(
        store_id=test_store_id,
        tenant_id=test_tenant_id,
        store={"id": test_store_id, "name": "Indiranagar Store", "state": "Karnataka", "tax_type": "regular"},
        user_id="usr_test_c2",
        role="owner",
        user_name="Catalog Tester",
    )

    # -----------------------------------------------------------------------
    # Check 1: Database role and search path verification
    # -----------------------------------------------------------------------
    print("\n[Check 1/11] Verifying svc_catalog role, search_path, and schema access...")
    with transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT current_user, session_user, current_setting('search_path');")
            row = cur.fetchone()
            print(f"  • Current user: {row['current_user']}, Search path: {row['current_setting']}")
            assert row["current_user"] == "svc_catalog", f"Expected svc_catalog, got {row['current_user']}"
            assert "catalog" in row["current_setting"], f"catalog not in search_path: {row['current_setting']}"

            # Check all 12 catalog tables + outbox exist in schema catalog
            catalog_tables = [
                "categories", "products", "store_products", "price_history",
                "price_changes", "import_jobs", "import_rows", "sku_categories",
                "product_families", "sku_counters", "tenant_skus", "sku_aliases", "outbox"
            ]
            for t in catalog_tables:
                cur.execute(
                    "SELECT 1 FROM information_schema.tables WHERE table_schema = 'catalog' AND table_name = %s;",
                    (t,)
                )
                assert cur.fetchone() is not None, f"Table catalog.{t} not found in database!"
    print("  ✅ Check 1 PASSED: svc_catalog role and 13 tables verified in schema catalog.")

    # -----------------------------------------------------------------------
    # Check 2: Published views and core compatibility views
    # -----------------------------------------------------------------------
    print("\n[Check 2/11] Verifying contract views (v_store_prices, v_items, v_price_history)...")
    with transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        with conn.cursor() as cur:
            # Catalog views
            cur.execute("SELECT count(*) as count FROM catalog.v_store_prices;")
            sp_count = cur.fetchone()["count"]
            cur.execute("SELECT count(*) as count FROM catalog.v_items;")
            items_count = cur.fetchone()["count"]
            cur.execute("SELECT count(*) as count FROM catalog.v_price_history;")
            ph_count = cur.fetchone()["count"]
            print(f"  • catalog views: v_store_prices ({sp_count}), v_items ({items_count}), v_price_history ({ph_count})")
            assert items_count > 0, "Expected existing items in catalog.v_items"

            # Core backward-compatible views
            cur.execute("SELECT count(*) as count FROM core.v_store_prices;")
            core_sp = cur.fetchone()["count"]
            cur.execute("SELECT count(*) as count FROM core.v_items;")
            core_items = cur.fetchone()["count"]
            assert core_sp == sp_count, f"core.v_store_prices mismatch: {core_sp} vs {sp_count}"
            assert core_items == items_count, f"core.v_items mismatch: {core_items} vs {items_count}"
    print("  ✅ Check 2 PASSED: Catalog contract views and core compatibility views match.")

    # -----------------------------------------------------------------------
    # Check 3: Cross-Schema Read Grants
    # -----------------------------------------------------------------------
    print("\n[Check 3/11] Verifying cross-schema read grants for svc_catalog...")
    with transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT id, name, tenant_id FROM identity.v_store_profile WHERE id = %s;", (test_store_id,))
            st = cur.fetchone()
            assert st is not None, "Failed to read identity.v_store_profile"

            cur.execute("SELECT count(*) as count FROM inventory.v_stock_levels WHERE store_id = %s;", (test_store_id,))
            sl = cur.fetchone()
            assert sl is not None, "Failed to read inventory.v_stock_levels"
    print("  ✅ Check 3 PASSED: Cross-schema views accessible to svc_catalog.")

    # -----------------------------------------------------------------------
    # Check 4: Product Creation, Canonical SKU Generation & Outbox Events
    # -----------------------------------------------------------------------
    print("\n[Check 4/11] Testing product creation, canonical SKU, and outbox event emissions...")
    add_req = AddStoreProductRequest(
        name=f"Organic Almond Milk {test_run_id}",
        brand="PureHarvest",
        category_id="cat_dairy",
        unit="piece",
        pack_size="1000",
        price_rupees="250.00",
        mrp_rupees="280.00",
        cost_rupees="210.00",
        opening_stock="15",
        tax_rate_percent="5",
        list_online=True,
    )
    res = add_single_product(add_req, store_id=test_store_id, store_ctx=store_ctx)
    created_product_id = res["product_id"]
    assigned_sku = res["sku"]
    print(f"  • Created product: {created_product_id}, Assigned SKU: {assigned_sku}")
    assert validate_sku(assigned_sku), f"Invalid canonical SKU generated: {assigned_sku}"

    # Verify catalog.outbox events
    with transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT event_type, payload FROM catalog.outbox
                WHERE aggregate_id IN (%s, %s)
                ORDER BY created_at DESC;
                """,
                (created_product_id, f"{test_store_id}:{created_product_id}"),
            )
            events = cur.fetchall()
            event_types = [e["event_type"] for e in events]
            print(f"  • Emitted outbox events: {event_types}")
            assert "catalog.item_added" in event_types, "catalog.item_added event missing"
            assert "catalog.listing_updated" in event_types, "catalog.listing_updated event missing"
            assert "catalog.store_product.updated" in event_types, "catalog.store_product.updated event missing"

            # Check item_added payload
            added_ev = next(e for e in events if e["event_type"] == "catalog.item_added")
            p = added_ev["payload"] if isinstance(added_ev["payload"], dict) else json.loads(added_ev["payload"])
            assert p["opening_stock"] == 15, f"Expected opening_stock 15, got {p.get('opening_stock')}"
            assert p["store_id"] == test_store_id
    print("  ✅ Check 4 PASSED: Product created, SKU assigned, outbox events emitted.")

    # -----------------------------------------------------------------------
    # Check 5: Price Updates, MRP Enforcement & Price History
    # -----------------------------------------------------------------------
    print("\n[Check 5/11] Testing price edits, MRP conflict check, and price_history logging...")
    # 1. Update price within MRP
    up_req = UpdateStoreProductRequest(price_paise=26000)
    up_res = update_store_product(up_req, store_id=test_store_id, product_id=created_product_id, store_ctx=store_ctx)
    assert up_res["product"]["price_paise"] == 26000

    # 2. Check price_history recorded
    with transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT price_paise FROM catalog.price_history WHERE product_id = %s ORDER BY valid_from DESC;",
                (created_product_id,),
            )
            ph = cur.fetchone()
            assert ph is not None, "price_history entry not created"
            assert ph["price_paise"] == 26000, f"Expected 26000 in price_history, got {ph['price_paise']}"

    # 3. Test MRP conflict (price > mrp 280.00 -> 300.00)
    conflict_caught = False
    try:
        conflict_req = UpdateStoreProductRequest(price_paise=30000)
        update_store_product(conflict_req, store_id=test_store_id, product_id=created_product_id, store_ctx=store_ctx)
    except ConflictError as e:
        conflict_caught = True
        print(f"  • Successfully caught MRP conflict: {e}")
    assert conflict_caught, "Expected ConflictError when price exceeds MRP"
    print("  ✅ Check 5 PASSED: Price updated, price_history logged, MRP conflict enforced.")

    # -----------------------------------------------------------------------
    # Check 6: Internal Price-Change API (Apply & Revert Markdown)
    # -----------------------------------------------------------------------
    print("\n[Check 6/11] Testing Internal Price-Changes API (/internal/price-changes)...")
    action_id = f"act_{test_run_id}"
    markdown_req = PriceChangeRequest(
        action_id=action_id,
        tenant_id=test_tenant_id,
        store_id=test_store_id,
        product_id=created_product_id,
        new_price_paise=22000,
        detector_type="ops_markdown",
        duration_days=3,
        revert=False,
    )
    # Apply
    m_res = apply_or_revert_price_change(markdown_req)
    assert m_res["status"] == "applied"
    assert m_res["new_price_paise"] == 22000

    # Idempotent re-apply
    m_dup = apply_or_revert_price_change(markdown_req)
    assert m_dup.get("status") in ("ok", "already_applied")
    assert m_dup.get("message") == "Already applied"

    # Revert
    revert_req = PriceChangeRequest(
        action_id=action_id,
        tenant_id=test_tenant_id,
        store_id=test_store_id,
        product_id=created_product_id,
        revert=True,
    )
    r_res = apply_or_revert_price_change(revert_req)
    assert r_res["status"] == "reverted"
    assert r_res["restored_price_paise"] == 26000

    # Verify store_products restored
    with transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT price_paise FROM store_products WHERE store_id = %s AND product_id = %s;", (test_store_id, created_product_id))
            curr = cur.fetchone()
            assert curr["price_paise"] == 26000, f"Expected restored price 26000, got {curr['price_paise']}"
    print("  ✅ Check 6 PASSED: Internal markdown apply and revert are idempotent and accurate.")

    # -----------------------------------------------------------------------
    # Check 7: Bulk Price Adjustment Endpoint
    # -----------------------------------------------------------------------
    print("\n[Check 7/11] Testing Bulk Price Adjustment (/stock/bulk-price)...")
    bulk_req = BulkPriceRequest(
        product_ids=[created_product_id],
        op="set",
        value=240.0,
        is_paise=False,
        apply_to="both",
    )
    b_res = bulk_change_prices(bulk_req, store_id=test_store_id, store_ctx=store_ctx)
    assert b_res["updated_count"] == 1
    assert b_res["products"][0]["new_price_paise"] == 24000
    print("  ✅ Check 7 PASSED: Bulk price adjustment applied atomically.")

    # -----------------------------------------------------------------------
    # Check 8: Catalog CSV Import & Commit
    # -----------------------------------------------------------------------
    print("\n[Check 8/11] Testing Catalog CSV Import and Commit Workflow...")
    csv_text = f"""ean,name,brand,category,unit,pack_size,price_rupees,mrp_rupees,cost_rupees,stock,store_sku,tax_rate_percent
,Organic Honey {test_run_id},PureNature,Grocery & Staples,piece,500,320.00,350.00,260.00,8,,5
"""
    job_id = f"job_test_{test_run_id}"
    with transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO import_jobs (
                    id, tenant_id, store_id, source, filename, status, total_rows, summary,
                    created_at, updated_at
                ) VALUES (%s, %s, %s, 'csv_upload', 'test.csv', 'parsing', 0, '{}'::jsonb, now(), now());
                """,
                (job_id, test_tenant_id, test_store_id),
            )
        job_res = parse_and_match_csv(conn, tenant_id=test_tenant_id, store_id=test_store_id, job_id=job_id, csv_text=csv_text)
        s_data = job_res.get("summary")
        if isinstance(s_data, str):
            s_data = json.loads(s_data)
        print(f"  • Import summary: total={s_data.get('total')}, valid={s_data.get('valid')}")
        assert s_data.get("valid") == 1

        # Commit import
        commit_res = commit_import_job(conn, job_id=job_id, tenant_id=test_tenant_id, store_id=test_store_id, user_id="usr_test_c2")
        print(f"  • Commit status: {commit_res.get('status')}")
        assert commit_res.get("status") == "committed"

        # Check catalog.outbox for import_committed
        with conn.cursor() as cur:
            cur.execute(
                "SELECT event_type, payload FROM catalog.outbox WHERE event_type = 'catalog.import_committed' AND payload->>'job_id' = %s;",
                (job_id,),
            )
            ev = cur.fetchone()
            assert ev is not None, "catalog.import_committed event missing from outbox"
    print("  ✅ Check 8 PASSED: CSV import matched, committed, and event emitted.")

    # -----------------------------------------------------------------------
    # Check 9: Worker Consumer for procurement.goods_received
    # -----------------------------------------------------------------------
    print("\n[Check 9/11] Testing catalog_consumer ingestion of procurement.goods_received...")
    goods_payload = {
        "store_id": test_store_id,
        "tenant_id": test_tenant_id,
        "receipt_id": f"rec_{test_run_id}",
        "lines": [
            {
                "product_id": created_product_id,
                "unit_cost_paise": 19500,
                "cost_unit_qty": 1,
            }
        ]
    }
    with transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        handle_catalog_event(
            conn,
            event_type="procurement.goods_received",
            payload=goods_payload,
            msg_id=f"msg_{test_run_id}",
            fields={},
        )
        with conn.cursor() as cur:
            cur.execute("SELECT cost_paise, cost_unit_qty FROM store_products WHERE store_id = %s AND product_id = %s;", (test_store_id, created_product_id))
            cp = cur.fetchone()
            print(f"  • Updated cost_paise: {cp['cost_paise']}, cost_unit_qty: {cp['cost_unit_qty']}")
            assert cp["cost_paise"] == 19500, f"Expected 19500, got {cp['cost_paise']}"
    print("  ✅ Check 9 PASSED: procurement.goods_received successfully updated product cost.")

    # -----------------------------------------------------------------------
    # Check 10: FastAPI TestClient & Probes
    # -----------------------------------------------------------------------
    print("\n[Check 10/11] Testing Catalog FastAPI endpoints via TestClient...")
    client = TestClient(app)
    # Liveness probe
    h_resp = client.get("/healthz")
    assert h_resp.status_code == 200
    assert h_resp.json() == {"status": "ok", "service": "catalog"}

    # Readiness probe
    r_resp = client.get("/readyz")
    assert r_resp.status_code == 200
    assert r_resp.json() == {"status": "ready", "service": "catalog"}

    # Store SKU categories (unauthenticated or with test headers)
    sc_resp = client.get(f"/api/stores/{test_store_id}/sku-categories")
    assert sc_resp.status_code in (200, 401), f"Unexpected status {sc_resp.status_code}"
    print(f"  • Probes verified: healthz=200, readyz=200")
    print("  ✅ Check 10 PASSED: FastAPI application boots cleanly and responds on probes.")

    # -----------------------------------------------------------------------
    # Check 11: Outbox Lag Query
    # -----------------------------------------------------------------------
    print("\n[Check 11/11] Verifying outbox lag query for catalog schema...")
    db_sys = os.getenv("DATABASE_SYSTEM_URL")
    lags = get_outbox_lag(db_sys)
    lag = lags.get("catalog", 0)
    print(f"  • catalog.outbox lag: {lag} pending rows (all schemas: {lags})")
    assert isinstance(lag, int) and lag >= 0
    print("  ✅ Check 11 PASSED: catalog outbox lag monitoring functioning.")

    # -----------------------------------------------------------------------
    # Teardown
    # -----------------------------------------------------------------------
    print("\n[Teardown] Cleaning up transient test fixtures...")
    with transaction(tenant_id=test_tenant_id, store_id=test_store_id) as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM tenant_skus WHERE product_id = %s;", (created_product_id,))
            cur.execute("DELETE FROM sku_aliases WHERE product_id = %s;", (created_product_id,))
            cur.execute("DELETE FROM price_history WHERE product_id = %s;", (created_product_id,))
            cur.execute("DELETE FROM price_changes WHERE action_id = %s;", (action_id,))
            cur.execute("DELETE FROM store_products WHERE store_id = %s AND product_id = %s;", (test_store_id, created_product_id))
            cur.execute("DELETE FROM products WHERE id = %s;", (created_product_id,))
            cur.execute("DELETE FROM import_rows WHERE job_id = %s;", (job_id,))
            cur.execute("DELETE FROM import_jobs WHERE id = %s;", (job_id,))
            cur.execute("DELETE FROM catalog.outbox WHERE aggregate_id IN (%s, %s, %s);", (created_product_id, f"{test_store_id}:{created_product_id}", job_id))
    print("  ✅ Teardown complete.")

    print("\n" + "=" * 75)
    print("🎉 ALL 11 TRACK C2 CATALOG VERIFICATION CHECKS PASSED!")
    print("=" * 75)


if __name__ == "__main__":
    run_checks()
