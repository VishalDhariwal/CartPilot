import pytest

from cartpilot_common.db import transaction
from cartpilot_common.ids import new_id
from services.inventory.app.service import record_movement


def test_tenant_isolation_rls(test_db_url):
    """
    Test 9: Tenant Isolation (Invariant I6) - Inventory Half
    Creates inventory for Tenant A and Tenant B.
    When querying inside a transaction scoped to Tenant A:
    `SET LOCAL app.tenant_id = 'tenant_a'`
    A raw `SELECT * FROM stock_levels` returns strictly Tenant A's rows and zero rows of Tenant B.
    """
    ten_a = new_id("ten")
    ten_b = new_id("ten")
    sto_a = new_id("sto")
    sto_b = new_id("sto")
    prd_a = new_id("prd")
    prd_b = new_id("prd")

    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            # Seed Tenant A
            cur.execute("INSERT INTO tenants (id, name, legal_name, status) VALUES (%s, 'Tenant A', 'Tenant A Ltd', 'active');", (ten_a,))
            cur.execute("INSERT INTO stores (id, tenant_id, slug, name, phone, address_line, city, state, pincode, status) VALUES (%s, %s, %s, 'Store A', '+919999911111', 'Road', 'City', 'State', '100001', 'live');", (sto_a, ten_a, f"sto-{sto_a}"))
            cur.execute("INSERT INTO store_chain_heads (store_id, tenant_id, last_hash) VALUES (%s, %s, %s);", (sto_a, ten_a, "0" * 64))
            cur.execute("INSERT INTO products (id, name, category_id, unit, status, normalized_key) VALUES (%s, 'Product A', 'cat_grocery', 'piece', 'verified', 'prd-a');", (prd_a,))
            cur.execute("INSERT INTO store_products (tenant_id, store_id, product_id, price_paise, listed, active) VALUES (%s, %s, %s, 1000, true, true);", (ten_a, sto_a, prd_a))

            # Seed Tenant B
            cur.execute("INSERT INTO tenants (id, name, legal_name, status) VALUES (%s, 'Tenant B', 'Tenant B Ltd', 'active');", (ten_b,))
            cur.execute("INSERT INTO stores (id, tenant_id, slug, name, phone, address_line, city, state, pincode, status) VALUES (%s, %s, %s, 'Store B', '+919999922222', 'Road', 'City', 'State', '100001', 'live');", (sto_b, ten_b, f"sto-{sto_b}"))
            cur.execute("INSERT INTO store_chain_heads (store_id, tenant_id, last_hash) VALUES (%s, %s, %s);", (sto_b, ten_b, "0" * 64))
            cur.execute("INSERT INTO products (id, name, category_id, unit, status, normalized_key) VALUES (%s, 'Product B', 'cat_grocery', 'piece', 'verified', 'prd-b');", (prd_b,))
            cur.execute("INSERT INTO store_products (tenant_id, store_id, product_id, price_paise, listed, active) VALUES (%s, %s, %s, 2000, true, true);", (ten_b, sto_b, prd_b))

        record_movement(conn, tenant_id=ten_a, store_id=sto_a, product_id=prd_a, qty_delta=10, type="OPENING", idempotency_key=f"op:{prd_a}", actor_type="system")
        record_movement(conn, tenant_id=ten_b, store_id=sto_b, product_id=prd_b, qty_delta=20, type="OPENING", idempotency_key=f"op:{prd_b}", actor_type="system")

    # Now open a transaction bound strictly to Tenant A (bypass_rls=False)
    with transaction(tenant_id=ten_a, bypass_rls=False) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT tenant_id, store_id, product_id, on_hand FROM stock_levels;")
            rows = cur.fetchall()

            tenant_ids = {r["tenant_id"] for r in rows}
            store_ids = {r["store_id"] for r in rows}

            # Tenant B must NOT be visible
            assert ten_b not in tenant_ids
            assert sto_b not in store_ids
            # Tenant A must be present
            assert ten_a in tenant_ids
