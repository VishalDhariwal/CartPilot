from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
import psycopg2.extras

from cartpilot_common.audit import verify_store_movement_chain
from cartpilot_common.ids import new_id
from cartpilot_common.outbox import emit


def run_store_reconciliation(
    conn,
    *,
    tenant_id: str,
    store_id: str,
) -> Dict[str, Any]:
    """
    Executes authoritative reconciliation for a store:
    - I1: Validates on_hand == SUM(qty_delta) for every product
    - I2: Validates reserved == SUM(active reservations) for every product
    - I8: Validates the unbroken SHA-256 hash chain of stock movements
    Persists result into reconciliation_runs.
    Emits inventory.mismatch on discrepancies.
    NEVER auto-fixes.
    """
    started_at = datetime.now(timezone.utc)
    mismatches: List[Dict[str, Any]] = []

    with conn.cursor() as cur:
        # -------------------------------------------------------------------
        # 1. Invariant I1: on_hand == SUM(qty_delta)
        # -------------------------------------------------------------------
        cur.execute(
            """
            SELECT
                sl.product_id,
                sl.on_hand,
                COALESCE(SUM(sm.qty_delta), 0) AS expected_on_hand
            FROM stock_levels sl
            LEFT JOIN stock_movements sm
                ON sm.store_id = sl.store_id AND sm.product_id = sl.product_id
            WHERE sl.store_id = %s
            GROUP BY sl.product_id, sl.on_hand;
            """,
            (store_id,),
        )
        for row in cur.fetchall():
            if row["on_hand"] != row["expected_on_hand"]:
                mismatches.append({
                    "invariant": "I1",
                    "product_id": row["product_id"],
                    "field": "on_hand",
                    "actual": row["on_hand"],
                    "expected": row["expected_on_hand"],
                    "discrepancy": row["on_hand"] - row["expected_on_hand"],
                })

        # -------------------------------------------------------------------
        # 2. Invariant I2: reserved == SUM(active reservations)
        # -------------------------------------------------------------------
        cur.execute(
            """
            SELECT
                sl.product_id,
                sl.reserved,
                COALESCE(SUM(r.qty), 0) AS expected_reserved
            FROM stock_levels sl
            LEFT JOIN reservations r
                ON r.store_id = sl.store_id AND r.product_id = sl.product_id AND r.status = 'active'
            WHERE sl.store_id = %s
            GROUP BY sl.product_id, sl.reserved;
            """,
            (store_id,),
        )
        for row in cur.fetchall():
            if row["reserved"] != row["expected_reserved"]:
                mismatches.append({
                    "invariant": "I2",
                    "product_id": row["product_id"],
                    "field": "reserved",
                    "actual": row["reserved"],
                    "expected": row["expected_reserved"],
                    "discrepancy": row["reserved"] - row["expected_reserved"],
                })

        # -------------------------------------------------------------------
        # 3. Invariant I8: Unbroken SHA-256 hash chain verification
        # -------------------------------------------------------------------
        cur.execute(
            """
            SELECT id, tenant_id, store_id, product_id, qty_delta, type, batch_id,
                   unit_cost_paise, ref_type, ref_id, reason, actor_type, actor_id,
                   idempotency_key, prev_hash, hash, created_at
            FROM stock_movements
            WHERE store_id = %s
            ORDER BY created_at ASC, id ASC;
            """,
            (store_id,),
        )
        movements = [dict(r) for r in cur.fetchall()]
        chain_ok, chain_err = verify_store_movement_chain(movements)
        if not chain_ok:
            mismatches.append({
                "invariant": "I8",
                "error": "hash_chain_verification_failed",
                "reason": chain_err,
            })

        # -------------------------------------------------------------------
        # 4. Save reconciliation run record
        # -------------------------------------------------------------------
        finished_at = datetime.now(timezone.utc)
        ok = (len(mismatches) == 0)
        run_id = new_id("rec")

        cur.execute(
            """
            INSERT INTO reconciliation_runs (
                id, tenant_id, store_id, started_at, finished_at, ok, mismatches
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            RETURNING *;
            """,
            (run_id, tenant_id, store_id, started_at, finished_at, ok, psycopg2.extras.Json(mismatches)),
        )
        run_record = cur.fetchone()

        if not ok:
            emit(
                conn,
                "reconciliation",
                f"{store_id}:{run_id}",
                "inventory.mismatch",
                {
                    "store_id": store_id,
                    "tenant_id": tenant_id,
                    "run_id": run_id,
                    "mismatches": mismatches,
                },
            )

        return dict(run_record)
