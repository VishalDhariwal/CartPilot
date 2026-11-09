"""
ops/migrate_legacy_catalog.py
Migrates the legacy demo catalog (from seed_catalog.json or legacy catalog table)
into a dedicated 'Demo Store' tenant using the platform catalog and inventory services.
Enforces Invariant I1 (opening stock recorded as RECEIPT movements via Single Writer).
"""

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sys
from typing import Dict, Any, List, Optional

_PROJECT_ROOT = str(Path(__file__).resolve().parent.parent)
if _PROJECT_ROOT not in sys.path:
    sys.path.insert(0, _PROJECT_ROOT)

from dotenv import load_dotenv
load_dotenv()

from cartpilot_common.db import transaction
from cartpilot_common.ids import new_id
from cartpilot_common.auth import hash_password
from services.inventory.app.service import record_movement
from cartpilot_common.marketplace.listing_index import rebuild_index

CATALOG_PATH = Path(_PROJECT_ROOT) / "seed_catalog.json"
GENESIS_HASH = "0" * 64

CATEGORY_MAP = {
    "grocery": "cat_grocery",
    "groceries": "cat_grocery",
    "dairy": "cat_dairy",
    "beverages": "cat_beverages",
    "snacks": "cat_snacks",
    "personal_care": "cat_personal_care",
    "household": "cat_household",
    "electronics": "cat_electronics",
    "fashion": "cat_grocery",  # default to grocery for demo store
}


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
    return CATEGORY_MAP.get(legacy_cat.lower(), "cat_grocery")


def migrate_legacy_catalog(limit: Optional[int] = None) -> Dict[str, Any]:
    """
    Migrates legacy catalog records into the Demo Store tenant.
    """
    tenant_id = "ten_demo_store"
    store_id = "sto_demo_store"
    owner_user_id = "usr_demo_owner"

    print(f"🔄 [MIGRATION] Migrating legacy catalog into Demo Store tenant '{tenant_id}'...")

    # Load legacy items
    items: List[Dict[str, Any]] = []
    if CATALOG_PATH.exists():
        with open(CATALOG_PATH, "r", encoding="utf-8") as f:
            items = json.load(f)
    if limit and limit > 0:
        items = items[:limit]

    print(f"📦 Loaded {len(items)} items from seed_catalog.json")

    now = datetime.now(timezone.utc)
    opening_hours_json = json.dumps({
        "monday": {"open": "07:00", "close": "23:00"},
        "tuesday": {"open": "07:00", "close": "23:00"},
        "wednesday": {"open": "07:00", "close": "23:00"},
        "thursday": {"open": "07:00", "close": "23:00"},
        "friday": {"open": "07:00", "close": "23:00"},
        "saturday": {"open": "07:00", "close": "23:00"},
        "sunday": {"open": "07:00", "close": "23:00"},
    })
    fulfillment_json = json.dumps(["pickup", "delivery", "counter"])
    store_settings_json = json.dumps({
        "low_stock_threshold": 10,
        "allow_backorders": False,
        "enable_auto_po": True,
    })

    from cartpilot_common.db import system_transaction
    with system_transaction() as conn:
        with conn.cursor() as cur:
            # 1. Provision Demo Tenant
            cur.execute(
                """
                INSERT INTO tenants (id, name, legal_name, gstin, status, created_at, updated_at)
                VALUES (%s, %s, %s, %s, 'active', %s, %s)
                ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, status = 'active';
                """,
                (tenant_id, "CartPilot Demo Retail", "CartPilot Demo Retail Pvt Ltd", "29DEMO0000A1Z5", now, now)
            )

            # 2. Provision Demo Owner User
            cur.execute("SELECT id FROM users WHERE email = 'demo@cartpilot.internal';")
            existing_user = cur.fetchone()
            if not existing_user:
                cur.execute(
                    """
                    INSERT INTO users (id, email, phone, password_hash, name, is_platform_admin)
                    VALUES (%s, 'demo@cartpilot.internal', '+919800000000', %s, 'Demo Store Manager', false)
                    ON CONFLICT (id) DO NOTHING;
                    """,
                    (owner_user_id, hash_password("DemoPassword123!")),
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

            # 3. Provision Demo Store
            cur.execute(
                """
                INSERT INTO stores (
                    id, tenant_id, slug, name, phone, address_line, city, state, pincode,
                    lat, lng, opening_hours, fulfillment_modes, delivery_radius_km,
                    delivery_fee_paise, min_order_paise, status, settings
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 10.0, 3000, 5000, 'live', %s)
                ON CONFLICT (id) DO UPDATE SET
                    status = 'live', lat = EXCLUDED.lat, lng = EXCLUDED.lng;
                """,
                (
                    store_id, tenant_id, "cartpilot-demo-supermarket", "CartPilot Demo Supermarket",
                    "+919800000000", "MG Road, Central Business District", "Bengaluru", "Karnataka", "560001",
                    12.9716, 77.5946, opening_hours_json, fulfillment_json, store_settings_json
                ),
            )

            # Store membership
            cur.execute(
                """
                INSERT INTO memberships (id, user_id, tenant_id, store_id, role)
                VALUES (%s, %s, %s, %s, 'manager')
                ON CONFLICT (user_id, tenant_id, store_id) DO NOTHING;
                """,
                (new_id("mem"), owner_user_id, tenant_id, store_id),
            )

            # Ensure chain head exists
            cur.execute(
                """
                INSERT INTO store_chain_heads (store_id, tenant_id, last_hash, last_movement_id)
                VALUES (%s, %s, %s, NULL)
                ON CONFLICT (store_id) DO NOTHING;
                """,
                (store_id, tenant_id, GENESIS_HASH),
            )

    # 4. Migrate Products and Opening Balances
    migrated_count = 0
    with transaction(tenant_id=tenant_id) as conn:
        with conn.cursor() as cur:
            for idx, item in enumerate(items):
                sku = item.get("sku") or f"DEMO-{idx+1:04d}"
                name = item.get("name", "Product")
                price_paise = int(item.get("price_paise", 10000))
                stock = int(item.get("stock", 50))
                category_name = item.get("category", "grocery")
                brand = item.get("merchant", "CartPilot")
                cat_id = map_category(name, category_name)
                mrp_paise = int(price_paise * 1.15)
                cost_paise = int(price_paise * 0.80)
                ean = f"8909999{idx+1:06d}"
                norm_key = f"{brand}|{name}|piece".lower()

                product_id = f"prd_demo_legacy_{idx+1:04d}"

                # Insert canonical product
                cur.execute(
                    """
                    INSERT INTO products (
                        id, ean, name, brand, category_id, unit, pack_size,
                        status, normalized_key, created_by_tenant_id
                    )
                    VALUES (%s, %s, %s, %s, %s, 'piece', 1, 'verified', %s, %s)
                    ON CONFLICT (id) DO UPDATE SET
                        name = EXCLUDED.name, brand = EXCLUDED.brand, category_id = EXCLUDED.category_id;
                    """,
                    (product_id, ean, name, brand, cat_id, norm_key, tenant_id),
                )

                # Insert store_products listing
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
                    (tenant_id, store_id, product_id, sku, price_paise, mrp_paise, cost_paise),
                )

                # Check if stock level exists; if not, record initial RECEIPT movement via Single Writer
                cur.execute(
                    "SELECT on_hand FROM stock_levels WHERE store_id = %s AND product_id = %s;",
                    (store_id, product_id)
                )
                sl_row = cur.fetchone()
                if not sl_row and stock > 0:
                    record_movement(
                        conn,
                        tenant_id=tenant_id,
                        store_id=store_id,
                        product_id=product_id,
                        type="RECEIPT",
                        qty_delta=stock,
                        actor_type="system",
                        actor_id="migrate_legacy_catalog",
                        idempotency_key=f"init_demo_{product_id}",
                        reason=f"Opening balance migrated from legacy SKU {sku}",
                        unit_cost_paise=cost_paise,
                    )
                migrated_count += 1

    # 5. Rebuild Search Listings Index for Demo Store
    print("🔍 Rebuilding listing search read model index...")
    rebuild_index(store_id)

    print(f"✅ [MIGRATION COMPLETE] Successfully migrated {migrated_count} legacy products into Demo Store ({store_id})!")
    return {
        "tenant_id": tenant_id,
        "store_id": store_id,
        "migrated_products": migrated_count,
        "status": "success"
    }


if __name__ == "__main__":
    migrate_legacy_catalog()
