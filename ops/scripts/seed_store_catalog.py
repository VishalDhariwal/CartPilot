#!/usr/bin/env python3
"""
Seed Store Catalog & Inventory for a Store.

Ensures the store has full product catalog entries, stock levels,
batches, and canonical SKUs.
"""

import sys
import random
from datetime import datetime, date, timedelta, timezone
import psycopg2
from psycopg2.extras import RealDictCursor

from cartpilot_common.config import get_settings
from cartpilot_common.ids import new_id
from services.inventory.app.service import record_movement
from ops.scripts.backfill_skus import backfill_tenant_skus


def seed_store_catalog(store_id: str = "sto_f9f2936c12f9469dbb99c9ceef708808"):
    settings = get_settings()
    admin_url = settings.database_admin_url or settings.database_system_url
    conn = psycopg2.connect(admin_url, cursor_factory=RealDictCursor)
    conn.autocommit = False

    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            # 1. Fetch store and tenant
            cur.execute("SELECT id, name, tenant_id FROM stores WHERE id = %s;", (store_id,))
            store = cur.fetchone()
            if not store:
                print(f"Store {store_id} not found!")
                return
            tenant_id = store["tenant_id"]
            print(f"🏢 Seeding catalog for Store: {store['name']} ({store_id}) | Tenant: {tenant_id}")

            # 2. Fetch all products from products table
            cur.execute("""
                SELECT p.id, p.name, p.brand, p.category_id, p.unit, p.pack_size
                FROM products p
                ORDER BY p.id;
            """)
            all_products = cur.fetchall()
            print(f"📦 Total platform products: {len(all_products)}")

            # 3. Fetch reference prices from sto_indiranagar or sto_demo_store
            cur.execute("""
                SELECT product_id, price_paise, mrp_paise, cost_paise,
                       price_unit_qty, cost_unit_qty, pack_options, quick_weights
                FROM store_products
                WHERE store_id IN ('sto_indiranagar', 'sto_demo_store');
            """)
            ref_prices = {}
            for row in cur.fetchall():
                pid = row["product_id"]
                if pid not in ref_prices:
                    ref_prices[pid] = row

            # 4. Insert store_products for any missing products
            cur.execute("SELECT product_id FROM store_products WHERE store_id = %s;", (store_id,))
            existing_pids = {r["product_id"] for r in cur.fetchall()}
            print(f"🏪 Existing items in store: {len(existing_pids)}")

            inserted_count = 0
            random.seed(42)  # Deterministic seed for reproducible testing

            for idx, prod in enumerate(all_products):
                pid = prod["id"]
                ref = ref_prices.get(pid, {})
                price = ref.get("price_paise") or random.randint(2500, 25000)
                mrp = ref.get("mrp_paise") or int(price * 1.15)
                cost = ref.get("cost_paise") or int(price * 0.75)
                p_unit_qty = ref.get("price_unit_qty") or 1
                c_unit_qty = ref.get("cost_unit_qty") or 1
                pack_opts = ref.get("pack_options")
                quick_w = ref.get("quick_weights")

                # Make ~8% unlisted (Online off) and ~3% archived
                is_archived = (idx % 33 == 0) and not pid.startswith("prd_loose_")
                is_listed = False if ((idx % 12 == 0) or is_archived) else True

                if pid not in existing_pids:
                    cur.execute(
                        """
                        INSERT INTO store_products (
                            tenant_id, store_id, product_id, price_paise,
                            online_price_paise, mrp_paise, cost_paise,
                            price_unit_qty, cost_unit_qty, listed, active,
                            online_buffer, max_online_qty, reorder_point, reorder_qty,
                            pack_options, quick_weights
                        )
                        VALUES (
                            %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 1, 50, 10, 50, %s, %s
                        )
                        ON CONFLICT (tenant_id, store_id, product_id) DO UPDATE SET
                            active = EXCLUDED.active, listed = EXCLUDED.listed;
                        """,
                        (
                            tenant_id,
                            store_id,
                            pid,
                            price,
                            price if idx % 5 != 0 else int(price * 0.95),  # small discount online for some
                            mrp,
                            cost,
                            p_unit_qty,
                            c_unit_qty,
                            is_listed,
                            not is_archived,
                            pack_opts,
                            quick_w,
                        ),
                    )
                    inserted_count += 1
                else:
                    # Update listed/active if needed
                    cur.execute(
                        """
                        UPDATE store_products
                        SET active = %s, listed = %s
                        WHERE store_id = %s AND product_id = %s;
                        """,
                        (not is_archived, is_listed, store_id, pid),
                    )

            conn.commit()
            print(f"✅ Added {inserted_count} new products to store_products for {store_id}.")

            # 5. Seed stock levels via record_movement
            cur.execute("""
                SELECT sl.product_id, sl.on_hand
                FROM stock_levels sl
                WHERE sl.store_id = %s;
            """, (store_id,))
            existing_stocks = {r["product_id"]: r["on_hand"] for r in cur.fetchall()}

            stock_added = 0
            for idx, prod in enumerate(all_products):
                pid = prod["id"]
                if pid in existing_stocks:
                    continue  # Keep existing stock (e.g. loose items)

                is_loose = prod["unit"] in ("g", "ml")
                # Realistic stock distribution:
                # 10% out of stock (0)
                # 15% running low (2 - 8)
                # 75% in stock (20 - 80)
                tier = idx % 20
                if tier in (0, 1):
                    # Out of stock
                    qty = 0
                elif tier in (2, 3, 4):
                    # Running low
                    qty = random.randint(2, 8) if not is_loose else random.randint(1500, 4000)
                else:
                    # Healthy supply
                    qty = random.randint(25, 90) if not is_loose else random.randint(25000, 80000)

                if qty > 0:
                    record_movement(
                        conn,
                        tenant_id=tenant_id,
                        store_id=store_id,
                        product_id=pid,
                        qty_delta=qty,
                        type="OPENING",
                        idempotency_key=f"opening_stock_{store_id}_{pid}",
                        actor_type="system",
                        reason="Opening Inventory Setup",
                    )
                    stock_added += 1
                else:
                    # Ensure stock_levels row exists with 0
                    cur.execute("""
                        INSERT INTO stock_levels (tenant_id, store_id, product_id, on_hand, reserved, version, updated_at)
                        VALUES (%s, %s, %s, 0, 0, 0, now())
                        ON CONFLICT (store_id, product_id) DO NOTHING;
                    """, (tenant_id, store_id, pid))

            conn.commit()
            print(f"✅ Recorded opening stock for {stock_added} products.")

            # 6. Seed near-expiry batches for ~8 products so 'Expiring soon' filter works
            today = date.today()
            cur.execute("DELETE FROM batches WHERE store_id = %s AND batch_number LIKE 'EXP-%%';", (store_id,))
            conn.commit()

            expiring_prods = [p["id"] for p in all_products if p["category_id"] == "cat_dairy"][:6]
            if len(expiring_prods) < 6:
                expiring_prods += [all_products[i]["id"] for i in range(10, 15)]

            for i, pid in enumerate(expiring_prods):
                exp_date = today + timedelta(days=random.randint(1, 6))
                b_id = new_id("bat")
                cur.execute("""
                    INSERT INTO batches (
                        id, tenant_id, store_id, product_id, batch_number,
                        expiry_date, initial_qty, current_qty, cost_paise,
                        created_at, updated_at, cost_unit_qty
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, 20, 15, 5000, now(), now(), 1)
                    ON CONFLICT (id) DO NOTHING;
                """, (b_id, tenant_id, store_id, pid, f"EXP-2026-{i+1:03d}", exp_date))
            conn.commit()
            print(f"✅ Created near-expiry batches for {len(expiring_prods)} products.")

        # 7. Run canonical SKU assignment for the tenant
        print("\n🏷️ Running SKU backfill for tenant...")
        backfill_tenant_skus(conn, tenant_id, dry_run=False)

        print("\n🎉 Store catalog and stock seeding completed successfully!")

    except Exception as e:
        conn.rollback()
        print(f"❌ Error seeding store: {e}")
        raise
    finally:
        conn.close()


if __name__ == "__main__":
    store_id = sys.argv[1] if len(sys.argv) > 1 else "sto_f9f2936c12f9469dbb99c9ceef708808"
    seed_store_catalog(store_id)
