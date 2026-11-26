import pytest
from datetime import date, timedelta

from cartpilot_common.db import transaction
from cartpilot_common.ids import new_id
from services.procurement.app.service import (
    create_supplier,
    map_supplier_product,
    create_purchase_order,
    issue_purchase_order,
    receive_goods_receipt,
)


def setup_procurement_store(conn):
    tenant_id = new_id("ten")
    store_id = new_id("sto")
    product_id = new_id("prd")

    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO tenants (id, name, legal_name, status) VALUES (%s, 'Kirana Corp', 'Kirana Corp Ltd', 'active');",
            (tenant_id,),
        )
        cur.execute(
            """
            INSERT INTO stores (id, tenant_id, slug, name, phone, address_line, city, state, pincode, status)
            VALUES (%s, %s, %s, 'Koramangala Hub', '+919876540010', '80ft Road', 'Bengaluru', 'Karnataka', '560034', 'live');
            """,
            (store_id, tenant_id, f"store-{store_id}"),
        )
        cur.execute(
            "INSERT INTO store_chain_heads (store_id, tenant_id, last_hash) VALUES (%s, %s, %s);",
            (store_id, tenant_id, "0" * 64),
        )
        cur.execute(
            """
            INSERT INTO products (id, name, brand, category_id, unit, pack_size, status, normalized_key)
            VALUES (%s, 'Sona Masoori Rice 25kg', 'India Gate', 'cat_grocery', 'piece', 25000, 'verified', 'india gate|rice 25kg');
            """,
            (product_id,),
        )
        cur.execute(
            """
            INSERT INTO store_products (tenant_id, store_id, product_id, price_paise, cost_paise, listed, active)
            VALUES (%s, %s, %s, 165000, 135000, true, true);
            """,
            (tenant_id, store_id, product_id),
        )

    return tenant_id, store_id, product_id


def test_procurement_lifecycle_and_grn_receipt_movement(test_db_url):
    """
    Test procurement lifecycle:
    1. Supplier creation and product mapping.
    2. Draft PO creation and issuance.
    3. Goods receipt via GRN generates authoritative RECEIPT movement and batch record.
    4. Invariant I1 is preserved.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id, product_id = setup_procurement_store(conn)

        # 1. Create Supplier
        supplier = create_supplier(
            conn,
            tenant_id=tenant_id,
            name="Metro Cash & Carry",
            phone="+918022223333",
            contact_person="Ramesh Kumar",
        )
        sup_id = supplier["id"]

        # Map supplier product with lead time and cost
        map_supplier_product(
            conn,
            tenant_id=tenant_id,
            supplier_id=sup_id,
            product_id=product_id,
            cost_paise=130000,
            lead_time_days=2,
            moq=5,
            pack_qty=5,
            is_preferred=True,
        )

        # 2. Create and Issue Purchase Order for 10 units
        po = create_purchase_order(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            supplier_id=sup_id,
            items=[{"product_id": product_id, "order_qty": 10, "unit_cost_paise": 130000}],
            expected_delivery_date=date.today() + timedelta(days=2),
        )
        po_id = po["id"]
        assert po["status"] == "draft"
        assert po["total_cost_paise"] == 130000 * 10

        issued_po = issue_purchase_order(conn, po_id=po_id, store_id=store_id)
        assert issued_po["status"] == "issued"
        assert issued_po["issued_at"] is not None

        # 3. Goods Receipt Note (GRN) - Receive 10 units with batch & expiry
        expiry = date.today() + timedelta(days=180)
        grn = receive_goods_receipt(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            po_id=po_id,
            supplier_invoice_no="INV-METRO-9871",
            received_items=[{
                "product_id": product_id,
                "received_qty": 10,
                "unit_cost_paise": 130000,
                "batch_number": "BAT-RICE-2026A",
                "expiry_date": expiry,
            }],
        )

        assert grn["id"] is not None

        # 4. Verify Ledger Movement and Batch Record
        with conn.cursor() as cur:
            # Check inventory movement was created through single writer
            cur.execute(
                "SELECT type, qty_delta, unit_cost_paise FROM stock_movements WHERE store_id = %s AND ref_id = %s;",
                (store_id, grn["id"]),
            )
            mov = cur.fetchone()
            assert mov is not None
            assert mov["type"] == "RECEIPT"
            assert mov["qty_delta"] == 10
            assert mov["unit_cost_paise"] == 130000

            # Invariant I1 check: on_hand == 10
            cur.execute(
                "SELECT on_hand FROM stock_levels WHERE store_id = %s AND product_id = %s;",
                (store_id, product_id),
            )
            sl = cur.fetchone()
            assert sl["on_hand"] == 10

            # Check batch created
            cur.execute(
                "SELECT current_qty, expiry_date FROM batches WHERE store_id = %s AND product_id = %s AND batch_number = %s;",
                (store_id, product_id, "BAT-RICE-2026A"),
            )
            batch = cur.fetchone()
            assert batch is not None
            assert batch["current_qty"] == 10
            assert batch["expiry_date"] == expiry

            # Check PO status is 'received'
            cur.execute("SELECT status FROM purchase_orders WHERE id = %s;", (po_id,))
            assert cur.fetchone()["status"] == "received"
