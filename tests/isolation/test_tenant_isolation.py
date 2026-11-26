"""
Tenant Isolation Verification Test Suite (Spec 15 §A9).

Validates:
1. Cross-tenant read: Connection with context for Tenant A cannot read Tenant B's rows.
2. Cross-tenant write: Trigger rejects INSERT/UPDATE with mismatched tenant_id.
3. Immutability: UPDATE changing tenant_id or store_id is rejected by sec.enforce_tenant().
4. Unsigned context: Hand-crafted SQL injection attempt to set app.ctx without HMAC fails-closed.
5. Tampered context: Changing tenant_id inside a signed string invalidates signature.
6. Public isolation: cp_public role cannot read physical tables in public schema.
7. Public view redaction: cp_public reading public_api.listings cannot see wholesale cost_paise or internal on_hand.
8. Role isolation: cp_customer can only see their own customer profile, orders, and addresses.
9. Migrator-only keys: Neither cartpilot_app nor cp_customer nor cp_public can read sec.context_keys.
"""

import os
import pytest
import psycopg2
from psycopg2.extras import RealDictCursor
from cartpilot_common.auth import TenantContext
from cartpilot_common.config import get_settings
from cartpilot_common.db import (
    customer_transaction,
    get_pool,
    public_transaction,
    sign_context,
    system_transaction,
    transaction,
)


@pytest.fixture(scope="module")
def setup_test_tenants():
    """Provisions two isolated tenants A and B for testing isolation invariants."""
    tenant_a = "tnt_test_iso_a"
    tenant_b = "tnt_test_iso_b"
    store_a = "str_test_iso_a"
    store_b = "str_test_iso_b"
    cust_a = "cst_test_iso_a"
    cust_b = "cst_test_iso_b"

    with system_transaction() as conn:
        with conn.cursor() as cur:
            # Clean up prior test runs
            cur.execute("DELETE FROM customer_addresses WHERE customer_id IN (%s, %s);", (cust_a, cust_b))
            cur.execute("DELETE FROM customers WHERE id IN (%s, %s);", (cust_a, cust_b))
            cur.execute("DELETE FROM products WHERE tenant_id IN (%s, %s);", (tenant_a, tenant_b))
            cur.execute("DELETE FROM stores WHERE id IN (%s, %s);", (store_a, store_b))
            cur.execute("DELETE FROM tenants WHERE id IN (%s, %s);", (tenant_a, tenant_b))

            # Provision tenants
            cur.execute(
                "INSERT INTO tenants (id, name, legal_name, status) VALUES (%s, 'Tenant A', 'Corp A', 'active'), (%s, 'Tenant B', 'Corp B', 'active');",
                (tenant_a, tenant_b),
            )
            # Provision stores
            cur.execute(
                "INSERT INTO stores (id, tenant_id, name, slug, status) VALUES (%s, %s, 'Store A', 'str-a-test', 'live'), (%s, %s, 'Store B', 'str-b-test', 'live');",
                (store_a, tenant_a, store_b, tenant_b),
            )
            # Provision products
            cur.execute(
                "INSERT INTO products (id, tenant_id, name, brand, mrp_paise) VALUES ('prd_iso_a1', %s, 'Item A1', 'Brand A', 1000), ('prd_iso_b1', %s, 'Item B1', 'Brand B', 2000);",
                (tenant_a, tenant_b),
            )
            # Provision customers & addresses
            cur.execute(
                "INSERT INTO customers (id, phone, name) VALUES (%s, '+919999900001', 'Alice A'), (%s, '+919999900002', 'Bob B');",
                (cust_a, cust_b),
            )
            cur.execute(
                "INSERT INTO customer_addresses (id, customer_id, address_line, city, state, pincode) VALUES ('adr_iso_a', %s, '123 A St', 'Bangalore', 'KA', '560001'), ('adr_iso_b', %s, '456 B Rd', 'Bangalore', 'KA', '560002');",
                (cust_a, cust_b),
            )

    yield {
        "tenant_a": tenant_a,
        "tenant_b": tenant_b,
        "store_a": store_a,
        "store_b": store_b,
        "cust_a": cust_a,
        "cust_b": cust_b,
    }

    # Teardown
    with system_transaction() as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM customer_addresses WHERE customer_id IN (%s, %s);", (cust_a, cust_b))
            cur.execute("DELETE FROM customers WHERE id IN (%s, %s);", (cust_a, cust_b))
            cur.execute("DELETE FROM products WHERE tenant_id IN (%s, %s);", (tenant_a, tenant_b))
            cur.execute("DELETE FROM stores WHERE id IN (%s, %s);", (store_a, store_b))
            cur.execute("DELETE FROM tenants WHERE id IN (%s, %s);", (tenant_a, tenant_b))


def test_cross_tenant_read(setup_test_tenants):
    """1. Cross-tenant read: Connection with context for Tenant A cannot read Tenant B's rows."""
    t = setup_test_tenants
    ctx_a = TenantContext(tenant_id=t["tenant_a"], store_id=t["store_a"], user_id="usr_test_a", role="owner")

    with transaction(tenant_ctx=ctx_a) as conn:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT id FROM products;")
            rows = cur.fetchall()
            ids = [r["id"] for r in rows]
            assert "prd_iso_a1" in ids
            assert "prd_iso_b1" not in ids


def test_cross_tenant_write_rejected(setup_test_tenants):
    """2. Cross-tenant write: Trigger rejects INSERT/UPDATE with mismatched tenant_id."""
    t = setup_test_tenants
    ctx_a = TenantContext(tenant_id=t["tenant_a"], store_id=t["store_a"], user_id="usr_test_a", role="owner")

    with transaction(tenant_ctx=ctx_a) as conn:
        with conn.cursor() as cur:
            with pytest.raises(Exception) as exc_info:
                cur.execute(
                    "INSERT INTO products (id, tenant_id, name, brand, mrp_paise) VALUES ('prd_bad', %s, 'Hacked', 'Hacked', 500);",
                    (t["tenant_b"],),
                )
            assert "Cross-tenant write rejected" in str(exc_info.value) or "permission denied" in str(exc_info.value).lower()


def test_tenant_id_immutability(setup_test_tenants):
    """3. Immutability: UPDATE changing tenant_id or store_id is rejected by sec.enforce_tenant()."""
    t = setup_test_tenants
    ctx_a = TenantContext(tenant_id=t["tenant_a"], store_id=t["store_a"], user_id="usr_test_a", role="owner")

    with transaction(tenant_ctx=ctx_a) as conn:
        with conn.cursor() as cur:
            with pytest.raises(Exception) as exc_info:
                cur.execute(
                    "UPDATE products SET tenant_id = %s WHERE id = 'prd_iso_a1';",
                    (t["tenant_b"],),
                )
            assert "tenant_id is immutable" in str(exc_info.value) or "rejected" in str(exc_info.value).lower()


def test_unsigned_context_fails_closed(setup_test_tenants):
    """4. Unsigned context: Hand-crafted SQL injection attempt to set app.ctx without HMAC fails-closed."""
    pool = get_pool("default")
    conn = pool.getconn()
    try:
        with conn.cursor() as cur:
            # Malicious attempt to forge context without valid HMAC signature
            cur.execute("SET LOCAL app.ctx = 'v1|tenant=tnt_test_iso_a|sig=badbeef123';")
            cur.execute("SELECT id FROM products;")
            rows = cur.fetchall()
            # Must return 0 rows (fail-closed)
            assert len(rows) == 0
    finally:
        pool.putconn(conn)


def test_tampered_context_invalidates_signature(setup_test_tenants):
    """5. Tampered context: Changing tenant_id inside a signed string invalidates signature."""
    t = setup_test_tenants
    ctx_a = TenantContext(tenant_id=t["tenant_a"], store_id=t["store_a"], user_id="usr_test_a", role="owner")
    valid_signed_str = sign_context(ctx_a)

    # Tamper with the tenant_id in the string
    tampered_str = valid_signed_str.replace(t["tenant_a"], t["tenant_b"])

    pool = get_pool("default")
    conn = pool.getconn()
    try:
        with conn.cursor() as cur:
            cur.execute("SET LOCAL app.ctx = %s;", (tampered_str,))
            cur.execute("SELECT id FROM products;")
            rows = cur.fetchall()
            assert len(rows) == 0
    finally:
        pool.putconn(conn)


def test_public_role_cannot_read_physical_tables():
    """6. Public isolation: cp_public role cannot read physical tables in public schema."""
    with public_transaction() as conn:
        with conn.cursor() as cur:
            # Querying public.products directly must raise permission denied
            with pytest.raises(Exception) as exc_info:
                cur.execute("SELECT * FROM public.products LIMIT 1;")
            assert "permission denied" in str(exc_info.value).lower()


def test_public_view_redaction():
    """7. Public view redaction: cp_public reading public_api.listings cannot see wholesale cost_paise or internal on_hand."""
    with public_transaction() as conn:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            # Reading from public_api.listings or listings
            cur.execute("SELECT * FROM listings LIMIT 1;")
            row = cur.fetchone()
            if row:
                cols = row.keys()
                assert "cost_paise" not in cols
                assert "on_hand" not in cols
                assert "tenant_id" not in cols


def test_customer_role_isolation(setup_test_tenants):
    """8. Role isolation: cp_customer can only see their own customer profile, orders, and addresses."""
    t = setup_test_tenants
    with customer_transaction(customer_id=t["cust_a"]) as conn:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT id FROM customer_addresses;")
            rows = cur.fetchall()
            ids = [r["id"] for r in rows]
            assert "adr_iso_a" in ids
            assert "adr_iso_b" not in ids


def test_migrator_only_keys():
    """9. Migrator-only keys: Neither cartpilot_app nor cp_customer nor cp_public can read sec.context_keys."""
    ctx = TenantContext(tenant_id="tnt_test", store_id="str_test", user_id="usr_test", role="owner")

    # App role
    with transaction(tenant_ctx=ctx) as conn:
        with conn.cursor() as cur:
            with pytest.raises(Exception) as exc_info:
                cur.execute("SELECT * FROM sec.context_keys;")
            assert "permission denied" in str(exc_info.value).lower()

    # Public role
    with public_transaction() as conn:
        with conn.cursor() as cur:
            with pytest.raises(Exception) as exc_info:
                cur.execute("SELECT * FROM sec.context_keys;")
            assert "permission denied" in str(exc_info.value).lower()

    # Customer role
    with customer_transaction(customer_id="cst_test") as conn:
        with conn.cursor() as cur:
            with pytest.raises(Exception) as exc_info:
                cur.execute("SELECT * FROM sec.context_keys;")
            assert "permission denied" in str(exc_info.value).lower()
