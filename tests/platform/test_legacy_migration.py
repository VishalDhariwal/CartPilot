"""
tests/platform/test_legacy_migration.py
Tests the migration of legacy demo catalog into the Demo Store tenant (Phase 5).
Verifies:
- Creation of demo tenant, demo store, products, and store_products.
- Invariant I1: on_hand == SUM(stock_movements.qty_delta).
- Read model indexing: all migrated items are indexed and searchable in listing_search.
"""

from cartpilot_common.db import transaction
from ops.migrate_legacy_catalog import migrate_legacy_catalog


def test_legacy_catalog_migration():
    # Run migration for 20 items
    result = migrate_legacy_catalog(limit=20)
    assert result["status"] == "success"
    assert result["store_id"] == "sto_demo_store"
    assert result["migrated_products"] >= 20

    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            # 1. Verify tenant & store exist
            cur.execute("SELECT id, name, status FROM tenants WHERE id = 'ten_demo_store';")
            tenant = cur.fetchone()
            assert tenant is not None
            assert tenant["status"] == "active"

            cur.execute("SELECT id, name, status, lat, lng FROM stores WHERE id = 'sto_demo_store';")
            store = cur.fetchone()
            assert store is not None
            assert store["status"] == "live"
            assert store["lat"] is not None

            # 2. Verify products & store_products exist
            cur.execute(
                """
                SELECT count(*) as count
                FROM store_products
                WHERE store_id = 'sto_demo_store';
                """
            )
            sp_count = cur.fetchone()["count"]
            assert sp_count >= 20

            # 3. Verify Invariant I1: on_hand == SUM(qty_delta)
            cur.execute(
                """
                SELECT 
                    sl.product_id,
                    sl.on_hand,
                    COALESCE(SUM(sm.qty_delta), 0) AS movement_sum
                FROM stock_levels sl
                LEFT JOIN stock_movements sm 
                    ON sl.store_id = sm.store_id AND sl.product_id = sm.product_id
                WHERE sl.store_id = 'sto_demo_store'
                GROUP BY sl.product_id, sl.on_hand;
                """
            )
            rows = cur.fetchall()
            assert len(rows) > 0
            for r in rows:
                assert r["on_hand"] == r["movement_sum"], (
                    f"Invariant I1 violated for product {r['product_id']}: "
                    f"on_hand={r['on_hand']} != sum={r['movement_sum']}"
                )

            # 4. Verify listing_search read model has entries
            cur.execute(
                """
                SELECT count(*) as count
                FROM listing_search
                WHERE store_id = 'sto_demo_store';
                """
            )
            ls_count = cur.fetchone()["count"]
            assert ls_count >= 20
