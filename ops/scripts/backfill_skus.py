#!/usr/bin/env python3
"""
SKU Backfill Script (Spec 15 §B7).

Generates canonical SKUs for existing products across one or all tenants.
Usage:
    python -m ops.scripts.backfill_skus --tenant <id|all> [--dry-run]
"""

import argparse
import sys
from typing import Dict, List, Optional
import psycopg2
from psycopg2.extras import RealDictCursor
from services.catalog.app.sku import (
    CATEGORY_CODE_MAP,
    assign_sku,
    extract_pack_info_from_name,
    normalize_family_name,
    resolve_category_code,
    variant_for,
)
from cartpilot_common.config import get_settings


def sort_key_for_product(prod: Dict) -> tuple:
    p_name = prod.get("name") or ""
    cat_code = prod.get("_cat_code", "OTH")
    brand = (prod.get("brand") or "").lower().strip()
    norm_name = normalize_family_name(p_name)
    _, p_size, is_loose = extract_pack_info_from_name(p_name)
    size_num = p_size or (float(prod["pack_size"]) if prod.get("pack_size") is not None else 0.0)
    loose_order = 0 if is_loose else 1
    return (cat_code, brand, norm_name, loose_order, size_num)


def backfill_tenant_skus(conn, tenant_id: str, dry_run: bool = False):
    with conn.cursor(cursor_factory=RealDictCursor) as cur:
        # Get tenant info
        cur.execute("SELECT id, name FROM tenants WHERE id = %s;", (tenant_id,))
        trow = cur.fetchone()
        if not trow:
            print(f"⚠️ Tenant {tenant_id} not found.")
            return

        print(f"\n=======================================================")
        print(f"🏢 Backfilling SKUs for Tenant: {trow['name']} ({tenant_id}) [dry_run={dry_run}]")
        print(f"=======================================================")

        # Find products for this tenant
        cur.execute(
            """
            SELECT DISTINCT p.id, p.name, p.brand, p.category_id, p.unit, p.pack_size, sp.mrp_paise,
                   ts.sku as active_sku, sp.store_sku as old_store_sku
            FROM products p
            JOIN store_products sp ON sp.tenant_id = %s AND sp.product_id = p.id
            LEFT JOIN tenant_skus ts ON ts.tenant_id = %s AND ts.product_id = p.id AND ts.retired_at IS NULL
            ORDER BY p.name ASC;
            """,
            (tenant_id, tenant_id),
        )
        products = cur.fetchall()

        if not products:
            print("  No products found for this tenant.")
            return

        # Pre-resolve category codes for stable sorting
        to_backfill = []
        already_has_sku = 0
        unmapped_count = 0

        for p in products:
            if p["active_sku"]:
                already_has_sku += 1
                continue
            cat_code = resolve_category_code(conn, p.get("category_id"), p["name"], p.get("brand"))
            if cat_code == "OTH":
                unmapped_count += 1
            p_dict = dict(p)
            p_dict["_cat_code"] = cat_code
            to_backfill.append(p_dict)

        print(f"  Total items: {len(products)} | Already have SKU: {already_has_sku} | To process: {len(to_backfill)}")
        if unmapped_count > 0:
            print(f"  ⚠️  Notice: {unmapped_count} items unmapped to standard categories will use 'OTH'")

        if not to_backfill:
            print("  All products already have active SKUs. Nothing to backfill.")
            return

        # Stable sort: category -> brand -> normalized name -> loose first -> size
        to_backfill.sort(key=sort_key_for_product)

        proposed_skus = []
        conflicts = []

        if dry_run:
            print("\n  Proposed SKUs (Dry Run Report):")
            print(f"  {'Product Name':<35} | {'Brand':<15} | {'Proposed SKU':<18} | {'Old SKU'}")
            print(f"  {'-'*35}-+-{'-'*15}-+-{'-'*18}-+-{'-'*15}")

            # Simulate assignment
            sim_counters: Dict[str, int] = {}
            sim_families: Dict[tuple, int] = {}
            sim_skus: set = set()

            for p in to_backfill:
                cat = p["_cat_code"]
                norm_name = normalize_family_name(p["name"])
                brand = (p.get("brand") or "").strip().lower()
                fam_key = (cat, brand, norm_name)

                if fam_key not in sim_families:
                    next_no = sim_counters.get(cat, 1)
                    sim_counters[cat] = next_no + 1
                    sim_families[fam_key] = next_no

                fam_no = sim_families[fam_key]
                variant = variant_for(
                    unit=p.get("unit"),
                    pack_size_g_or_ml=float(p["pack_size"]) if p.get("pack_size") is not None else None,
                    product_name=p["name"],
                )
                prop_sku = f"{cat}-{fam_no:03d}-{variant}"
                if prop_sku in sim_skus:
                    conflicts.append((p["name"], prop_sku))
                    prop_sku = f"{prop_sku}-V2"
                sim_skus.add(prop_sku)

                old_sku = p.get("old_store_sku") or "-"
                print(f"  {p['name'][:34]:<35} | {(p.get('brand') or '- ')[:14]:<15} | {prop_sku:<18} | {old_sku}")

            if conflicts:
                print(f"\n  ⚠️  Conflicts detected (same family + size disambiguated): {len(conflicts)}")
                for c_name, c_sku in conflicts[:5]:
                    print(f"    - {c_name} -> {c_sku}")

            print(f"\n✅ Dry run completed for {tenant_id}. {len(to_backfill)} SKUs would be created.")
        else:
            # Real execution
            created_count = 0
            for p in to_backfill:
                assigned = assign_sku(conn, tenant_id, p["id"])
                # Save old SKU as alias
                old_sku = p.get("old_store_sku")
                if old_sku and old_sku != assigned:
                    cur.execute(
                        """
                        INSERT INTO sku_aliases (tenant_id, alias, product_id)
                        VALUES (%s, %s, %s)
                        ON CONFLICT DO NOTHING;
                        """,
                        (tenant_id, old_sku, p["id"]),
                    )
                created_count += 1

            conn.commit()
            print(f"🎉 Successfully backfilled {created_count} SKUs for tenant {tenant_id}.")


def main():
    parser = argparse.ArgumentParser(description="Backfill canonical SKUs for existing items.")
    parser.add_argument("--tenant", required=True, help="Tenant ID or 'all'")
    parser.add_argument("--dry-run", action="store_true", help="Preview proposed SKUs without modifying DB")
    args = parser.parse_args()

    settings = get_settings()
    admin_url = settings.database_admin_url or settings.database_system_url
    conn = psycopg2.connect(admin_url)
    conn.autocommit = False

    try:
        with conn.cursor() as cur:
            if args.tenant.lower() == "all":
                cur.execute("SELECT id FROM tenants WHERE status = 'active' ORDER BY id;")
                tenants = [r[0] for r in cur.fetchall()]
            else:
                tenants = [args.tenant]

        for tid in tenants:
            backfill_tenant_skus(conn, tid, dry_run=args.dry_run)

    finally:
        conn.close()


if __name__ == "__main__":
    main()
