"""
CartPilot Search Load Test Seed Script (Spec 13 §6.1).
Seeds 50 stores x 3,000 listings = 150,000 rows into listing_search to test search performance.
Run manually: python scripts/seed_search_load.py
"""

import math
import random
import sys
import time
from pathlib import Path

# Ensure project root is in sys.path
_ROOT = str(Path(__file__).resolve().parent.parent)
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

from psycopg2.extras import execute_values
from cartpilot_common.db import transaction

CATEGORIES = [
    ("cat_grains", "Atta, Rice & Dals"),
    ("cat_oil", "Oils & Ghee"),
    ("cat_spices", "Masalas & Spices"),
    ("cat_dairy", "Dairy & Bakery"),
    ("cat_snacks", "Snacks & Biscuits"),
    ("cat_beverages", "Tea, Coffee & Drinks"),
    ("cat_cleaning", "Cleaning & Household"),
    ("cat_personal", "Personal Care"),
]

BRANDS = [
    "Aashirvaad", "Tata", "Fortune", "Amul", "Britannia", "Nestle",
    "Parle", "Surf Excel", "Vim", "Dettol", "Haldiram", "Patanjali",
    "MDH", "Everest", "Sunfeast", "Cadbury", "Colgate", "Saffola"
]

ITEMS = [
    ("Toor Dal", "kg", 16000, 18000, 1000),
    ("Moong Dal", "kg", 14000, 16000, 1000),
    ("Basmati Rice", "kg", 11000, 13000, 1000),
    ("Sunflower Oil 1L", "litre", 13500, 15000, 1000),
    ("Mustard Oil 1L", "litre", 14500, 16500, 1000),
    ("Chakki Atta 10kg", "piece", 42000, 46000, 1),
    ("Ghee 500ml", "ml", 32000, 36000, 1000),
    ("Chilli Powder 200g", "piece", 7500, 8500, 1),
    ("Turmeric Powder 200g", "piece", 6000, 7000, 1),
    ("Coriander Powder 200g", "piece", 5500, 6500, 1),
    ("Marie Gold 250g", "piece", 3000, 3500, 1),
    ("Milk 500ml", "piece", 3200, 3400, 1),
    ("Curd 400g", "piece", 4000, 4500, 1),
    ("Paneer 200g", "piece", 9000, 10000, 1),
    ("Tea 500g", "piece", 28000, 32000, 1),
    ("Coffee 100g", "piece", 19000, 22000, 1),
    ("Detergent Bar 250g", "piece", 2500, 3000, 1),
    ("Dishwash Gel 500ml", "piece", 11500, 13000, 1),
    ("Bath Soap 125g", "piece", 4500, 5500, 1),
    ("Toothpaste 150g", "piece", 9500, 11000, 1),
]


def seed_perf_dataset(num_stores: int = 50, items_per_store: int = 3000):
    print(f"🌱 Preparing search performance dataset: {num_stores} stores × {items_per_store} listings = {num_stores * items_per_store:,} rows...")

    center_lat = 12.9716
    center_lng = 77.5946

    start_time = time.time()
    from cartpilot_common.db import system_transaction
    with system_transaction() as conn:
        with conn.cursor() as cur:
            # Clean up existing perf test data
            print("🧹 Cleaning up old perf test listings...")
            cur.execute("DELETE FROM listing_search WHERE store_slug LIKE 'perf_store_%';")

            rows_to_insert = []
            for s_idx in range(1, num_stores + 1):
                store_slug = f"perf_store_{s_idx}"
                store_name = f"Store {s_idx} Kirana"
                store_id = f"sto_perf_{s_idx}"

                # Random location within ~15 km
                angle = random.uniform(0, 2 * math.pi)
                dist = random.uniform(0.5, 15.0)
                store_lat = center_lat + (dist / 111.0) * math.cos(angle)
                store_lng = center_lng + (dist / (111.0 * math.cos(math.radians(center_lat)))) * math.sin(angle)

                for i_idx in range(items_per_store):
                    base_item = ITEMS[i_idx % len(ITEMS)]
                    cat = CATEGORIES[i_idx % len(CATEGORIES)]
                    brand = BRANDS[(s_idx + i_idx) % len(BRANDS)]
                    product_id = f"prd_perf_{i_idx:04d}"
                    product_name = f"{brand} {base_item[0]} #{i_idx}"

                    price_var = random.randint(-1500, 1500)
                    price_paise = max(1000, base_item[2] + price_var)
                    mrp_paise = base_item[3]
                    avail = "in_stock" if random.random() > 0.1 else ("few_left" if random.random() > 0.5 else "out_of_stock")

                    rows_to_insert.append((
                        store_id,
                        store_slug,
                        store_name,
                        store_lat,
                        store_lng,
                        "live",
                        product_id,
                        product_name,
                        brand,
                        cat[0],
                        cat[1],
                        price_paise,
                        mrp_paise,
                        avail,
                        base_item[1],
                        base_item[4],
                        None,  # pack_options
                        None,  # image_url
                        True,  # visible
                    ))

                if len(rows_to_insert) >= 10000:
                    execute_values(
                        cur,
                        """
                        INSERT INTO listing_search (
                            store_id, store_slug, store_name, store_lat, store_lng, store_status,
                            product_id, product_name, brand, category_id, category_name,
                            price_paise, mrp_paise, availability, unit, price_unit_qty,
                            pack_options, image_url, visible, updated_at
                        )
                        VALUES %s;
                        """,
                        rows_to_insert,
                        template="(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now())",
                    )
                    print(f"  Inserted {s_idx * items_per_store:,} rows...")
                    rows_to_insert = []

            if rows_to_insert:
                execute_values(
                    cur,
                    """
                    INSERT INTO listing_search (
                        store_id, store_slug, store_name, store_lat, store_lng, store_status,
                        product_id, product_name, brand, category_id, category_name,
                        price_paise, mrp_paise, availability, unit, price_unit_qty,
                        pack_options, image_url, visible, updated_at
                    )
                    VALUES %s;
                    """,
                    rows_to_insert,
                    template="(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now())",
                )

    dur = time.time() - start_time
    print(f"✅ Finished seeding {num_stores * items_per_store:,} listings in {dur:.2f}s!")


if __name__ == "__main__":
    seed_perf_dataset()
