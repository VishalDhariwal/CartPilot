from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import random
from typing import Dict, List

from dotenv import load_dotenv

import sys
_PROJECT_ROOT = str(Path(__file__).resolve().parent.parent)
if _PROJECT_ROOT not in sys.path:
    sys.path.insert(0, _PROJECT_ROOT)

# Ensure environment loaded
load_dotenv()

from cartpilot_common.auth import hash_password
from cartpilot_common.db import transaction
from cartpilot_common.ids import new_id
from services.inventory.app.reconcile import run_store_reconciliation
from services.inventory.app.service import record_movement
from cartpilot_common.marketplace.listing_index import rebuild_index

CATALOG_PATH = Path(__file__).resolve().parent.parent / "seed_catalog.json"


def map_category(name: str, legacy_cat: str) -> str:
    n = name.lower()
    if any(k in n for k in ["milk", "butter", "cheese", "paneer", "curd", "yogurt", "ghee"]):
        return "cat_dairy"
    if any(k in n for k in ["juice", "tea", "coffee", "drink", "cola", "water", "soda", "syrup"]):
        return "cat_beverages"
    if any(k in n for k in ["chip", "biscuit", "cookie", "namkeen", "snack", "chocolate", "wafer"]):
        return "cat_snacks"
    if any(k in n for k in ["soap", "shampoo", "cream", "lotion", "brush", "paste", "perfume"]):
        return "cat_personal_care"
    if any(k in n for k in ["cleaner", "detergent", "wash", "foil", "tissue", "spray"]):
        return "cat_household"
    if legacy_cat == "electronics" or any(k in n for k in ["cable", "charger", "battery", "headphone"]):
        return "cat_electronics"
    return "cat_grocery"


def seed_demo_data():
    print("🌱 [SEED] Starting CartPilot Platform Demo Seed...")
    random.seed(42)  # Deterministic seed

    if not CATALOG_PATH.exists():
        raise FileNotFoundError(f"seed_catalog.json not found at {CATALOG_PATH}")

    with open(CATALOG_PATH, "r", encoding="utf-8") as f:
        legacy_items = json.load(f)

    # Select ~300 items
    catalog_subset = legacy_items[:300]
    print(f"📦 Loaded {len(catalog_subset)} sample products from {CATALOG_PATH.name}")

    tenant_id = "ten_kirana_king"
    owner_user_id = "usr_kirana_owner"

    stores_data = [
        {
            "id": "sto_indiranagar",
            "name": "Kirana King Indiranagar",
            "slug": "kirana-king-indiranagar",
            "phone": "+919888811111",
            "address_line": "100 Feet Road, HAL 2nd Stage, Indiranagar",
            "city": "Bengaluru",
            "state": "Karnataka",
            "pincode": "560038",
            "lat": 12.9784,
            "lng": 77.6408,
        },
        {
            "id": "sto_koramangala",
            "name": "Kirana King Koramangala",
            "slug": "kirana-king-koramangala",
            "phone": "+919888822222",
            "address_line": "80 Feet Road, 4th Block, Koramangala",
            "city": "Bengaluru",
            "state": "Karnataka",
            "pincode": "560034",
            "lat": 12.9352,
            "lng": 77.6245,
        },
        {
            "id": "sto_whitefield",
            "name": "Kirana King Whitefield",
            "slug": "kirana-king-whitefield",
            "phone": "+919888833333",
            "address_line": "ITPL Main Road, Whitefield",
            "city": "Bengaluru",
            "state": "Karnataka",
            "pincode": "560066",
            "lat": 12.9698,
            "lng": 77.7500,
        },
    ]

    opening_hours_json = json.dumps({
        "mon": [["08:00", "22:00"]],
        "tue": [["08:00", "22:00"]],
        "wed": [["08:00", "22:00"]],
        "thu": [["08:00", "22:00"]],
        "fri": [["08:00", "23:00"]],
        "sat": [["08:00", "23:00"]],
        "sun": [["09:00", "22:00"]],
    })

    store_settings_json = json.dumps({
        "default_online_buffer": 1,
        "few_left_threshold": 5,
        "hide_out_of_stock_online": False,
        "auto_list_on_import": True,
        "payment_ttl_minutes": 15,
        "reserve_hold_minutes": 120,
        "allow_restricted_categories": False,
    })

    fulfillment_json = json.dumps(["pickup", "delivery", "reserve"])

    from cartpilot_common.db import system_transaction
    with system_transaction() as conn:
        with conn.cursor() as cur:
            # 1. Seed Tenant
            cur.execute(
                """
                INSERT INTO tenants (id, name, legal_name, gstin, status)
                VALUES (%s, 'Kirana King Retail', 'Kirana King Retail Private Limited', '29AAAAA0000A1Z5', 'active')
                ON CONFLICT (id) DO UPDATE SET status = 'active';
                """,
                (tenant_id,),
            )

            # 2. Seed Owner User & Membership
            cur.execute("SELECT id FROM users WHERE email = 'owner@kiranaking.com';")
            existing_user = cur.fetchone()
            if not existing_user:
                cur.execute(
                    """
                    INSERT INTO users (id, email, phone, password_hash, name, is_platform_admin)
                    VALUES (%s, 'owner@kiranaking.com', '+919800011122', %s, 'Ramesh Sharma', false)
                    ON CONFLICT (id) DO NOTHING;
                    """,
                    (owner_user_id, hash_password("Password123!")),
                )
            else:
                owner_user_id = existing_user["id"]

            cur.execute(
                """
                INSERT INTO memberships (id, user_id, tenant_id, store_id, role)
                VALUES (%s, %s, %s, NULL, 'owner')
                ON CONFLICT (user_id, tenant_id, store_id) DO NOTHING;
                """,
                (new_id("mem"), owner_user_id, tenant_id),
            )

            # 3. Seed 3 Stores
            for s in stores_data:
                cur.execute(
                    """
                    INSERT INTO stores (
                        id, tenant_id, slug, name, phone, address_line, city, state, pincode,
                        lat, lng, opening_hours, fulfillment_modes, delivery_radius_km,
                        delivery_fee_paise, min_order_paise, status, settings
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 10.0, 3000, 20000, 'live', %s)
                    ON CONFLICT (id) DO UPDATE SET
                        status = 'live', lat = EXCLUDED.lat, lng = EXCLUDED.lng;
                    """,
                    (
                        s["id"],
                        tenant_id,
                        s["slug"],
                        s["name"],
                        s["phone"],
                        s["address_line"],
                        s["city"],
                        s["state"],
                        s["pincode"],
                        s["lat"],
                        s["lng"],
                        opening_hours_json,
                        fulfillment_json,
                        store_settings_json,
                    ),
                )

                # Ensure chain head exists
                cur.execute(
                    """
                    INSERT INTO store_chain_heads (store_id, tenant_id, last_hash, last_movement_id)
                    VALUES (%s, %s, %s, NULL)
                    ON CONFLICT (store_id) DO NOTHING;
                    """,
                    (s["id"], tenant_id, "0" * 64),
                )

            # 4. Seed Products
            brands = ["Amul", "Tata", "Nestle", "Fortune", "Haldiram", "Aashirvaad", "Britannia", "Patanjali", "Dabur"]
            product_ids = []
            for idx, item in enumerate(catalog_subset):
                p_id = f"prd_demo_{idx+1:04d}"
                product_ids.append(p_id)
                ean = f"8901234{idx+1:06d}"
                brand = brands[idx % len(brands)]
                category_id = map_category(item["name"], item.get("category", "grocery"))
                norm_key = f"{brand}|{item['name']}|piece".lower()

                cur.execute(
                    """
                    INSERT INTO products (
                        id, ean, name, brand, category_id, unit, pack_size,
                        status, normalized_key
                    )
                    VALUES (%s, %s, %s, %s, %s, 'piece', 1, 'verified', %s)
                    ON CONFLICT (id) DO UPDATE SET
                        name = EXCLUDED.name, brand = EXCLUDED.brand, category_id = EXCLUDED.category_id;
                    """,
                    (p_id, ean, item["name"], brand, category_id, norm_key),
                )

                # Store products across all 3 stores
                price = int(item["price_paise"])
                mrp = int(price * 1.15)
                cost = int(price * 0.75)
                for s in stores_data:
                    cur.execute(
                        """
                        INSERT INTO store_products (
                            tenant_id, store_id, product_id, store_sku, price_paise,
                            mrp_paise, cost_paise, listed, active, online_buffer, max_online_qty
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, true, true, 1, 50)
                        ON CONFLICT (store_id, product_id) DO UPDATE SET
                            price_paise = EXCLUDED.price_paise, listed = true, active = true;
                        """,
                        (tenant_id, s["id"], p_id, item.get("sku"), price, mrp, cost),
                    )

    print("✅ Seeded Tenant, Users, 3 Stores, and 300 Products.")

    # -----------------------------------------------------------------------
    # 5. Generate 60 Days of Inventory Ledger History
    # -----------------------------------------------------------------------
    now_utc = datetime.now(timezone.utc)
    start_date = now_utc - timedelta(days=60)
    print("⏳ Simulating 60-day stock movement ledger via services.inventory.app.service...")

    # Identify 15% slow movers (products that rarely sell)
    slow_movers = set(product_ids[:45])

    for s in stores_data:
        store_id = s["id"]
        print(f"  🏪 Generating movements for {s['name']}...")

        with transaction(tenant_id=tenant_id) as conn:
            # Day 0 (-60d): Opening stock for all 300 items
            for idx, p_id in enumerate(product_ids):
                init_stock = random.randint(40, 80)
                record_movement(
                    conn,
                    tenant_id=tenant_id,
                    store_id=store_id,
                    product_id=p_id,
                    qty_delta=init_stock,
                    type="OPENING",
                    idempotency_key=f"seed:opening:{store_id}:{p_id}",
                    actor_type="system",
                    created_at=start_date + timedelta(seconds=idx),
                    reason="Initial platform catalog ingest",
                )

            # Daily simulation over 60 days
            current_day = start_date + timedelta(days=1)
            day_counter = 0

            while current_day < now_utc:
                day_counter += 1
                is_weekend = current_day.weekday() in (4, 5, 6) # Fri, Sat, Sun
                num_sales = random.randint(20, 35) if is_weekend else random.randint(10, 20)

                # Weekly replenishment receipts on Mondays
                if current_day.weekday() == 0:
                    # Restock top 50 products
                    for r_idx, p_id in enumerate(product_ids[50:100]):
                        receipt_qty = random.randint(15, 30)
                        record_movement(
                            conn,
                            tenant_id=tenant_id,
                            store_id=store_id,
                            product_id=p_id,
                            qty_delta=receipt_qty,
                            type="RECEIPT",
                            idempotency_key=f"seed:receipt:{store_id}:{day_counter}:{p_id}",
                            actor_type="user",
                            actor_id=owner_user_id,
                            created_at=current_day + timedelta(hours=6, minutes=r_idx),
                            reason="Weekly vendor replenishment",
                        )

                # Daily POS sales
                chosen_products = random.sample(product_ids, num_sales)
                for s_idx, p_id in enumerate(chosen_products):
                    if p_id in slow_movers and day_counter > 10:
                        # Slow movers don't sell after first 10 days
                        continue

                    qty_sold = random.randint(1, 3)
                    record_movement(
                        conn,
                        tenant_id=tenant_id,
                        store_id=store_id,
                        product_id=p_id,
                        qty_delta=-qty_sold,
                        type="SALE_POS",
                        idempotency_key=f"seed:sale:{store_id}:{day_counter}:{p_id}",
                        actor_type="pos",
                        created_at=current_day + timedelta(hours=9, minutes=s_idx * 15),
                        allow_negative=True,
                    )

                # Occasional damage/expiry
                if day_counter in (15, 35, 55):
                    damaged_pid = product_ids[random.randint(0, 299)]
                    record_movement(
                        conn,
                        tenant_id=tenant_id,
                        store_id=store_id,
                        product_id=damaged_pid,
                        qty_delta=-1,
                        type="DAMAGE",
                        idempotency_key=f"seed:damage:{store_id}:{day_counter}:{damaged_pid}",
                        actor_type="user",
                        actor_id=owner_user_id,
                        created_at=current_day + timedelta(hours=22),
                        reason="Transit packaging damage",
                        allow_negative=True,
                    )

                current_day += timedelta(days=1)

    print("⚡ Rebuilding listing_search read model...")
    rebuild_index()

    print("🔍 Running authoritative reconciliation verification on all stores...")
    for s in stores_data:
        store_id = s["id"]
        with transaction(tenant_id=tenant_id) as conn:
            rec = run_store_reconciliation(
                conn,
                tenant_id=tenant_id,
                store_id=store_id,
            )
            assert rec["ok"], f"Reconciliation failed on store {store_id}: {rec['mismatches']}"
            print(f"  ✅ Store {s['name']} reconciled with ok = True (0 mismatches, hash chain verified).")

    print("✨ [SEED] Platform Demo Seed completed successfully!")


if __name__ == "__main__":
    seed_demo_data()
