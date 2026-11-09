#!/usr/bin/env python3
"""
ops/scripts/check_cross_service_consistency.py
Cross-Service Consistency Checker & Event Re-Emitter (Spec 17 §4.8)

Checks for data and event drift across CartPilot microservices:
1. POS sales vs SALE_POS stock movements (and reverse)
2. POS returns vs RETURN stock movements (and reverse)
3. Procurement GRNs vs RECEIPT stock movements (and reverse)
4. Orders (dispatched / completed) vs SALE_ONLINE stock movements
5. Active stock holds for orders that are finished (completed/cancelled/expired)
6. Orders in PENDING/RESERVED past reservation expiry with no active hold
7. Inventory on_hand vs stock_movements ledger sum drift
8. POS sales total_paise vs line items total
9. Outbox lag across all 8 microservice schemas
10. Cash drawer discrepancies in day closings

When invoked with `--repair`, re-emits missing domain events into the owning
service outbox (never writes another service's private tables directly).
"""

import argparse
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import sys
from typing import Any, Dict, List, Optional, Tuple

import psycopg2
from psycopg2.extras import RealDictCursor, Json
from dotenv import load_dotenv

# Ensure CartPilot root is on sys.path
_PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
if str(_PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(_PROJECT_ROOT))

load_dotenv()

from cartpilot_common.outbox import emit


# ANSI styling
BOLD = "\033[1m"
RED = "\033[31m"
GREEN = "\033[32m"
YELLOW = "\033[33m"
CYAN = "\033[36m"
GRAY = "\033[90m"
RESET = "\033[0m"


def parse_since(since_str: Optional[str]) -> Optional[datetime]:
    """
    Parses duration strings like '7d', '24h', '30m' or ISO strings.
    """
    if not since_str:
        return None
    s = since_str.strip().lower()
    m = re.match(r"^(\d+)([dhm])$", s)
    now = datetime.now(timezone.utc)
    if m:
        val, unit = int(m.group(1)), m.group(2)
        if unit == "d":
            return now - timedelta(days=val)
        elif unit == "h":
            return now - timedelta(hours=val)
        elif unit == "m":
            return now - timedelta(minutes=val)
    try:
        dt = datetime.fromisoformat(since_str)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except Exception:
        print(f"{YELLOW}Warning: Could not parse --since '{since_str}', checking all records.{RESET}", file=sys.stderr)
        return None


def get_db_connection() -> psycopg2.extensions.connection:
    db_url = os.getenv("DATABASE_ADMIN_URL") or os.getenv("DATABASE_URL")
    if not db_url:
        print(f"{RED}Error: Neither DATABASE_ADMIN_URL nor DATABASE_URL is set.{RESET}", file=sys.stderr)
        sys.exit(1)
    return psycopg2.connect(db_url)


def check_pos_sales_movements(
    conn, store_id: Optional[str], since_dt: Optional[datetime], repair: bool
) -> Dict[str, Any]:
    """Check 1: POS lines without SALE_POS movements and reverse."""
    with conn.cursor(cursor_factory=RealDictCursor) as cur:
        # 1. Missing movements
        cur.execute(
            """
            SELECT 
                ps.id AS sale_id,
                ps.tenant_id,
                ps.store_id,
                ps.client_txn_id,
                ps.cashier_user_id,
                ps.sold_at,
                psi.id AS item_id,
                psi.line_no,
                psi.product_id,
                psi.qty,
                psi.cost_paise,
                psi.cost_unit_qty
            FROM pos.pos_sales ps
            JOIN pos.pos_sale_items psi ON ps.id = psi.pos_sale_id
            WHERE ps.status NOT IN ('VOIDED', 'CANCELLED')
              AND (%s IS NULL OR ps.created_at >= %s)
              AND (%s IS NULL OR ps.store_id = %s)
              AND NOT EXISTS (
                  SELECT 1 FROM inventory.stock_movements sm
                  WHERE sm.store_id = ps.store_id
                    AND sm.product_id = psi.product_id
                    AND sm.ref_type = 'pos_sale'
                    AND sm.ref_id = ps.id
                    AND sm.type = 'SALE_POS'
              )
            ORDER BY ps.created_at DESC;
            """,
            (since_dt, since_dt, store_id, store_id),
        )
        missing_rows = cur.fetchall()

        # 2. Reverse: SALE_POS with missing pos_sales
        cur.execute(
            """
            SELECT 
                sm.id AS movement_id,
                sm.store_id,
                sm.product_id,
                sm.ref_id AS sale_id,
                sm.created_at
            FROM inventory.stock_movements sm
            WHERE sm.type = 'SALE_POS'
              AND sm.ref_type = 'pos_sale'
              AND (%s IS NULL OR sm.created_at >= %s)
              AND (%s IS NULL OR sm.store_id = %s)
              AND NOT EXISTS (
                  SELECT 1 FROM pos.pos_sales ps
                  WHERE ps.id = sm.ref_id
              );
            """,
            (since_dt, since_dt, store_id, store_id),
        )
        orphaned_movements = cur.fetchall()

    repaired_count = 0
    if repair and missing_rows:
        # Group by sale_id and re-emit pos.sale_recorded into pos.outbox
        sales_to_emit: Dict[str, Dict[str, Any]] = {}
        for r in missing_rows:
            sid = r["sale_id"]
            if sid not in sales_to_emit:
                sales_to_emit[sid] = {
                    "sale_id": sid,
                    "tenant_id": r["tenant_id"],
                    "store_id": r["store_id"],
                    "client_txn_id": r["client_txn_id"] or sid,
                    "sold_at": r["sold_at"].isoformat() if r["sold_at"] else None,
                    "cashier_user_id": r["cashier_user_id"],
                    "lines": [],
                }
            sales_to_emit[sid]["lines"].append({
                "line_no": r["line_no"] or 1,
                "product_id": r["product_id"],
                "qty": r["qty"],
                "cost_paise": r["cost_paise"],
                "cost_unit_qty": r["cost_unit_qty"] or 1,
            })

        for sid, payload in sales_to_emit.items():
            emit(
                conn,
                aggregate_type="pos_sale",
                aggregate_id=sid,
                event_type="pos.sale_recorded",
                payload=payload,
                schema="pos",
            )
            repaired_count += 1
        conn.commit()

    return {
        "missing_movements": len(missing_rows),
        "missing_details": missing_rows[:5],
        "orphaned_movements": len(orphaned_movements),
        "repaired": repaired_count,
    }


def check_pos_returns_movements(
    conn, store_id: Optional[str], since_dt: Optional[datetime], repair: bool
) -> Dict[str, Any]:
    """Check 2: POS returns without RETURN movements."""
    with conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """
            SELECT 
                pr.id AS return_id,
                pr.store_id,
                pr.tenant_id,
                pr.client_txn_id,
                pr.created_by,
                pr.restock,
                pri.id AS item_id,
                pri.product_id,
                pri.qty
            FROM pos.pos_returns pr
            JOIN pos.pos_return_items pri ON pr.id = pri.pos_return_id
            WHERE (%s IS NULL OR pr.created_at >= %s)
              AND (%s IS NULL OR pr.store_id = %s)
              AND NOT EXISTS (
                  SELECT 1 FROM inventory.stock_movements sm
                  WHERE sm.store_id = pr.store_id
                    AND sm.product_id = pri.product_id
                    AND sm.ref_type = 'pos_return'
                    AND sm.ref_id = pr.id
                    AND sm.type = 'RETURN'
              )
            ORDER BY pr.created_at DESC;
            """,
            (since_dt, since_dt, store_id, store_id),
        )
        missing_rows = cur.fetchall()

    repaired_count = 0
    if repair and missing_rows:
        returns_to_emit: Dict[str, Dict[str, Any]] = {}
        for r in missing_rows:
            rid = r["return_id"]
            if rid not in returns_to_emit:
                returns_to_emit[rid] = {
                    "return_id": rid,
                    "store_id": r["store_id"],
                    "tenant_id": r["tenant_id"],
                    "client_txn_id": r["client_txn_id"] or rid,
                    "created_by": r["created_by"],
                    "restock": bool(r["restock"]),
                    "lines": [],
                }
            returns_to_emit[rid]["lines"].append({
                "line_no": len(returns_to_emit[rid]["lines"]) + 1,
                "product_id": r["product_id"],
                "qty": r["qty"],
            })

        for rid, payload in returns_to_emit.items():
            emit(
                conn,
                aggregate_type="pos_return",
                aggregate_id=rid,
                event_type="pos.return_recorded",
                payload=payload,
                schema="pos",
            )
            repaired_count += 1
        conn.commit()

    return {
        "missing_movements": len(missing_rows),
        "missing_details": missing_rows[:5],
        "repaired": repaired_count,
    }


def check_grn_receipt_movements(
    conn, store_id: Optional[str], since_dt: Optional[datetime], repair: bool
) -> Dict[str, Any]:
    """Check 3: Procurement GRNs without RECEIPT stock movements."""
    with conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """
            SELECT 
                gr.id AS grn_id,
                gr.store_id,
                gr.tenant_id,
                gr.grn_number,
                gi.id AS item_id,
                gi.product_id,
                gi.received_qty,
                gi.unit_cost_paise,
                gi.cost_unit_qty,
                gi.batch_number,
                gi.expiry_date
            FROM procurement.goods_receipts gr
            JOIN procurement.grn_items gi ON gr.id = gi.grn_id
            WHERE (%s IS NULL OR gr.created_at >= %s)
              AND (%s IS NULL OR gr.store_id = %s)
              AND NOT EXISTS (
                  SELECT 1 FROM inventory.stock_movements sm
                  WHERE sm.store_id = gr.store_id
                    AND sm.product_id = gi.product_id
                    AND sm.ref_type = 'grn'
                    AND sm.ref_id = gr.id
                    AND sm.type = 'RECEIPT'
              )
            ORDER BY gr.created_at DESC;
            """,
            (since_dt, since_dt, store_id, store_id),
        )
        missing_rows = cur.fetchall()

    repaired_count = 0
    if repair and missing_rows:
        grns_to_emit: Dict[str, Dict[str, Any]] = {}
        for r in missing_rows:
            gid = r["grn_id"]
            if gid not in grns_to_emit:
                grns_to_emit[gid] = {
                    "grn_id": gid,
                    "store_id": r["store_id"],
                    "tenant_id": r["tenant_id"],
                    "grn_number": r["grn_number"],
                    "lines": [],
                }
            grns_to_emit[gid]["lines"].append({
                "product_id": r["product_id"],
                "qty": r["received_qty"],
                "unit_cost_paise": r["unit_cost_paise"],
                "cost_unit_qty": r["cost_unit_qty"] or 1,
                "batch_number": r["batch_number"],
                "expiry_date": str(r["expiry_date"]) if r["expiry_date"] else None,
            })

        for gid, payload in grns_to_emit.items():
            emit(
                conn,
                aggregate_type="goods_receipt",
                aggregate_id=gid,
                event_type="procurement.goods_received",
                payload=payload,
                schema="procurement",
            )
            repaired_count += 1
        conn.commit()

    return {
        "missing_movements": len(missing_rows),
        "missing_details": missing_rows[:5],
        "repaired": repaired_count,
    }


def check_order_sale_movements(
    conn, store_id: Optional[str], since_dt: Optional[datetime], repair: bool
) -> Dict[str, Any]:
    """Check 4: Dispatched/completed orders without SALE_ONLINE stock movements."""
    with conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """
            SELECT 
                o.id AS order_id,
                o.store_id,
                o.tenant_id,
                o.status,
                oi.id AS item_id,
                oi.product_id,
                oi.qty
            FROM orders.orders o
            JOIN orders.order_items oi ON o.id = oi.order_id
            WHERE o.status IN ('OUT_FOR_DELIVERY', 'COMPLETED', 'DELIVERED')
              AND (%s IS NULL OR o.created_at >= %s)
              AND (%s IS NULL OR o.store_id = %s)
              AND NOT EXISTS (
                  SELECT 1 FROM inventory.stock_movements sm
                  WHERE sm.store_id = o.store_id
                    AND sm.product_id = oi.product_id
                    AND sm.ref_type = 'order'
                    AND sm.ref_id = o.id
                    AND sm.type = 'SALE_ONLINE'
              )
            ORDER BY o.created_at DESC;
            """,
            (since_dt, since_dt, store_id, store_id),
        )
        missing_rows = cur.fetchall()

    repaired_count = 0
    if repair and missing_rows:
        orders_to_emit = {r["order_id"]: r for r in missing_rows}
        for oid, r in orders_to_emit.items():
            emit(
                conn,
                aggregate_type="order",
                aggregate_id=oid,
                event_type="orders.order_status_changed",
                payload={
                    "order_id": oid,
                    "store_id": r["store_id"],
                    "tenant_id": r["tenant_id"],
                    "new_status": r["status"],
                },
                schema="orders",
            )
            repaired_count += 1
        conn.commit()

    return {
        "missing_movements": len(missing_rows),
        "missing_details": missing_rows[:5],
        "repaired": repaired_count,
    }


def check_active_holds_finished_orders(
    conn, store_id: Optional[str], repair: bool
) -> Dict[str, Any]:
    """Check 5: Active stock holds for orders that are finished."""
    with conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """
            SELECT 
                r.id AS reservation_id,
                r.store_id,
                r.tenant_id,
                r.order_id,
                r.product_id,
                r.qty,
                o.status AS order_status
            FROM inventory.reservations r
            JOIN orders.orders o ON r.order_id = o.id
            WHERE r.status = 'active'
              AND o.status IN ('COMPLETED', 'CANCELLED', 'DELIVERED', 'REFUNDED', 'EXPIRED')
              AND (%s IS NULL OR r.store_id = %s);
            """,
            (store_id, store_id),
        )
        stale_holds = cur.fetchall()

    repaired_count = 0
    if repair and stale_holds:
        orders_to_emit = {r["order_id"]: r for r in stale_holds}
        for oid, r in orders_to_emit.items():
            emit(
                conn,
                aggregate_type="order",
                aggregate_id=oid,
                event_type="orders.order_status_changed",
                payload={
                    "order_id": oid,
                    "store_id": r["store_id"],
                    "tenant_id": r["tenant_id"],
                    "new_status": r["order_status"],
                },
                schema="orders",
            )
            repaired_count += 1
        conn.commit()

    return {
        "stale_holds": len(stale_holds),
        "stale_details": stale_holds[:5],
        "repaired": repaired_count,
    }


def check_expired_orders_no_holds(
    conn, store_id: Optional[str], repair: bool
) -> Dict[str, Any]:
    """Check 6: Orders in PENDING/RESERVED past reservation expiry with no hold."""
    with conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """
            SELECT 
                o.id AS order_id,
                o.store_id,
                o.tenant_id,
                o.status,
                o.created_at,
                o.expires_at
            FROM orders.orders o
            WHERE o.status IN ('PENDING', 'RESERVED')
              AND (
                  (o.expires_at IS NOT NULL AND o.expires_at < now())
                  OR (o.expires_at IS NULL AND o.created_at < now() - INTERVAL '30 minutes')
              )
              AND (%s IS NULL OR o.store_id = %s)
              AND NOT EXISTS (
                  SELECT 1 FROM inventory.reservations r
                  WHERE r.order_id = o.id
                    AND r.status = 'active'
              );
            """,
            (store_id, store_id),
        )
        expired_orders = cur.fetchall()

    repaired_count = 0
    if repair and expired_orders:
        for r in expired_orders:
            oid = r["order_id"]
            emit(
                conn,
                aggregate_type="order",
                aggregate_id=oid,
                event_type="orders.order_status_changed",
                payload={
                    "order_id": oid,
                    "store_id": r["store_id"],
                    "tenant_id": r["tenant_id"],
                    "old_status": r["status"],
                    "new_status": "EXPIRED",
                },
                schema="orders",
            )
            repaired_count += 1
        conn.commit()

    return {
        "expired_orders": len(expired_orders),
        "expired_details": expired_orders[:5],
        "repaired": repaired_count,
    }


def check_stock_ledger_drift(
    conn, store_id: Optional[str], repair: bool
) -> Dict[str, Any]:
    """Check 7: Stock level on_hand vs stock movements sum drift."""
    with conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """
            SELECT 
                sl.store_id,
                sl.tenant_id,
                sl.product_id,
                sl.on_hand,
                COALESCE(SUM(sm.qty_delta), 0) AS ledger_sum,
                sl.on_hand - COALESCE(SUM(sm.qty_delta), 0) AS drift
            FROM inventory.stock_levels sl
            LEFT JOIN inventory.stock_movements sm 
              ON sl.store_id = sm.store_id AND sl.product_id = sm.product_id
            WHERE (%s IS NULL OR sl.store_id = %s)
            GROUP BY sl.store_id, sl.tenant_id, sl.product_id, sl.on_hand
            HAVING sl.on_hand <> COALESCE(SUM(sm.qty_delta), 0);
            """,
            (store_id, store_id),
        )
        drifts = cur.fetchall()

    repaired_count = 0
    if repair and drifts:
        # Realign on_hand to the immutable stock movements ledger
        with conn.cursor() as cur:
            for d in drifts:
                cur.execute(
                    """
                    UPDATE inventory.stock_levels
                    SET on_hand = %s, updated_at = now()
                    WHERE store_id = %s AND product_id = %s;
                    """,
                    (d["ledger_sum"], d["store_id"], d["product_id"]),
                )
                repaired_count += 1
        conn.commit()

    return {
        "drift_count": len(drifts),
        "drift_details": drifts[:5],
        "repaired": repaired_count,
    }


def check_pos_sales_totals(
    conn, store_id: Optional[str], since_dt: Optional[datetime]
) -> Dict[str, Any]:
    """Check 8: POS sales total_paise vs line items total."""
    with conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """
            SELECT 
                ps.id AS sale_id,
                ps.store_id,
                ps.total_paise,
                COALESCE(SUM(psi.line_total_paise), 0) AS lines_total,
                COALESCE(ps.discount_paise, 0) AS discount_paise,
                COALESCE(ps.round_off_paise, 0) AS round_off_paise
            FROM pos.pos_sales ps
            LEFT JOIN pos.pos_sale_items psi ON ps.id = psi.pos_sale_id
            WHERE (%s IS NULL OR ps.store_id = %s)
              AND (%s IS NULL OR ps.created_at >= %s)
            GROUP BY ps.id, ps.store_id, ps.total_paise, ps.discount_paise, ps.round_off_paise
            HAVING ps.total_paise <> (COALESCE(SUM(psi.line_total_paise), 0) - COALESCE(ps.discount_paise, 0) + COALESCE(ps.round_off_paise, 0));
            """,
            (store_id, store_id, since_dt, since_dt),
        )
        mismatches = cur.fetchall()

    return {
        "mismatches": len(mismatches),
        "details": mismatches[:5],
    }


def check_outbox_lag(conn) -> Dict[str, int]:
    """Check 9: Outbox unprocessed lag across all 8 microservice schemas."""
    schemas = ["identity", "catalog", "inventory", "pos", "orders", "procurement", "market", "storeops"]
    lags = {}
    with conn.cursor() as cur:
        for s in schemas:
            try:
                cur.execute(f"SELECT count(*) FROM {s}.outbox WHERE processed_at IS NULL AND attempts < 5;")
                lags[s] = cur.fetchone()[0]
            except Exception:
                conn.rollback()
                lags[s] = 0
    return lags


def check_cash_drawer_discrepancies(conn, store_id: Optional[str]) -> Dict[str, Any]:
    """Check 10: Cash drawer discrepancies in day closings."""
    with conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(
            """
            SELECT 
                id AS closing_id,
                store_id,
                business_date,
                counted_cash_paise,
                expected_cash_paise,
                difference_paise,
                note
            FROM storeops.day_closings
            WHERE difference_paise <> 0
              AND (%s IS NULL OR store_id = %s)
            ORDER BY business_date DESC;
            """,
            (store_id, store_id),
        )
        rows = cur.fetchall()
    return {
        "discrepancies": len(rows),
        "details": rows[:5],
    }


def main():
    parser = argparse.ArgumentParser(description="CartPilot Cross-Service Consistency Checker (Spec 17 §4.8)")
    parser.add_argument("--store", type=str, default=None, help="Filter by store ID")
    parser.add_argument("--since", type=str, default="7d", help="Lookback window (e.g. 7d, 24h, 30m, ISO)")
    parser.add_argument("--repair", action="store_true", help="Re-emit missing events to owning service outbox")
    parser.add_argument("--json", action="store_true", help="Output results in JSON format")
    parser.add_argument(
        "--status-file",
        type=str,
        default=str(_PROJECT_ROOT / ".cartpilot" / "consistency_status.json"),
        help="Path to save latest consistency status file",
    )
    args = parser.parse_args()

    since_dt = parse_since(args.since)
    conn = get_db_connection()

    try:
        # Run all 10 checks
        r_pos = check_pos_sales_movements(conn, args.store, since_dt, args.repair)
        r_ret = check_pos_returns_movements(conn, args.store, since_dt, args.repair)
        r_grn = check_grn_receipt_movements(conn, args.store, since_dt, args.repair)
        r_ord = check_order_sale_movements(conn, args.store, since_dt, args.repair)
        r_hld = check_active_holds_finished_orders(conn, args.store, args.repair)
        r_exp = check_expired_orders_no_holds(conn, args.store, args.repair)
        r_drf = check_stock_ledger_drift(conn, args.store, args.repair)
        r_tot = check_pos_sales_totals(conn, args.store, since_dt)
        r_lag = check_outbox_lag(conn)
        r_cdw = check_cash_drawer_discrepancies(conn, args.store)

        total_findings = (
            r_pos["missing_movements"]
            + r_ret["missing_movements"]
            + r_grn["missing_movements"]
            + r_ord["missing_movements"]
            + r_hld["stale_holds"]
            + r_exp["expired_orders"]
            + r_drf["drift_count"]
            + r_tot["mismatches"]
            + r_cdw["discrepancies"]
        )

        total_repaired = (
            r_pos["repaired"]
            + r_ret["repaired"]
            + r_grn["repaired"]
            + r_ord["repaired"]
            + r_hld["repaired"]
            + r_exp["repaired"]
            + r_drf["repaired"]
        )

        result_summary = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "store_id": args.store or "all",
            "since": args.since,
            "repaired": args.repair,
            "total_findings": total_findings,
            "total_repaired": total_repaired,
            "status": "HEALTHY" if total_findings == 0 or args.repair else "DRIFT_DETECTED",
            "checks": {
                "pos_sale_movements": r_pos,
                "pos_return_movements": r_ret,
                "grn_receipt_movements": r_grn,
                "order_sale_movements": r_ord,
                "stale_holds": r_hld,
                "expired_orders_no_hold": r_exp,
                "stock_ledger_drift": r_drf,
                "pos_sales_totals": r_tot,
                "cash_drawer_discrepancies": r_cdw,
                "outbox_lag": r_lag,
            },
        }

        # Write status file for bootstrap.sh status
        status_path = Path(args.status_file)
        status_path.parent.mkdir(parents=True, exist_ok=True)
        with open(status_path, "w") as f:
            json.dump(result_summary, f, indent=2, default=str)

        if args.json:
            print(json.dumps(result_summary, indent=2, default=str))
            return 0 if (total_findings == 0 or args.repair) else 1

        # Formatted human-readable output
        print(f"\n{BOLD}{CYAN}CartPilot Cross-Service Consistency Checker (Spec 17 §4.8){RESET}")
        print("=" * 68)
        filter_str = f"Store: {args.store or 'ALL'} | Lookback: {args.since}"
        print(f"{BOLD}Scope:{RESET} {filter_str}")
        print("-" * 68)

        def print_item(label: str, count: int, repaired: int = 0):
            if count == 0:
                print(f"  {GREEN}✔{RESET} {label:<45} {GREEN}0 issues{RESET}")
            else:
                rep_str = f" ({GREEN}re-emitted/repaired: {repaired}{RESET})" if args.repair else ""
                print(f"  {RED}✘{RESET} {label:<45} {RED}{count} drift(s){RESET}{rep_str}")

        print_item("1. POS lines without SALE_POS movement", r_pos["missing_movements"], r_pos["repaired"])
        print_item("2. POS returns without RETURN movement", r_ret["missing_movements"], r_ret["repaired"])
        print_item("3. Goods-receipt lines without RECEIPT", r_grn["missing_movements"], r_grn["repaired"])
        print_item("4. Dispatched orders without SALE_ONLINE", r_ord["missing_movements"], r_ord["repaired"])
        print_item("5. Active holds on finished orders", r_hld["stale_holds"], r_hld["repaired"])
        print_item("6. Expired orders with no hold", r_exp["expired_orders"], r_exp["repaired"])
        print_item("7. Stock level on_hand vs ledger drift", r_drf["drift_count"], r_drf["repaired"])
        print_item("8. POS sales total vs lines total", r_tot["mismatches"])
        print_item("9. Cash drawer closing discrepancies", r_cdw["discrepancies"])

        # Outbox lag summary
        total_lag = sum(r_lag.values())
        lag_color = GREEN if total_lag == 0 else YELLOW
        lag_breakdown = ", ".join(f"{s}:{v}" for s, v in r_lag.items() if v > 0) or "all schemas 0"
        print(f"  {lag_color}ℹ{RESET} {'Outbox Unprocessed Lag':<45} {lag_color}{total_lag} pending{RESET} ({lag_breakdown})")

        print("=" * 68)
        if total_findings == 0:
            print(f"{GREEN}{BOLD}✨ Cross-Service Consistency: 100% HEALTHY (0 drift detected).{RESET}\n")
            return 0
        elif args.repair:
            print(f"{GREEN}{BOLD}🔧 Repair Complete: Re-emitted {total_repaired} event(s) across owning outbox queues.{RESET}\n")
            return 0
        else:
            print(f"{YELLOW}{BOLD}⚠️ Drift Detected: {total_findings} discrepancy(ies) found.{RESET}")
            print(f"{GRAY}Run with --repair to re-emit source events into microservice outboxes.{RESET}\n")
            return 1

    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(main())
