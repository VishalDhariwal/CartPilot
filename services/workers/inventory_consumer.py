"""
services.workers.inventory_consumer
Inventory Event Ingestion & Stock Synchronization Consumer (Spec 17 §4.3, Track C1)

Consumes business events from Redis Streams (cp.events) and updates Inventory:
- pos.sale_recorded -> SALE_POS movements (allow_negative=True)
- pos.return_recorded -> RETURN (+ DAMAGE if not restocked)
- orders.order_status_changed -> convert / release / RETURN holds
- procurement.goods_received -> RECEIPT movements + batch upserts
- procurement.supplier_return_recorded -> RETURN_TO_SUPPLIER movements
- catalog.item_added / catalog.import_committed -> OPENING / ADJUSTMENT_COUNT
- catalog.store_product.updated -> updates inventory.sellable_rules
- identity.store.updated -> updates store_settings in inventory.sellable_rules
- reservation.expired -> transitions expired pending orders in Orders
"""

from datetime import datetime, timezone
import json
import logging
import time
from typing import Any, Dict
import psycopg2
from psycopg2.extras import Json

from .base import is_running, record_heartbeat
from .config import get_worker_settings
from .consumer import StreamConsumer
from services.inventory.app.service import (
    record_movement,
    convert_reservations,
    release_reservations,
)

logger = logging.getLogger("cartpilot.workers.inventory_consumer")


def handle_inventory_event(
    conn: psycopg2.extensions.connection,
    event_type: str,
    payload: Dict[str, Any],
    msg_id: str,
    fields: Dict[str, Any],
) -> None:
    """
    Idempotent event consumer updating Inventory tables.
    """
    with conn.cursor() as cur:
        # -------------------------------------------------------------------
        # 1. POS Sale Recorded: pos.sale_recorded
        # -------------------------------------------------------------------
        if event_type == "pos.sale_recorded":
            store_id = payload.get("store_id")
            tenant_id = payload.get("tenant_id", "ten_default")
            sale_id = payload.get("sale_id", "")
            client_txn_id = payload.get("client_txn_id") or sale_id
            sold_at_str = payload.get("sold_at")
            sold_at = None
            if sold_at_str:
                try:
                    sold_at = datetime.fromisoformat(sold_at_str)
                except Exception:
                    sold_at = None

            lines = payload.get("lines", [])
            for line in lines:
                product_id = line["product_id"]
                qty = int(line.get("qty", 0))
                if qty <= 0:
                    continue
                line_no = line.get("line_no", 1)
                cost_paise = line.get("cost_paise")
                cost_unit_qty = int(line.get("cost_unit_qty") or 1)

                idempotency_key = f"pos:{client_txn_id}:{line_no}:{product_id}"
                record_movement(
                    conn,
                    tenant_id=tenant_id,
                    store_id=store_id,
                    product_id=product_id,
                    qty_delta=-qty,
                    type="SALE_POS",
                    idempotency_key=idempotency_key,
                    actor_type="pos",
                    actor_id=payload.get("cashier_user_id"),
                    ref_type="pos_sale",
                    ref_id=sale_id,
                    unit_cost_paise=cost_paise,
                    cost_unit_qty=cost_unit_qty,
                    allow_negative=True,
                    occurred_at=sold_at,
                )

        # -------------------------------------------------------------------
        # 2. POS Return Recorded: pos.return_recorded
        # -------------------------------------------------------------------
        elif event_type == "pos.return_recorded":
            store_id = payload.get("store_id")
            tenant_id = payload.get("tenant_id", "ten_default")
            return_id = payload.get("return_id", "")
            client_txn_id = payload.get("client_txn_id") or return_id
            restock = bool(payload.get("restock", True))
            lines = payload.get("lines", [])

            for line in lines:
                product_id = line["product_id"]
                qty = int(line.get("qty", 0))
                if qty <= 0:
                    continue
                line_no = line.get("line_no", 1)
                cost_paise = line.get("cost_paise")
                cost_unit_qty = int(line.get("cost_unit_qty") or 1)

                # Return movement
                ret_key = f"ret:{client_txn_id}:{line_no}:{product_id}"
                record_movement(
                    conn,
                    tenant_id=tenant_id,
                    store_id=store_id,
                    product_id=product_id,
                    qty_delta=qty,
                    type="RETURN",
                    idempotency_key=ret_key,
                    actor_type="pos",
                    actor_id=payload.get("created_by"),
                    ref_type="pos_return",
                    ref_id=return_id,
                    unit_cost_paise=cost_paise,
                    cost_unit_qty=cost_unit_qty,
                    allow_negative=True,
                )

                # If not restocked, immediately write off as DAMAGE
                if not restock:
                    dmg_key = f"ret_dmg:{client_txn_id}:{line_no}:{product_id}"
                    record_movement(
                        conn,
                        tenant_id=tenant_id,
                        store_id=store_id,
                        product_id=product_id,
                        qty_delta=-qty,
                        type="DAMAGE",
                        idempotency_key=dmg_key,
                        actor_type="pos",
                        actor_id=payload.get("created_by"),
                        ref_type="pos_return",
                        ref_id=return_id,
                        reason="Damaged goods returned by customer",
                        unit_cost_paise=cost_paise,
                        cost_unit_qty=cost_unit_qty,
                        allow_negative=True,
                    )

        # -------------------------------------------------------------------
        # 3. Order Status Changed: orders.order_status_changed
        # -------------------------------------------------------------------
        elif event_type == "orders.order_status_changed":
            order_id = payload.get("order_id")
            store_id = payload.get("store_id")
            tenant_id = payload.get("tenant_id", "ten_default")
            old_status = payload.get("old_status", "")
            new_status = payload.get("new_status", "")
            items = payload.get("items", [])

            if new_status in ("OUT_FOR_DELIVERY", "COMPLETED"):
                # Convert active reservations to SALE_ONLINE movements
                convert_reservations(conn, order_id=order_id, actor_type="system")

            elif new_status in ("CANCELLED", "EXPIRED"):
                if old_status in ("OUT_FOR_DELIVERY", "COMPLETED"):
                    # Goods had physically left store; record return movements
                    for item in items:
                        pid = item["product_id"]
                        qty = int(item["qty"])
                        ret_key = f"order_cancel_ret:{order_id}:{pid}"
                        record_movement(
                            conn,
                            tenant_id=tenant_id,
                            store_id=store_id,
                            product_id=pid,
                            qty_delta=qty,
                            type="RETURN",
                            idempotency_key=ret_key,
                            ref_type="order",
                            ref_id=order_id,
                            reason=f"Order {order_id} cancelled after dispatch",
                            actor_type="system",
                            allow_negative=True,
                        )
                else:
                    # Still in hold -> release reservations
                    release_reservations(
                        conn,
                        order_id=order_id,
                        to_status="released",
                        reason=f"Order {new_status.lower()}",
                    )

        # -------------------------------------------------------------------
        # 4. Procurement Goods Received: procurement.goods_received
        # -------------------------------------------------------------------
        elif event_type == "procurement.goods_received":
            store_id = payload.get("store_id")
            tenant_id = payload.get("tenant_id", "ten_default")
            grn_id = payload.get("grn_id", "")
            grn_number = payload.get("grn_number", "")
            lines = payload.get("lines", [])

            for line in lines:
                product_id = line["product_id"]
                qty = int(line.get("qty", 0))
                if qty <= 0:
                    continue
                unit_cost = line.get("unit_cost_paise")
                cost_qty = int(line.get("cost_unit_qty") or 1)
                batch_number = line.get("batch_number")
                expiry_date = line.get("expiry_date")

                # Upsert batch if provided
                batch_id = None
                if batch_number or expiry_date:
                    batch_id = f"bat_{grn_id}_{product_id}"
                    cur.execute(
                        """
                        INSERT INTO inventory.batches (
                            id, tenant_id, store_id, product_id, batch_number, expiry_date,
                            initial_qty, current_qty, cost_paise, created_at, updated_at
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, now(), now())
                        ON CONFLICT (id) DO UPDATE SET
                            current_qty = inventory.batches.current_qty + EXCLUDED.current_qty,
                            updated_at = now();
                        """,
                        (batch_id, tenant_id, store_id, product_id, batch_number, expiry_date, qty, qty, unit_cost),
                    )

                m_key = f"grn:{grn_id}:{product_id}"
                record_movement(
                    conn,
                    tenant_id=tenant_id,
                    store_id=store_id,
                    product_id=product_id,
                    qty_delta=qty,
                    type="RECEIPT",
                    idempotency_key=m_key,
                    actor_type="staff",
                    actor_id=payload.get("received_by_user_id"),
                    ref_type="grn",
                    ref_id=grn_id,
                    reason=f"GRN #{grn_number}" if grn_number else "Goods receipt",
                    unit_cost_paise=unit_cost,
                    cost_unit_qty=cost_qty,
                    batch_id=batch_id,
                    allow_negative=False,
                )

        # -------------------------------------------------------------------
        # 5. Procurement Supplier Return: procurement.supplier_return_recorded
        # -------------------------------------------------------------------
        elif event_type == "procurement.supplier_return_recorded":
            store_id = payload.get("store_id")
            tenant_id = payload.get("tenant_id", "ten_default")
            return_id = payload.get("return_id", "")
            lines = payload.get("lines", [])

            for line in lines:
                product_id = line["product_id"]
                qty = int(line.get("qty", 0))
                if qty <= 0:
                    continue

                sup_key = f"supret:{return_id}:{product_id}"
                record_movement(
                    conn,
                    tenant_id=tenant_id,
                    store_id=store_id,
                    product_id=product_id,
                    qty_delta=-qty,
                    type="RETURN_TO_SUPPLIER",
                    idempotency_key=sup_key,
                    actor_type="staff",
                    actor_id=payload.get("user_id"),
                    ref_type="supplier_return",
                    ref_id=return_id,
                    reason=payload.get("reason", "Returned to supplier"),
                    allow_negative=True,
                )

        # -------------------------------------------------------------------
        # 6. Catalog Opening Stock: catalog.item_added / catalog.import_committed
        # -------------------------------------------------------------------
        elif event_type in ("catalog.item_added", "catalog.import_committed"):
            store_id = payload.get("store_id")
            tenant_id = payload.get("tenant_id", "ten_default")
            product_id = payload.get("product_id")
            opening_stock = int(payload.get("opening_stock", 0))
            request_id = payload.get("request_id") or msg_id

            if opening_stock > 0 and product_id and store_id:
                open_key = f"opening:{store_id}:{product_id}:{request_id}"
                record_movement(
                    conn,
                    tenant_id=tenant_id,
                    store_id=store_id,
                    product_id=product_id,
                    qty_delta=opening_stock,
                    type="OPENING",
                    idempotency_key=open_key,
                    actor_type="staff",
                    actor_id=payload.get("user_id"),
                    reason="Initial opening stock",
                    allow_negative=False,
                )

        # -------------------------------------------------------------------
        # 7. Catalog Store Product Updated: catalog.store_product.updated
        # -------------------------------------------------------------------
        elif event_type == "catalog.store_product.updated":
            store_id = payload.get("store_id")
            product_id = payload.get("product_id")
            if store_id and product_id:
                cur.execute(
                    """
                    INSERT INTO sellable_rules (
                        store_id, product_id, tenant_id, listed, active, unit,
                        online_buffer, max_online_qty, pack_options, default_online_buffer, updated_at
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now())
                    ON CONFLICT (store_id, product_id) DO UPDATE SET
                        listed = EXCLUDED.listed,
                        active = EXCLUDED.active,
                        unit = EXCLUDED.unit,
                        online_buffer = EXCLUDED.online_buffer,
                        max_online_qty = EXCLUDED.max_online_qty,
                        pack_options = EXCLUDED.pack_options,
                        default_online_buffer = EXCLUDED.default_online_buffer,
                        updated_at = now();
                    """,
                    (
                        store_id,
                        product_id,
                        payload.get("tenant_id", "ten_default"),
                        payload.get("listed", True),
                        payload.get("active", True),
                        payload.get("unit", "pcs"),
                        payload.get("online_buffer"),
                        payload.get("max_online_qty"),
                        Json(payload.get("pack_options")) if payload.get("pack_options") else None,
                        payload.get("default_online_buffer"),
                    ),
                )

        # -------------------------------------------------------------------
        # 8. Store Updated: identity.store.updated / store.updated
        # -------------------------------------------------------------------
        elif event_type in ("identity.store.updated", "store.updated"):
            store_id = payload.get("store_id") or payload.get("id")
            settings = payload.get("settings")
            if store_id and settings is not None:
                cur.execute(
                    """
                    UPDATE sellable_rules
                    SET store_settings = %s, updated_at = now()
                    WHERE store_id = %s;
                    """,
                    (Json(settings), store_id),
                )

        # -------------------------------------------------------------------
        # 9. Reservation Expired: reservation.expired
        # -------------------------------------------------------------------
        elif event_type == "reservation.expired":
            order_id = payload.get("order_id")
            if order_id:
                try:
                    from services.orders.app.state_machine import transition_order, ACTOR_SYSTEM, STATUS_EXPIRED
                    cur.execute("SELECT id, status FROM orders.orders WHERE id = %s;", (order_id,))
                    order_row = cur.fetchone()
                    if order_row and order_row["status"] in ("PENDING_PAYMENT", "RESERVED"):
                        transition_order(
                            conn,
                            order_id=order_id,
                            to_status=STATUS_EXPIRED,
                            actor_type=ACTOR_SYSTEM,
                            note="Hold deadline reached; reservation expired by inventory sweeper",
                        )
                except Exception as ex:
                    logger.warning(f"Could not transition order {order_id} on reservation.expired: {ex}")


def run_inventory_consumer_loop() -> None:
    """
    Main loop for the Inventory Event Ingestion Worker.
    Consumes events from Redis Stream cp.events and updates Inventory tables.
    """
    settings = get_worker_settings()
    logger.info("🚀 CartPilot Inventory Event Consumer Started")

    consumer = StreamConsumer(
        consumer_name="worker_inventory_consumer",
        group_name=settings.inventory_consumer_group,
        stream_name=settings.events_stream,
        db_url=settings.database_inventory_url,
        handler=handle_inventory_event,
    )

    last_heartbeat = 0.0

    while is_running():
        now = time.time()
        try:
            consumer.process_batch(count=50, block_ms=1000)
        except Exception as e:
            logger.error(f"Error in inventory consumer batch: {e}")
            time.sleep(1.0)

        if now - last_heartbeat >= settings.heartbeat_interval_seconds:
            record_heartbeat(
                worker_name="inventory_consumer",
                details={"status": "healthy"},
                db_url=settings.database_inventory_url,
            )
            last_heartbeat = now
