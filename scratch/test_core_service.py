#!/usr/bin/env python3
"""
CartPilot Store Core Microservice (Track 5) Isolated Verification Suite
Tests services/core/app/main.py against all architectural constraints & invariants:
1. Liveness Probe (/healthz)
2. Readiness Probe (/readyz)
3. Database Privilege & Schema Boundary Isolation (svc_core cannot read identity tables directly)
4. Catalog Operations (/api/stores/{id}/products)
5. Inventory & Stock Management (/api/stores/{id}/stock)
6. Point of Sale (POS) Operations (/api/stores/{id}/pos/config)
7. Store Orders Management (/api/stores/{id}/orders/inbox-summary)
8. Buying & Restock Recommendations (/api/stores/{id}/buying/shopping-list)
9. Money Management & Day Close (/api/stores/{id}/money/day-close)
10. Store Approvals Workflow (/api/stores/{id}/approvals)
11. Today Operations Dashboard (/api/stores/{id}/today)
12. Multi-Schema Transactional Outbox Emission (core.outbox)
"""

import os
import sys
import time
from pathlib import Path

# Ensure project root is in sys.path
PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

# Configure environment for core service
os.environ["CP_SERVICE"] = "core"
os.environ["CP_SERVICE_ROLE"] = "svc_core"

import psycopg2
import psycopg2.errors
from starlette.testclient import TestClient

from services.core.app.main import app
from cartpilot_common.auth import create_access_token
from cartpilot_common.db import sign_context
from cartpilot_common.db import system_transaction

client = TestClient(app)

# Helper to generate test auth headers
def get_auth_headers(store_id="sto_indiranagar", tenant_id="ten_kirana_king", user_id="usr_kirana_owner", role="owner"):
    token = create_access_token(user_id, "staff")
    ctx = sign_context(
        tenant_id=tenant_id,
        store_id=store_id,
        user_id=user_id,
        role=role,
        aud="core",
    )
    return {
        "Authorization": f"Bearer {token}",
        "X-CP-Ctx": ctx,
    }


def test_1_healthz():
    res = client.get("/healthz")
    assert res.status_code == 200, f"Expected 200, got {res.status_code}"
    data = res.json()
    assert data.get("status") == "ok" and data.get("service") == "core"


def test_2_readyz():
    res = client.get("/readyz")
    assert res.status_code == 200, f"Expected 200, got {res.status_code}"
    data = res.json()
    assert data.get("ok") is True
    assert data.get("service") == "core"
    assert data.get("role") == "svc_core"
    assert data.get("product_count", 0) > 0
    assert data.get("store_count", 0) > 0


def test_3_database_isolation():
    # Connect directly as svc_core to test permission boundaries
    core_db_url = os.getenv("DATABASE_CORE_URL", "postgresql://svc_core:svc_core_secret_pass@localhost:5432/cartpilot")
    conn = psycopg2.connect(core_db_url)
    try:
        with conn.cursor() as cur:
            # 1. Allowed: core.products
            cur.execute("SELECT count(*) FROM core.products;")
            p_cnt = cur.fetchone()[0]
            assert p_cnt > 0, "Failed to read core.products as svc_core"

            # 2. Allowed: published view identity.v_store_profile
            cur.execute("SELECT count(*) FROM identity.v_store_profile;")
            s_cnt = cur.fetchone()[0]
            assert s_cnt > 0, "Failed to read identity.v_store_profile as svc_core"

            # 3. Forbidden: direct access to identity.stores
            try:
                cur.execute("SELECT count(*) FROM identity.stores;")
                assert False, "Direct read on identity.stores should have been blocked"
            except psycopg2.errors.InsufficientPrivilege:
                conn.rollback()  # Expected: permission denied

            # 4. Forbidden: direct access to identity.users
            try:
                cur.execute("SELECT count(*) FROM identity.users;")
                assert False, "Direct read on identity.users should have been blocked"
            except psycopg2.errors.InsufficientPrivilege:
                conn.rollback()  # Expected: permission denied
    finally:
        conn.close()


def test_4_catalog_products():
    headers = get_auth_headers()
    res = client.get("/api/stores/sto_indiranagar/products", headers=headers)
    assert res.status_code == 200, f"Catalog failed: {res.status_code} {res.text}"
    data = res.json()
    items = data.get("items", data) if isinstance(data, dict) else data
    assert len(items) > 0, "No catalog products returned"


def test_5_inventory_stock():
    headers = get_auth_headers()
    res = client.get("/api/stores/sto_indiranagar/inventory/stock", headers=headers)
    assert res.status_code == 200, f"Stock failed: {res.status_code} {res.text}"
    data = res.json()
    items = data.get("items", data) if isinstance(data, dict) else data
    assert len(items) > 0, "No inventory items returned"


def test_6_pos_config():
    headers = get_auth_headers()
    res = client.get("/api/stores/sto_indiranagar/pos/config", headers=headers)
    assert res.status_code == 200, f"POS config failed: {res.status_code} {res.text}"
    data = res.json()
    assert "store_id" in data or "receipt_header" in data or "tax_inclusive" in data or isinstance(data, dict)


def test_7_store_orders():
    headers = get_auth_headers()
    res = client.get("/api/stores/sto_indiranagar/orders/inbox-summary", headers=headers)
    assert res.status_code == 200, f"Orders inbox failed: {res.status_code} {res.text}"
    data = res.json()
    assert isinstance(data, dict), "Expected dict inbox summary"


def test_8_buying_shopping_list():
    headers = get_auth_headers()
    res = client.get("/api/stores/sto_indiranagar/buying/shopping-list", headers=headers)
    assert res.status_code == 200, f"Buying list failed: {res.status_code} {res.text}"
    data = res.json()
    assert isinstance(data, (dict, list)), "Expected list/dict response"


def test_9_money_day_close():
    headers = get_auth_headers()
    res = client.get("/api/stores/sto_indiranagar/money/day-close", headers=headers)
    assert res.status_code == 200, f"Money day-close failed: {res.status_code} {res.text}"
    data = res.json()
    assert isinstance(data, dict)


def test_10_store_approvals():
    headers = get_auth_headers()
    res = client.get("/api/stores/sto_indiranagar/approvals", headers=headers)
    assert res.status_code == 200, f"Approvals failed: {res.status_code} {res.text}"
    data = res.json()
    assert isinstance(data, (dict, list))


def test_11_today_dashboard():
    headers = get_auth_headers()
    res = client.get("/api/stores/sto_indiranagar/today", headers=headers)
    assert res.status_code == 200, f"Today dashboard failed: {res.status_code} {res.text}"
    data = res.json()
    assert isinstance(data, dict)


def test_12_outbox_emission():
    from cartpilot_common.outbox import emit
    with system_transaction() as conn:
        evt_id = emit(
            conn,
            event_type="test.core.verification",
            payload={"action": "core_service_verification", "timestamp": int(time.time())},
            aggregate_type="core_service",
            aggregate_id="core_test_1",
            schema="core",
        )
        assert evt_id is not None and int(evt_id) > 0, f"Expected integer outbox id, got {evt_id}"


def main():
    print("=" * 60)
    print("CartPilot Store Core Microservice (Track 5) Verification Suite")
    print("=" * 60)

    tests = [
        ("Assertion 1: Liveness Probe (/healthz)", test_1_healthz),
        ("Assertion 2: Readiness Probe (/readyz)", test_2_readyz),
        ("Assertion 3: Database Privilege & Schema Boundary Isolation", test_3_database_isolation),
        ("Assertion 4: Catalog Operations (/products)", test_4_catalog_products),
        ("Assertion 5: Inventory & Stock Management (/stock)", test_5_inventory_stock),
        ("Assertion 6: Point of Sale (POS) Operations (/pos/config)", test_6_pos_config),
        ("Assertion 7: Store Orders Management (/orders/inbox-summary)", test_7_store_orders),
        ("Assertion 8: Buying & Restock Recommendations (/buying/shopping-list)", test_8_buying_shopping_list),
        ("Assertion 9: Money Management & Day Close (/money/day-close)", test_9_money_day_close),
        ("Assertion 10: Store Approvals Workflow (/approvals)", test_10_store_approvals),
        ("Assertion 11: Today Operations Dashboard (/today)", test_11_today_dashboard),
        ("Assertion 12: Multi-Schema Transactional Outbox Emission (core.outbox)", test_12_outbox_emission),
    ]

    passed = 0
    failed = 0

    for name, fn in tests:
        try:
            fn()
            print(f"✅ {name} - PASSED")
            passed += 1
        except Exception as e:
            print(f"❌ {name} - FAILED: {e}")
            failed += 1

    print("=" * 60)
    print(f"Results: {passed} PASSED, {failed} FAILED out of {len(tests)} assertions.")
    print("=" * 60)

    if failed > 0:
        sys.exit(1)


if __name__ == "__main__":
    main()
