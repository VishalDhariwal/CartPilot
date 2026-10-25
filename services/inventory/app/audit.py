"""
Inventory SHA-256 Hash Chain & Audit Engine (Spec 17 Track C1)
Manages immutable hash chains on stock_movements via store_chain_heads.
"""

import hashlib
import json
from typing import Any, Dict, Optional, Tuple

GENESIS_HASH = "0" * 64


def canonical_json(data: Dict[str, Any]) -> str:
    """Format a dictionary into canonical, deterministic JSON without whitespace."""
    return json.dumps(data, sort_keys=True, separators=(",", ":"), default=str)


def compute_movement_hash(prev_hash: str, movement_data: Dict[str, Any]) -> str:
    """
    Computes deterministic SHA-256 hash chaining:
    sha256(prev_hash + canonical_json(movement_fields))
    """
    payload_str = prev_hash + canonical_json(movement_data)
    return hashlib.sha256(payload_str.encode("utf-8")).hexdigest()


def get_and_lock_chain_head(conn, tenant_id: str, store_id: str) -> str:
    """
    Selects and locks the store_chain_heads row FOR UPDATE in inventory schema.
    Initializes a genesis chain head if it does not yet exist.
    Returns the prev_hash to use for the next movement.
    """
    with conn.cursor() as cur:
        # First ensure row exists
        cur.execute(
            """
            INSERT INTO store_chain_heads (store_id, tenant_id, last_hash, last_movement_id)
            VALUES (%s, %s, %s, NULL)
            ON CONFLICT (store_id) DO NOTHING;
            """,
            (store_id, tenant_id, GENESIS_HASH),
        )
        # Lock and retrieve latest hash
        cur.execute(
            """
            SELECT last_hash FROM store_chain_heads
            WHERE store_id = %s
            FOR UPDATE;
            """,
            (store_id,),
        )
        row = cur.fetchone()
        return row["last_hash"] if isinstance(row, dict) else row[0]


def update_chain_head(conn, store_id: str, new_hash: str, movement_id: str) -> None:
    """Updates the chain head with the newly appended movement hash."""
    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE store_chain_heads
            SET last_hash = %s, last_movement_id = %s, updated_at = now()
            WHERE store_id = %s;
            """,
            (new_hash, movement_id, store_id),
        )


def verify_store_movement_chain(movements: list) -> Tuple[bool, Optional[str]]:
    """
    Verifies that a chronological list of movements for a store forms an unbroken SHA-256 chain.
    Returns (True, None) if valid, or (False, error_reason) if broken.
    """
    expected_prev = GENESIS_HASH
    for idx, mov in enumerate(movements):
        actual_prev = mov["prev_hash"]
        actual_hash = mov["hash"]
        if actual_prev != expected_prev:
            return False, f"Broken chain at index {idx} (id={mov.get('id')}): expected prev_hash {expected_prev}, got {actual_prev}"

        canonical_fields = {
            "id": mov["id"],
            "tenant_id": mov["tenant_id"],
            "store_id": mov["store_id"],
            "product_id": mov["product_id"],
            "qty_delta": mov["qty_delta"],
            "type": mov["type"],
            "batch_id": mov.get("batch_id"),
            "unit_cost_paise": mov.get("unit_cost_paise"),
            "ref_type": mov.get("ref_type"),
            "ref_id": mov.get("ref_id"),
            "reason": mov.get("reason"),
            "actor_type": mov.get("actor_type"),
            "actor_id": mov.get("actor_id"),
            "idempotency_key": mov["idempotency_key"],
        }
        recomputed = compute_movement_hash(actual_prev, canonical_fields)
        if recomputed != actual_hash:
            return False, f"Hash mismatch at index {idx} (id={mov.get('id')}): expected {recomputed}, recorded {actual_hash}"

        expected_prev = actual_hash

    return True, None
