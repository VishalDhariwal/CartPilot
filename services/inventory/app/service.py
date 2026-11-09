"""
services.inventory.app.service
The Sovereign & Sole Writer of Stock (Spec 17 §2.1, §4.1, Track C1)

Owns and enforces:
- I1: stock_levels.on_hand == SUM(stock_movements.qty_delta)
- I4: on_hand may only go negative if allow_negative=True (POS/counts)
- I5: Idempotency per (store_id, idempotency_key)
- I8: Append-only SHA-256 hash chained stock_movements
- Zero cross-schema SQL joins during reservation: uses local mirror inventory.sellable_rules
"""

import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

from cartpilot_common.availability import LOOSE_UNITS, effective_buffer, normalize_pack_options
from cartpilot_common.outbox import emit
from cartpilot_common.errors import InsufficientStockError, NotFoundError, ConflictError
from cartpilot_common.ids import new_id
from services.inventory.app.audit import (
    compute_movement_hash,
    get_and_lock_chain_head,
    update_chain_head,
)

logger = logging.getLogger("cartpilot.inventory.service")


def record_movement(
    conn,
    *,
    tenant_id: str,
    store_id: str,
    product_id: str,
    qty_delta: int,
    type: str,
    idempotency_key: str,
    actor_type: str,
    actor_id: Optional[str] = None,
    ref_type: Optional[str] = None,
    ref_id: Optional[str] = None,
    reason: Optional[str] = None,
    unit_cost_paise: Optional[int] = None,
    batch_id: Optional[str] = None,
    allow_negative: bool = False,
    created_at: Optional[datetime] = None,
    occurred_at: Optional[datetime] = None,
    cost_unit_qty: int = 1,
) -> Dict[str, Any]:
    """
    The canonical writer for stock movements and on_hand updates.
    Enforces:
    - I1: stock_levels.on_hand == SUM(stock_movements.qty_delta)
    - I4: on_hand may only go negative if allow_negative=True (POS/counts)
    - I5: Idempotency per (store_id, idempotency_key)
    - I8: Append-only hash chained movements
    """
    if qty_delta == 0:
        raise ValueError("qty_delta cannot be zero in stock_movements")

    with conn.cursor() as cur:
        # Step 1: Idempotency check before modifying stock levels
        cur.execute(
            """
            SELECT * FROM stock_movements
            WHERE store_id = %s AND idempotency_key = %s;
            """,
            (store_id, idempotency_key),
        )
        existing = cur.fetchone()
        if existing:
            return dict(existing)

        # Step 2: Lock or create the stock row
        cur.execute(
            """
            INSERT INTO stock_levels (tenant_id, store_id, product_id, on_hand, reserved, version, updated_at)
            VALUES (%s, %s, %s, 0, 0, 0, now())
            ON CONFLICT (store_id, product_id) DO NOTHING;
            """,
            (tenant_id, store_id, product_id),
        )

        cur.execute(
            """
            SELECT on_hand, reserved, version FROM stock_levels
            WHERE store_id = %s AND product_id = %s
            FOR UPDATE;
            """,
            (store_id, product_id),
        )
        stock_row = cur.fetchone()
        current_on_hand = stock_row["on_hand"]
        new_on_hand = current_on_hand + qty_delta

        # Step 3: Validate negative on_hand rule (I4)
        if new_on_hand < 0 and not allow_negative:
            raise InsufficientStockError(
                message=f"Insufficient on-hand stock for product {product_id}. Available: {current_on_hand}, Requested delta: {qty_delta}",
                unavailable=[product_id],
            )

        if new_on_hand < 0 and allow_negative:
            emit(
                conn,
                "stock",
                f"{store_id}:{product_id}",
                "stock.negative",
                {
                    "store_id": store_id,
                    "tenant_id": tenant_id,
                    "product_id": product_id,
                    "on_hand": new_on_hand,
                    "delta": qty_delta,
                    "type": type,
                },
                schema="inventory",
            )

        # Step 4: Compute hash chain using store_chain_heads
        prev_hash = get_and_lock_chain_head(conn, tenant_id, store_id)
        movement_id = new_id("mov")

        canonical_payload = {
            "id": movement_id,
            "tenant_id": tenant_id,
            "store_id": store_id,
            "product_id": product_id,
            "qty_delta": qty_delta,
            "type": type,
            "batch_id": batch_id,
            "unit_cost_paise": unit_cost_paise,
            "ref_type": ref_type,
            "ref_id": ref_id,
            "reason": reason,
            "actor_type": actor_type,
            "actor_id": actor_id,
            "idempotency_key": idempotency_key,
        }
        computed_hash = compute_movement_hash(prev_hash, canonical_payload)

        effective_created_at = created_at if created_at is not None else datetime.now(timezone.utc)

        # Step 5: Insert movement & update stock_levels and chain head
        cur.execute(
            """
            INSERT INTO stock_movements (
                id, tenant_id, store_id, product_id, qty_delta, type,
                batch_id, unit_cost_paise, ref_type, ref_id, reason,
                actor_type, actor_id, idempotency_key, prev_hash, hash, created_at,
                occurred_at, cost_unit_qty
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING *;
            """,
            (
                movement_id,
                tenant_id,
                store_id,
                product_id,
                qty_delta,
                type,
                batch_id,
                unit_cost_paise,
                ref_type,
                ref_id,
                reason,
                actor_type,
                actor_id,
                idempotency_key,
                prev_hash,
                computed_hash,
                effective_created_at,
                occurred_at or effective_created_at,
                max(1, int(cost_unit_qty or 1)),
            ),
        )
        movement = cur.fetchone()

        update_chain_head(conn, store_id, computed_hash, movement_id)

        cur.execute(
            """
            UPDATE stock_levels
            SET on_hand = %s, version = version + 1, updated_at = now()
            WHERE store_id = %s AND product_id = %s;
            """,
            (new_on_hand, store_id, product_id),
        )

        # Step 6: Emit outbox events (Spec 17 §4.3)
        reserved_qty = stock_row.get("reserved", 0) if stock_row else 0
        avail_qty = max(0, new_on_hand - reserved_qty)
        state_str = "in_stock" if avail_qty > 0 else "out_of_stock"

        emit(
            conn,
            "stock",
            f"{store_id}:{product_id}",
            "stock.changed",
            {
                "store_id": store_id,
                "tenant_id": tenant_id,
                "product_id": product_id,
                "on_hand": new_on_hand,
            },
            schema="inventory",
        )
        emit(
            conn,
            "inventory",
            f"{store_id}:{product_id}",
            "inventory.availability_changed",
            {
                "store_id": store_id,
                "tenant_id": tenant_id,
                "product_id": product_id,
                "on_hand": new_on_hand,
                "reserved": reserved_qty,
                "available_qty": avail_qty,
                "state": state_str,
            },
            schema="inventory",
        )

        return dict(movement)


def reserve_items(
    conn,
    *,
    tenant_id: Optional[str] = None,
    store_id: str,
    order_id: str,
    items: List[Any],
    ttl: Optional[timedelta] = None,
    ttl_minutes: Optional[int] = None,
    hold_until: Optional[datetime] = None,
) -> List[Dict[str, Any]]:
    """
    Atomic all-or-nothing stock reservation protocol (Spec 17 §4.1).
    1. Idempotency: If order_id already has active reservations, return them immediately.
    2. Sorts items by product_id to guarantee deadlock-free locking.
    3. Reads inventory.sellable_rules (local mirror, zero cross-schema join).
    4. Runs conditional UPDATE against stock_levels.
    5. If any item is unavailable, raises InsufficientStockError.
    6. Inserts active reservations and emits events.
    """
    if not items:
        return []

    # Calculate expiration
    if hold_until:
        expires_at = hold_until
    elif ttl:
        expires_at = datetime.now(timezone.utc) + ttl
    else:
        expires_at = datetime.now(timezone.utc) + timedelta(minutes=int(ttl_minutes if ttl_minutes is not None else 15))

    with conn.cursor() as cur:
        # Idempotency check: return existing active reservations if already made for this order_id
        cur.execute(
            """
            SELECT * FROM reservations
            WHERE order_id = %s AND status = 'active';
            """,
            (order_id,),
        )
        existing_res = cur.fetchall()
        if existing_res:
            return [dict(r) for r in existing_res]

        # Aggregate quantities for duplicate product_ids
        totals: Dict[str, int] = {}
        for it in items:
            pid, q = (it["product_id"], it["qty"]) if isinstance(it, dict) else (it[0], it[1])
            totals[pid] = totals.get(pid, 0) + int(q)

        # Sort items by product_id to prevent database deadlocks
        sorted_items = sorted(totals.items(), key=lambda x: x[0])
        unavailable = []
        reserved_results = []

        # Resolve tenant_id if missing from sellable_rules
        resolved_tenant_id = tenant_id
        if not resolved_tenant_id and sorted_items:
            cur.execute(
                "SELECT tenant_id FROM sellable_rules WHERE store_id = %s LIMIT 1;",
                (store_id,),
            )
            t_row = cur.fetchone()
            if t_row:
                resolved_tenant_id = t_row["tenant_id"]
            else:
                resolved_tenant_id = "ten_default"

        for product_id, qty in sorted_items:
            # Query local mirror sellable_rules (Spec 17 §4.1 - zero joins)
            cur.execute(
                """
                SELECT listed, active, unit, online_buffer, max_online_qty, pack_options,
                       default_online_buffer, store_settings
                FROM sellable_rules
                WHERE store_id = %s AND product_id = %s;
                """,
                (store_id, product_id),
            )
            meta = cur.fetchone()

            # Resilient fallback to published contract view if not yet mirrored
            if not meta:
                cur.execute(
                    """
                    SELECT listed, active, unit, online_buffer, max_online_qty, pack_options
                    FROM core.v_store_prices
                    WHERE store_id = %s AND product_id = %s;
                    """,
                    (store_id, product_id),
                )
                fallback = cur.fetchone()
                if fallback:
                    meta = {
                        "listed": fallback["listed"],
                        "active": fallback["active"],
                        "unit": fallback["unit"],
                        "online_buffer": fallback.get("online_buffer"),
                        "max_online_qty": fallback.get("max_online_qty"),
                        "pack_options": fallback.get("pack_options"),
                        "default_online_buffer": None,
                        "store_settings": {},
                    }

            loose = bool(meta) and meta["unit"] in LOOSE_UNITS
            if (
                not meta
                or not meta["listed"]
                or not meta["active"]
                or (loose and not normalize_pack_options(meta.get("pack_options")))
            ):
                unavailable.append(product_id)
                continue

            store_settings = meta.get("store_settings") or {}
            buf = effective_buffer(store_settings, meta, meta, meta["unit"])

            # Atomic conditional reservation update
            cur.execute(
                """
                UPDATE stock_levels sl
                   SET reserved = reserved + %(qty)s, version = version + 1, updated_at = now()
                  FROM sellable_rules sr
                 WHERE sl.store_id = %(store)s AND sl.product_id = %(pid)s
                   AND sr.store_id = sl.store_id AND sr.product_id = sl.product_id
                   AND sr.listed AND sr.active
                   AND (sl.on_hand - sl.reserved - %(buffer)s) >= %(qty)s
                   AND (sr.max_online_qty IS NULL OR sl.reserved + %(qty)s <= sr.max_online_qty)
                RETURNING sl.on_hand, sl.reserved;
                """,
                {
                    "qty": qty,
                    "store": store_id,
                    "pid": product_id,
                    "buffer": buf,
                },
            )
            updated = cur.fetchone()
            if not updated:
                unavailable.append(product_id)

        if unavailable:
            # Transaction will be rolled back by caller on exception
            raise InsufficientStockError(
                message="One or more requested items are unavailable or have insufficient stock",
                unavailable=unavailable,
            )

        # Create reservations rows and emit events
        for product_id, qty in sorted_items:
            res_id = new_id("res")
            cur.execute(
                """
                INSERT INTO reservations (
                    id, tenant_id, store_id, order_id, product_id, qty, status, expires_at, created_at, updated_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, 'active', %s, now(), now())
                RETURNING *;
                """,
                (res_id, resolved_tenant_id, store_id, order_id, product_id, qty, expires_at),
            )
            res_row = cur.fetchone()
            reserved_results.append(dict(res_row))

            emit(
                conn,
                "stock",
                f"{store_id}:{product_id}",
                "stock.changed",
                {"store_id": store_id, "tenant_id": resolved_tenant_id, "product_id": product_id},
                schema="inventory",
            )

    return reserved_results


def release_reservations(
    conn,
    *,
    order_id: str,
    to_status: str = "released",
    reason: Optional[str] = None,
) -> int:
    """
    Releases all active reservations for an order, decrementing stock_levels.reserved.
    to_status must be 'released' or 'expired'. Idempotent.
    Returns the count of released reservations.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id, tenant_id, store_id, product_id, qty
            FROM reservations
            WHERE order_id = %s AND status = 'active'
            FOR UPDATE;
            """,
            (order_id,),
        )
        active_res = cur.fetchall()

        for res in active_res:
            cur.execute(
                """
                UPDATE stock_levels
                SET reserved = GREATEST(0, reserved - %s), version = version + 1, updated_at = now()
                WHERE store_id = %s AND product_id = %s;
                """,
                (res["qty"], res["store_id"], res["product_id"]),
            )

            cur.execute(
                """
                UPDATE reservations
                SET status = %s, updated_at = now()
                WHERE id = %s;
                """,
                (to_status, res["id"]),
            )

            emit(
                conn,
                "stock",
                f"{res['store_id']}:{res['product_id']}",
                "stock.changed",
                {
                    "store_id": res["store_id"],
                    "tenant_id": res["tenant_id"],
                    "product_id": res["product_id"],
                    "reason": reason,
                },
                schema="inventory",
            )

    return len(active_res)


def convert_reservations(
    conn,
    *,
    order_id: str,
    actor_type: str = "system",
    actor_id: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    Converts active reservations into converted status and records SALE_ONLINE stock movements.
    Called when goods physically leave the store (handover or out for delivery).
    """
    movements = []
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id, tenant_id, store_id, product_id, qty
            FROM reservations
            WHERE order_id = %s AND status = 'active'
            FOR UPDATE;
            """,
            (order_id,),
        )
        active_res = cur.fetchall()

        for res in active_res:
            cur.execute(
                """
                UPDATE stock_levels
                SET reserved = GREATEST(0, reserved - %s), version = version + 1, updated_at = now()
                WHERE store_id = %s AND product_id = %s;
                """,
                (res["qty"], res["store_id"], res["product_id"]),
            )

            cur.execute(
                """
                UPDATE reservations
                SET status = 'converted', updated_at = now()
                WHERE id = %s;
                """,
                (res["id"],),
            )

            # Record authoritative movement
            mov = record_movement(
                conn,
                tenant_id=res["tenant_id"],
                store_id=res["store_id"],
                product_id=res["product_id"],
                qty_delta=-res["qty"],
                type="SALE_ONLINE",
                idempotency_key=f"order:{order_id}:{res['product_id']}:sale",
                ref_type="order",
                ref_id=order_id,
                actor_type=actor_type,
                actor_id=actor_id,
                allow_negative=False,
            )
            movements.append(mov)

    return movements


def extend_reservations(
    conn,
    *,
    order_id: str,
    new_expires_at: Optional[datetime] = None,
    extend_by_minutes: Optional[int] = None,
) -> int:
    """
    Extends or makes open-ended the hold expiry deadline on active reservations.
    Passing new_expires_at=None makes the reservation open-ended (expires_at = NULL).
    Returns count of updated reservations.
    """
    with conn.cursor() as cur:
        if extend_by_minutes is not None:
            expires = datetime.now(timezone.utc) + timedelta(minutes=int(extend_by_minutes))
            cur.execute(
                """
                UPDATE reservations
                SET expires_at = %s, updated_at = now()
                WHERE order_id = %s AND status = 'active';
                """,
                (expires, order_id),
            )
        else:
            cur.execute(
                """
                UPDATE reservations
                SET expires_at = %s, updated_at = now()
                WHERE order_id = %s AND status = 'active';
                """,
                (new_expires_at, order_id),
            )
        return cur.rowcount


def adjust_to_count(
    conn,
    *,
    store_id: str,
    product_id: str,
    counted_qty: int,
    actor_type: str,
    actor_id: Optional[str],
    tenant_id: str,
    count_session_id: Optional[str] = None,
    reason: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """
    Applies physical stock count adjustment.
    delta = counted_qty - on_hand.
    If delta is 0, no movement is recorded.
    Otherwise records an ADJUSTMENT_COUNT movement with allow_negative=True.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT on_hand FROM stock_levels
            WHERE store_id = %s AND product_id = %s
            FOR UPDATE;
            """,
            (store_id, product_id),
        )
        row = cur.fetchone()
        current_on_hand = row["on_hand"] if row else 0

    delta = counted_qty - current_on_hand
    if delta == 0:
        return None

    idempotency_key = f"count:{count_session_id or new_id('cnt')}:{product_id}"
    return record_movement(
        conn,
        tenant_id=tenant_id,
        store_id=store_id,
        product_id=product_id,
        qty_delta=delta,
        type="ADJUSTMENT_COUNT",
        idempotency_key=idempotency_key,
        actor_type=actor_type,
        actor_id=actor_id,
        ref_type="count_session",
        ref_id=count_session_id,
        reason=reason or "Physical count adjustment",
        allow_negative=True,
    )


def repack_stock(
    conn,
    *,
    tenant_id: str,
    store_id: str,
    packet_product_id: str,
    packet_count: int,
    actor_type: str,
    actor_id: Optional[str] = None,
    idempotency_key: str,
) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    """
    Executes a store repacking action (Spec 09 §3.4).
    Validates packet_product is configured as repack_of a loose product with repack_qty.
    Deducts loose stock via REPACK_OUT (-packet_count * repack_qty).
    Adds packet stock via REPACK_IN (+packet_count).
    Atomic within transaction, preserves ledger balance and audit chain.
    """
    if packet_count <= 0:
        raise ValueError(f"packet_count must be positive, got {packet_count}")

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id, name, repack_of_product_id, repack_qty
            FROM core.v_items
            WHERE id = %s;
            """,
            (packet_product_id,),
        )
        prod = cur.fetchone()
        if not prod:
            raise NotFoundError(f"Product {packet_product_id} not found")
        if not prod["repack_of_product_id"] or not prod["repack_qty"]:
            raise ConflictError(
                f"Product '{prod['name']}' is not configured as a store packet (missing repack_of_product_id or repack_qty)"
            )

        loose_product_id = prod["repack_of_product_id"]
        grams_per_packet = prod["repack_qty"]
        total_loose_delta = -(packet_count * grams_per_packet)

    # 1. Post REPACK_OUT on the bulk/loose product
    out_mvt = record_movement(
        conn,
        tenant_id=tenant_id,
        store_id=store_id,
        product_id=loose_product_id,
        qty_delta=total_loose_delta,
        type="REPACK_OUT",
        idempotency_key=f"{idempotency_key}:out",
        actor_type=actor_type,
        actor_id=actor_id,
        ref_type="repack",
        ref_id=idempotency_key,
        reason=f"Repacked {packet_count} packets ({grams_per_packet}g each) into {prod['name']}",
        allow_negative=False,
    )

    # 2. Post REPACK_IN on the packet product
    in_mvt = record_movement(
        conn,
        tenant_id=tenant_id,
        store_id=store_id,
        product_id=packet_product_id,
        qty_delta=packet_count,
        type="REPACK_IN",
        idempotency_key=f"{idempotency_key}:in",
        actor_type=actor_type,
        actor_id=actor_id,
        ref_type="repack",
        ref_id=idempotency_key,
        reason=f"Received {packet_count} pre-packed units from loose stock",
        allow_negative=False,
    )

    return out_mvt, in_mvt
