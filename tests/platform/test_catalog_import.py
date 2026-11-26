import pytest
import csv
import io

from cartpilot_common.db import transaction
from cartpilot_common.ids import new_id
from services.catalog.app.import_service import (
    get_csv_template,
    parse_and_match_csv,
    commit_import_job,
    set_row_resolution,
)


def setup_import_store(conn):
    tenant_id = new_id("ten")
    store_id = new_id("sto")

    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO tenants (id, name, legal_name, status) VALUES (%s, 'Import Corp', 'Import Corp Ltd', 'active');",
            (tenant_id,),
        )
        cur.execute(
            """
            INSERT INTO stores (id, tenant_id, slug, name, phone, address_line, city, state, pincode, status)
            VALUES (%s, %s, %s, 'Import Store', '+919876500099', 'MG Road', 'Bengaluru', 'Karnataka', '560001', 'draft');
            """,
            (store_id, tenant_id, f"store-{store_id}"),
        )
        cur.execute(
            "INSERT INTO store_chain_heads (store_id, tenant_id, last_hash) VALUES (%s, %s, %s);",
            (store_id, tenant_id, "0" * 64),
        )

        # Existing master catalog products to test matching
        cur.execute(
            """
            INSERT INTO products (id, ean, name, brand, category_id, unit, pack_size, status, normalized_key)
            VALUES (%s, '8901234567890', 'Aashirvaad Shudh Chakki Atta 5kg', 'Aashirvaad', 'cat_grocery', 'piece', 5000, 'verified', 'aashirvaad|aashirvaad shudh chakki atta 5kg|5000|piece');
            """,
            ("prd_existing_ean",),
        )
        cur.execute(
            """
            INSERT INTO products (id, ean, name, brand, category_id, unit, pack_size, status, normalized_key)
            VALUES (%s, NULL, 'Tata Salt 1kg', 'Tata', 'cat_grocery', 'piece', 1000, 'verified', 'tata|tata salt 1kg|1000|piece');
            """,
            ("prd_existing_key",),
        )

    return tenant_id, store_id


def test_csv_template_generation():
    """
    Test CSV template produces proper header and sample row.
    """
    tmpl = get_csv_template()
    reader = list(csv.reader(io.StringIO(tmpl.strip())))
    assert len(reader) >= 2
    headers = reader[0]
    assert "ean" in headers
    assert "name" in headers
    assert "price_rupees" in headers
    assert "stock" in headers


def test_parse_and_match_csv(test_db_url):
    """
    Test CSV parsing matches products against master catalog via EAN, normalized key, and flags new products.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id = setup_import_store(conn)

    job_id = new_id("imp")

    # Create job entry
    with transaction(tenant_id=tenant_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO import_jobs (id, tenant_id, store_id, filename, file_size_bytes, row_count, status)
                VALUES (%s, %s, %s, 'test.csv', 100, 3, 'pending_review');
                """,
                (job_id, tenant_id, store_id),
            )

    csv_data = """ean,name,brand,category,unit,pack_size,price_rupees,mrp_rupees,cost_rupees,stock,store_sku,tax_rate_percent
8901234567890,Aashirvaad Shudh Chakki Atta 5kg,Aashirvaad,Grocery & Staples,piece,5000,240,260,210,20,SKU-ATT,5
,Tata Salt 1kg,Tata,Grocery & Staples,piece,1000,28,30,22,50,SKU-SALT,0
,Brand New Organic Honey 500g,Dabur,Grocery & Staples,piece,500,199,220,150,15,SKU-HONEY,5
,Invalid Unit Item,,Grocery & Staples,invalid_unit,100,10,12,8,5,,0
"""

    with transaction(tenant_id=tenant_id) as conn:
        summary = parse_and_match_csv(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            job_id=job_id,
            csv_text=csv_data,
        )

    assert summary["total"] == 4
    assert summary["ean"] == 1
    assert summary["exact_key"] == 1
    assert summary["new"] == 1
    assert summary["error"] == 1


def test_commit_first_import_and_reimport_invariants(test_db_url):
    """
    Test first import creates OPENING movement and re-import never directly overwrites stock
    but rather issues ADJUSTMENT_COUNT movements (§6.3, §10.2).
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id = setup_import_store(conn)

    # 1. First Import
    job1_id = new_id("imp")
    with transaction(tenant_id=tenant_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO import_jobs (id, tenant_id, store_id, filename, file_size_bytes, row_count, status)
                VALUES (%s, %s, %s, 'initial_import.csv', 100, 1, 'pending_review');
                """,
                (job1_id, tenant_id, store_id),
            )

    csv_1 = """ean,name,brand,category,unit,pack_size,price_rupees,mrp_rupees,cost_rupees,stock,store_sku,tax_rate_percent
8901234567890,Aashirvaad Shudh Chakki Atta 5kg,Aashirvaad,Grocery & Staples,piece,5000,240,260,210,40,SKU-ATT-1,5
"""

    with transaction(tenant_id=tenant_id) as conn:
        parse_and_match_csv(conn, tenant_id=tenant_id, store_id=store_id, job_id=job1_id, csv_text=csv_1)
        res1 = commit_import_job(conn, tenant_id=tenant_id, store_id=store_id, job_id=job1_id, auto_list=True)

    assert res1["opening_movements"] == 1
    assert res1["count_adjustments"] == 0

    # Verify stock level and movement
    with transaction(tenant_id=tenant_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT on_hand FROM stock_levels WHERE store_id = %s AND product_id = %s;",
                (store_id, "prd_existing_ean"),
            )
            assert cur.fetchone()["on_hand"] == 40

            cur.execute(
                "SELECT type, qty_delta FROM stock_movements WHERE store_id = %s AND product_id = %s;",
                (store_id, "prd_existing_ean"),
            )
            mov = cur.fetchone()
            assert mov["type"] == "OPENING"
            assert mov["qty_delta"] == 40

            # Store owner unlists the item
            cur.execute(
                "UPDATE store_products SET listed = false WHERE store_id = %s AND product_id = %s;",
                (store_id, "prd_existing_ean"),
            )

    # 2. Re-import: Merchant uploads new CSV with stock = 55 (delta +15) and price = 250.00
    job2_id = new_id("imp")
    with transaction(tenant_id=tenant_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO import_jobs (id, tenant_id, store_id, filename, file_size_bytes, row_count, status)
                VALUES (%s, %s, %s, 'reimport.csv', 100, 1, 'pending_review');
                """,
                (job2_id, tenant_id, store_id),
            )

    csv_2 = """ean,name,brand,category,unit,pack_size,price_rupees,mrp_rupees,cost_rupees,stock,store_sku,tax_rate_percent
8901234567890,Aashirvaad Shudh Chakki Atta 5kg,Aashirvaad,Grocery & Staples,piece,5000,250,260,210,55,SKU-ATT-1,5
"""

    with transaction(tenant_id=tenant_id) as conn:
        parse_and_match_csv(conn, tenant_id=tenant_id, store_id=store_id, job_id=job2_id, csv_text=csv_2)
        # Even with auto_list=True, existing product listing should not be modified
        res2 = commit_import_job(conn, tenant_id=tenant_id, store_id=store_id, job_id=job2_id, auto_list=True)

    assert res2["opening_movements"] == 0
    assert res2["count_adjustments"] == 1

    # Verify stock level is updated via ADJUSTMENT_COUNT movement, and listed stays false
    with transaction(tenant_id=tenant_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT on_hand FROM stock_levels WHERE store_id = %s AND product_id = %s;",
                (store_id, "prd_existing_ean"),
            )
            assert cur.fetchone()["on_hand"] == 55

            cur.execute(
                "SELECT type, qty_delta FROM stock_movements WHERE store_id = %s AND product_id = %s ORDER BY created_at DESC LIMIT 1;",
                (store_id, "prd_existing_ean"),
            )
            latest_mov = cur.fetchone()
            assert latest_mov["type"] == "ADJUSTMENT_COUNT"
            assert latest_mov["qty_delta"] == 15

            # Invariant: Re-import never alters merchant's custom unlisted choice
            cur.execute(
                "SELECT listed, price_paise FROM store_products WHERE store_id = %s AND product_id = %s;",
                (store_id, "prd_existing_ean"),
            )
            sp = cur.fetchone()
            assert sp["listed"] is False
            assert sp["price_paise"] == 25000
