"""
services.catalog.app.import_service
Catalog CSV Import Parsing, Matching, and Commitment Service (Spec 17 §5, Track C2)
Decoupled from Stock writes: emits catalog.import_committed for Inventory worker ingestion.
"""

import csv
from decimal import Decimal
import io
import json
import logging
import os
from typing import Any, Dict, List, Optional, Tuple

from cartpilot_common.errors import PlatformError
from cartpilot_common.ids import new_id
from cartpilot_common.money import rupees_to_paise
from cartpilot_common.outbox import emit
from services.catalog.app.sku import assign_sku, validate_sku
from services.catalog.app.config import OUTBOX_SCHEMA

logger = logging.getLogger("cartpilot.catalog.import")

CSV_HEADER = [
    "ean",
    "name",
    "brand",
    "category",
    "unit",
    "pack_size",
    "price_rupees",
    "mrp_rupees",
    "cost_rupees",
    "stock",
    "store_sku",
    "tax_rate_percent",
]


def get_csv_template() -> str:
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(CSV_HEADER)
    # Sample row
    writer.writerow([
        "8901234567890",
        "Whole Wheat Atta 5kg",
        "Aashirvaad",
        "Grocery & Staples",
        "piece",
        "5000",
        "245.00",
        "275.00",
        "210.00",
        "50",
        "SKU-ATT-001",
        "5",
    ])
    # Loose item: unit kg (or litre); price/mrp/cost are per kg; stock is in kg (decimals OK)
    writer.writerow([
        "",
        "Toor Dal (loose)",
        "",
        "Grocery & Staples",
        "kg",
        "",
        "160.00",
        "",
        "138.00",
        "42.5",
        "SKU-TOOR-LOOSE",
        "0",
    ])
    return output.getvalue()


LOOSE_UNIT_ALIASES = {
    "kg": "g", "kgs": "g", "kilo": "g", "g": "g", "gm": "g", "gram": "g", "grams": "g", "loose": "g",
    "l": "ml", "ltr": "ml", "litre": "ml", "liter": "ml", "ml": "ml",
}
PIECE_ALIASES = {"piece", "pieces", "pc", "pcs", "pack", "packet", "nos", "unit"}


def parse_unit(value: Any) -> Tuple[Optional[str], int]:
    """Returns (stored unit, price_unit_qty) or (None, 0) if unknown."""
    u = str(value or "piece").strip().lower()
    if u in PIECE_ALIASES:
        return "piece", 1
    if u in LOOSE_UNIT_ALIASES:
        return LOOSE_UNIT_ALIASES[u], 1000
    return None, 0


def parse_stock(value: Any, unit: str) -> int:
    """Pieces: whole number. Loose: kg/L with up to 3 decimals -> grams/ml."""
    s = str(value if value is not None else "").strip() or "0"
    try:
        d = Decimal(s)
    except Exception:
        raise ValueError(f"Invalid stock '{value}'")
    if d < 0:
        raise ValueError("stock cannot be negative")
    if unit == "piece":
        if d != d.to_integral_value():
            raise ValueError(f"stock for a packed item must be a whole number (got '{value}')")
        return int(d)
    grams = d * 1000
    if grams != grams.to_integral_value():
        raise ValueError(f"stock '{value}' has more than 3 decimals (kg/L)")
    return int(grams)


MAX_GST_PERCENT = Decimal("40")


def parse_tax_rate_bps(value: Any) -> int:
    """
    Converts the CSV tax_rate_percent column to basis points.
    e.g. 5 -> 500, 18 -> 1800.
    """
    tax_str = str(value if value is not None else "").strip().rstrip("%").strip()
    if tax_str == "":
        return 0
    try:
        dec_tax = Decimal(tax_str)
    except Exception:
        raise ValueError(f"Invalid tax_rate_percent '{value}' (expected a percentage like 5 or 18)")
    if dec_tax < 0 or dec_tax > MAX_GST_PERCENT:
        raise ValueError(f"tax_rate_percent {tax_str}% is outside the valid range 0–{MAX_GST_PERCENT}%")
    return int((dec_tax * Decimal(100)).quantize(Decimal("1")))


def normalize_product_key(brand: Optional[str], name: str, pack_size: Optional[Any], unit: str) -> str:
    b = (brand or "").strip().lower()
    n = name.strip().lower()
    ps = str(pack_size or "").strip()
    u = unit.strip().lower()
    return f"{b}|{n}|{ps}|{u}".strip("|")


def parse_and_match_csv(
    conn,
    *,
    tenant_id: str,
    store_id: str,
    job_id: str,
    csv_text: str,
) -> Dict[str, Any]:
    """
    Parses uploaded CSV, validates rows, matches against master catalog,
    and inserts into import_rows using the catalog database schema.
    """
    with conn.cursor() as cur:
        cur.execute("SELECT id, name, restricted FROM categories;")
        cat_map = {r["name"].strip().lower(): {"id": r["id"], "restricted": r["restricted"]} for r in cur.fetchall()}

    reader = csv.DictReader(io.StringIO(csv_text.strip()))
    row_no = 0
    summary = {
        "total": 0,
        "valid": 0,
        "new": 0,
        "ean": 0,
        "exact_key": 0,
        "suggested": 0,
        "error": 0,
    }

    with conn.cursor() as cur:
        for raw_row in reader:
            row_no += 1
            summary["total"] += 1
            row_id = new_id("row")

            name = (raw_row.get("name") or "").strip()
            if not name:
                summary["error"] += 1
                cur.execute(
                    """
                    INSERT INTO import_rows (
                        id, job_id, tenant_id, store_id, row_no, raw, match_type, matched_product_id, error
                    ) VALUES (%s, %s, %s, %s, %s, %s, 'error', NULL, 'Product name is required');
                    """,
                    (row_id, job_id, tenant_id, store_id, row_no, json.dumps(raw_row)),
                )
                continue

            brand = (raw_row.get("brand") or raw_row.get("brand_name") or raw_row.get("merchant") or "").strip() or None
            ean = (raw_row.get("ean") or raw_row.get("barcode") or raw_row.get("barcode_number") or "").strip() or None
            unit_raw = raw_row.get("unit") or raw_row.get("uom") or "piece"
            unit, unit_qty = parse_unit(unit_raw)

            error_msg = None
            if not unit:
                error_msg = f"Invalid unit '{unit_raw}'. Allowed: piece, kg, litre"

            raw_sku = (raw_row.get("store_sku") or raw_row.get("sku") or "").strip()
            if raw_sku and not error_msg:
                if not validate_sku(raw_sku):
                    # For arbitrary vendor SKUs, clear it so canonical SKU is auto-assigned
                    raw_sku = ""

            price_str = raw_row.get("price_rupees")
            if not price_str and raw_row.get("price_paise"):
                try:
                    price_str = str(float(raw_row.get("price_paise")) / 100)
                except Exception:
                    pass
            if not price_str:
                price_str = raw_row.get("selling_price") or raw_row.get("price") or raw_row.get("rate") or "0"

            price_paise = 0
            if not error_msg:
                try:
                    price_paise = rupees_to_paise(price_str)
                    if price_paise <= 0:
                        error_msg = "price_rupees must be greater than 0"
                except Exception:
                    error_msg = f"Invalid price_rupees '{price_str}'"

            mrp_str = raw_row.get("mrp_rupees")
            if not mrp_str and raw_row.get("mrp_paise"):
                try:
                    mrp_str = str(float(raw_row.get("mrp_paise")) / 100)
                except Exception:
                    pass
            if not mrp_str:
                mrp_str = raw_row.get("mrp") or raw_row.get("maximum_retail_price")

            if mrp_str and not error_msg:
                try:
                    mrp_paise = rupees_to_paise(mrp_str)
                    if mrp_paise > 0 and price_paise > mrp_paise:
                        mrp_paise = price_paise
                except Exception:
                    error_msg = f"Invalid mrp_rupees '{mrp_str}'"

            if not error_msg:
                try:
                    stock_val = raw_row.get("stock") if raw_row.get("stock") is not None else raw_row.get("opening_stock")
                    parse_stock(stock_val, unit)
                except ValueError as stock_err:
                    error_msg = str(stock_err)

            if not error_msg:
                try:
                    tax_val = raw_row.get("tax_rate_percent") if raw_row.get("tax_rate_percent") is not None else (raw_row.get("tax_percent") or raw_row.get("tax") or 0)
                    parse_tax_rate_bps(tax_val)
                except ValueError as tax_err:
                    error_msg = str(tax_err)

            if error_msg:
                summary["error"] += 1
                cur.execute(
                    """
                    INSERT INTO import_rows (
                        id, job_id, tenant_id, store_id, row_no, raw, match_type, matched_product_id, error
                    ) VALUES (%s, %s, %s, %s, %s, %s, 'error', NULL, %s);
                    """,
                    (row_id, job_id, tenant_id, store_id, row_no, json.dumps(raw_row), error_msg),
                )
                continue

            summary["valid"] += 1

            # Matching Logic
            matched_product_id = None
            match_type = "new"
            suggestions = None

            # 1. Match by EAN
            if ean:
                cur.execute("SELECT id FROM products WHERE ean = %s LIMIT 1;", (ean,))
                m = cur.fetchone()
                if m:
                    matched_product_id = m["id"]
                    match_type = "ean"

            # 2. Match by normalized_key
            norm_key = normalize_product_key(brand, name, raw_row.get("pack_size") if unit == "piece" else None, unit)
            if not matched_product_id:
                cur.execute("SELECT id FROM products WHERE normalized_key = %s LIMIT 1;", (norm_key,))
                m = cur.fetchone()
                if m:
                    matched_product_id = m["id"]
                    match_type = "exact_key"

            # 3. Fuzzy trigram search
            if not matched_product_id:
                cur.execute(
                    """
                    SELECT id, name, brand, similarity(name, %s) as sm
                    FROM products
                    WHERE similarity(name, %s) >= 0.70
                    ORDER BY sm DESC
                    LIMIT 3;
                    """,
                    (name, name),
                )
                trgm_matches = cur.fetchall()
                if trgm_matches and trgm_matches[0]["sm"] >= 0.85:
                    match_type = "suggested"
                    suggestions = [
                        {"product_id": r["id"], "name": r["name"], "brand": r["brand"], "confidence": round(float(r["sm"]), 2)}
                        for r in trgm_matches
                    ]

            # Unit mismatch check
            if matched_product_id:
                cur.execute("SELECT unit FROM products WHERE id = %s;", (matched_product_id,))
                mu = cur.fetchone()
                if mu and mu["unit"] != unit:
                    summary["error"] += 1
                    summary["valid"] -= 1
                    cur.execute(
                        """
                        INSERT INTO import_rows (
                            id, job_id, tenant_id, store_id, row_no, raw, match_type, matched_product_id, error
                        ) VALUES (%s, %s, %s, %s, %s, %s, 'error', NULL, %s);
                        """,
                        (
                            row_id, job_id, tenant_id, store_id, row_no, json.dumps(raw_row),
                            f"Product unit mismatch: master is {mu['unit']}, row says {unit}"
                        ),
                    )
                    continue

            summary[match_type] += 1
            cur.execute(
                """
                INSERT INTO import_rows (
                    id, job_id, tenant_id, store_id, row_no, raw, match_type, matched_product_id, suggestions
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s);
                """,
                (
                    row_id,
                    job_id,
                    tenant_id,
                    store_id,
                    row_no,
                    json.dumps(raw_row),
                    match_type,
                    matched_product_id,
                    json.dumps(suggestions) if suggestions else None,
                ),
            )

        status = "review_required" if summary["suggested"] > 0 else "ready_to_commit"
        cur.execute(
            """
            UPDATE import_jobs
            SET status = %s, total_rows = %s, summary = %s, updated_at = now()
            WHERE id = %s
            RETURNING *;
            """,
            (status, summary["total"], json.dumps(summary), job_id),
        )
        updated_job = cur.fetchone()

    return dict(updated_job)


def resolve_import_rows(
    conn,
    *,
    job_id: str,
    resolutions: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """Applies resolution decisions (accept_suggestion, create_new, skip) to suggested rows."""
    with conn.cursor() as cur:
        updated = 0
        for item in resolutions:
            row_id = item.get("row_id")
            action = item.get("action")
            product_id = item.get("product_id")
            cur.execute(
                """
                UPDATE import_rows
                SET resolution = %s,
                    matched_product_id = COALESCE(%s, matched_product_id)
                WHERE id = %s AND job_id = %s;
                """,
                (action, product_id, row_id, job_id),
            )
            updated += cur.rowcount
    return {"updated": updated}


def commit_import_job(
    conn,
    *,
    job_id: str,
    tenant_id: str,
    store_id: str,
    user_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Applies the import job to master products and store_products.
    Emits catalog.import_committed for opening stock synchronization.
    Idempotent.
    """
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM import_jobs WHERE id = %s AND store_id = %s FOR UPDATE;", (job_id, store_id))
        job = cur.fetchone()
        if not job:
            raise PlatformError("Import job not found", code="NOT_FOUND")
        if job["status"] == "committed":
            return dict(job)

        # Get category lookup
        cur.execute("SELECT id, name, restricted FROM categories;")
        cat_map = {r["name"].strip().lower(): {"id": r["id"], "restricted": r["restricted"]} for r in cur.fetchall()}

        # Read all valid rows for this job
        cur.execute(
            """
            SELECT id, row_no, raw, match_type, matched_product_id, resolution
            FROM import_rows
            WHERE job_id = %s AND match_type <> 'error'
            ORDER BY row_no ASC;
            """,
            (job_id,),
        )
        rows = cur.fetchall()

    created_products_count = 0
    opening_movements_count = 0
    count_adjustments_count = 0

    with conn.cursor() as cur:
        for r in rows:
            raw = r["raw"] if isinstance(r["raw"], dict) else json.loads(r["raw"])
            action = r["resolution"] or ("create_new" if r["match_type"] == "new" else "use_matched")

            if action == "skip":
                continue

            name = raw["name"].strip()
            brand = (raw.get("brand") or "").strip() or None
            ean = (raw.get("ean") or "").strip() or None
            unit, unit_qty = parse_unit(raw.get("unit"))
            raw_ps = str(raw.get("pack_size") or "").strip()
            pack_size = int(raw_ps) if (raw_ps.isdigit() and unit == "piece") else (1 if (raw_ps and unit == "piece") else None)
            cat_info = cat_map.get(raw.get("category", "").strip().lower(), {"id": "cat_grocery", "restricted": False})
            category_id = cat_info["id"]
            is_restricted = cat_info["restricted"]

            price_val = raw.get("price_rupees")
            if not price_val and raw.get("price_paise"):
                try:
                    price_paise = int(float(raw.get("price_paise")))
                except Exception:
                    price_paise = rupees_to_paise(raw.get("price_paise", 0))
            else:
                price_paise = rupees_to_paise(price_val or raw.get("selling_price") or raw.get("price", 0))

            mrp_val = raw.get("mrp_rupees")
            if not mrp_val and raw.get("mrp_paise"):
                try:
                    mrp_paise = int(float(raw.get("mrp_paise")))
                except Exception:
                    mrp_paise = rupees_to_paise(raw.get("mrp_paise", 0))
            elif mrp_val:
                mrp_paise = rupees_to_paise(mrp_val)
            else:
                mrp_paise = price_paise

            cost_val = raw.get("cost_rupees")
            if not cost_val and raw.get("cost_paise"):
                try:
                    cost_paise = int(float(raw.get("cost_paise")))
                except Exception:
                    cost_paise = rupees_to_paise(raw.get("cost_paise", 0))
            elif cost_val:
                cost_paise = rupees_to_paise(cost_val)
            else:
                cost_paise = None

            stock_val = raw.get("stock") if raw.get("stock") is not None else raw.get("opening_stock")
            stock_qty = parse_stock(stock_val, unit)
            store_sku = (raw.get("store_sku") or "").strip()
            if store_sku and not validate_sku(store_sku):
                store_sku = None
            else:
                store_sku = store_sku or None

            tax_val = raw.get("tax_rate_percent") if raw.get("tax_rate_percent") is not None else (raw.get("tax_percent") or raw.get("tax") or 0)
            tax_rate_bps = parse_tax_rate_bps(tax_val)

            product_id = r["matched_product_id"]

            # If create_new or no product_id exists yet: insert master product
            if action == "create_new" or not product_id:
                product_id = new_id("prd")
                norm_key = normalize_product_key(brand, name, pack_size, unit)
                cur.execute(
                    """
                    INSERT INTO products (
                        id, ean, name, brand, category_id, unit, pack_size,
                        status, created_by_tenant_id, normalized_key, created_at, updated_at
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, 'pending_review', %s, %s, now(), now())
                    ON CONFLICT (id) DO UPDATE SET updated_at = now()
                    RETURNING id;
                    """,
                    (product_id, ean, name, brand, category_id, unit, pack_size, tenant_id, norm_key),
                )
                created_products_count += 1

            # Check if product is already in this store
            cur.execute(
                "SELECT listed, active FROM store_products WHERE store_id = %s AND product_id = %s;",
                (store_id, product_id),
            )
            existing_sp = cur.fetchone()
            is_new_to_store = (existing_sp is None)

            listed = not is_restricted if is_new_to_store else existing_sp["listed"]

            # Assign canonical tenant SKU (Spec 15 §B4)
            assigned_sku = assign_sku(conn, tenant_id, product_id, sku_override=store_sku)

            cur.execute(
                """
                INSERT INTO store_products (
                    tenant_id, store_id, product_id, store_sku, price_paise,
                    mrp_paise, cost_paise, tax_rate_bps, listed, active,
                    price_unit_qty, cost_unit_qty, created_at, updated_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, true, %s, %s, now(), now())
                ON CONFLICT (store_id, product_id) DO UPDATE SET
                    store_sku = COALESCE(EXCLUDED.store_sku, store_products.store_sku),
                    price_paise = EXCLUDED.price_paise,
                    mrp_paise = COALESCE(EXCLUDED.mrp_paise, store_products.mrp_paise),
                    cost_paise = COALESCE(EXCLUDED.cost_paise, store_products.cost_paise),
                    cost_unit_qty = CASE WHEN EXCLUDED.cost_paise IS NULL THEN store_products.cost_unit_qty
                                         ELSE EXCLUDED.cost_unit_qty END,
                    price_unit_qty = EXCLUDED.price_unit_qty,
                    tax_rate_bps = EXCLUDED.tax_rate_bps,
                    updated_at = now();
                """,
                (tenant_id, store_id, product_id, assigned_sku, price_paise, mrp_paise, cost_paise, tax_rate_bps, listed,
                 unit_qty, unit_qty),
            )

            # Check stock level from published view (inventory.v_stock_levels)
            cur.execute(
                "SELECT on_hand FROM inventory.v_stock_levels WHERE store_id = %s AND product_id = %s;",
                (store_id, product_id),
            )
            stock_level_row = cur.fetchone()

            if stock_level_row is None:
                opening_movements_count += 1
            else:
                if stock_qty != stock_level_row["on_hand"]:
                    count_adjustments_count += 1

            # Emit stock event for Inventory service ingestion (Spec 17 §4.3)
            if stock_qty > 0:
                emit(
                    conn,
                    "product",
                    product_id,
                    "catalog.import_committed",
                    {
                        "job_id": job_id,
                        "store_id": store_id,
                        "tenant_id": tenant_id,
                        "product_id": product_id,
                        "opening_stock": stock_qty,
                        "unit": unit,
                        "user_id": user_id,
                    },
                    schema=OUTBOX_SCHEMA,
                )

            # Emit catalog listing and store product updates
            emit(
                conn,
                "listing",
                f"{store_id}:{product_id}",
                "catalog.listing_updated",
                {
                    "store_id": store_id,
                    "tenant_id": tenant_id,
                    "product_id": product_id,
                    "price_paise": price_paise,
                    "listed": listed,
                },
                schema=OUTBOX_SCHEMA,
            )
            emit(
                conn,
                "store_product",
                f"{store_id}:{product_id}",
                "catalog.store_product.updated",
                {
                    "store_id": store_id,
                    "tenant_id": tenant_id,
                    "product_id": product_id,
                    "listed": listed,
                    "active": True,
                },
                schema=OUTBOX_SCHEMA,
            )
            emit(
                conn,
                "listing",
                f"{store_id}:{product_id}",
                "listing.changed",
                {"store_id": store_id, "tenant_id": tenant_id, "product_id": product_id},
                schema=OUTBOX_SCHEMA,
            )

        # Update job summary and mark committed
        commit_summary = {
            "created_products": created_products_count,
            "opening_movements": opening_movements_count,
            "count_adjustments": count_adjustments_count,
            "total_committed": len(rows),
        }
        cur.execute(
            """
            UPDATE import_jobs
            SET status = 'committed', summary = summary || %s::jsonb, updated_at = now()
            WHERE id = %s
            RETURNING *;
            """,
            (json.dumps(commit_summary), job_id),
        )
        committed_job = cur.fetchone()

    return dict(committed_job)
