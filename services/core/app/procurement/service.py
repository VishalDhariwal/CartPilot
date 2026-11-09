import logging
from datetime import date, datetime, timezone
from typing import Any, Dict, List, Optional

from cartpilot_common.db import transaction
from cartpilot_common.errors import ConflictError, NotFoundError, PlatformError
from cartpilot_common.ids import new_id
from cartpilot_common.pricing import line_total
from cartpilot_common.outbox import emit
from services.core.app.clients.inventory_client import inventory_client

logger = logging.getLogger("cartpilot.procurement")


# Quantities are always stored in the product's base unit (pieces, or grams/ml for loose goods).
# Costs for loose goods are per kg/L (cost_unit_qty = 1000), the way wholesale bills are written.
def _unit_info(cur, product_ids: List[str]) -> Dict[str, Dict[str, Any]]:
    if not product_ids:
        return {}
    cur.execute("SELECT id, unit, name FROM products WHERE id = ANY(%s);", (list(set(product_ids)),))
    out = {}
    for r in cur.fetchall():
        loose = r["unit"] in ("g", "ml")
        out[r["id"]] = {"unit": r["unit"], "name": r["name"], "cost_unit_qty": 1000 if loose else 1}
    return out


def _resolve_qty(cur, *, supplier_id: str, product_id: str, qty: Optional[int], purchase_units: Optional[int],
                 product_name: str) -> int:
    """'2 bori' -> 2 x the supplier's bori size (e.g. 50,000 g). Otherwise the base-unit qty given."""
    if purchase_units:
        cur.execute(
            "SELECT purchase_unit_qty, purchase_unit_label FROM supplier_products WHERE supplier_id = %s AND product_id = %s;",
            (supplier_id, product_id),
        )
        m = cur.fetchone()
        if not m or not m["purchase_unit_qty"]:
            raise PlatformError(
                f"Set how much one bag/box of '{product_name}' holds for this supplier before ordering by bag",
                code="PURCHASE_UNIT_NOT_SET",
            )
        return int(purchase_units) * int(m["purchase_unit_qty"])
    if not qty or int(qty) <= 0:
        raise PlatformError(f"Enter a quantity for '{product_name}'", code="QTY_REQUIRED")
    return int(qty)


def create_supplier(
    conn,
    *,
    tenant_id: str,
    name: str,
    phone: str,
    contact_person: Optional[str] = None,
    email: Optional[str] = None,
    gstin: Optional[str] = None,
    address: Optional[str] = None,
    payment_terms_days: int = 30,
) -> Dict[str, Any]:
    supplier_id = new_id("sup")
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO suppliers (
                id, tenant_id, name, contact_person, phone, email, gstin, address, payment_terms_days
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING *;
            """,
            (supplier_id, tenant_id, name.strip(), contact_person, phone.strip(), email, gstin, address, payment_terms_days),
        )
        return dict(cur.fetchone())


def map_supplier_product(
    conn,
    *,
    tenant_id: str,
    supplier_id: str,
    product_id: str,
    cost_paise: int,
    lead_time_days: int = 3,
    moq: int = 1,
    pack_qty: int = 1,
    supplier_sku: Optional[str] = None,
    is_preferred: bool = False,
    purchase_unit_label: Optional[str] = None,
    purchase_unit_qty: Optional[int] = None,
) -> Dict[str, Any]:
    with conn.cursor() as cur:
        info = _unit_info(cur, [product_id]).get(product_id)
        if not info:
            raise NotFoundError(f"Product '{product_id}' not found")
        cost_unit_qty = info["cost_unit_qty"]
        cur.execute(
            """
            INSERT INTO supplier_products (
                tenant_id, supplier_id, product_id, supplier_sku, cost_paise,
                lead_time_days, moq, pack_qty, is_preferred,
                purchase_unit_label, purchase_unit_qty, cost_unit_qty
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (supplier_id, product_id) DO UPDATE SET
                cost_paise = EXCLUDED.cost_paise,
                cost_unit_qty = EXCLUDED.cost_unit_qty,
                purchase_unit_label = COALESCE(EXCLUDED.purchase_unit_label, supplier_products.purchase_unit_label),
                purchase_unit_qty = COALESCE(EXCLUDED.purchase_unit_qty, supplier_products.purchase_unit_qty),
                lead_time_days = EXCLUDED.lead_time_days,
                moq = EXCLUDED.moq,
                pack_qty = EXCLUDED.pack_qty,
                supplier_sku = COALESCE(EXCLUDED.supplier_sku, supplier_products.supplier_sku),
                is_preferred = EXCLUDED.is_preferred,
                updated_at = now()
            RETURNING *;
            """,
            (
                tenant_id,
                supplier_id,
                product_id,
                supplier_sku,
                cost_paise,
                lead_time_days,
                moq,
                pack_qty,
                is_preferred,
                (purchase_unit_label or "").strip() or None,
                purchase_unit_qty,
                cost_unit_qty,
            ),
        )
        return dict(cur.fetchone())


def create_purchase_order(
    conn,
    *,
    tenant_id: str,
    store_id: str,
    supplier_id: str,
    items: List[Dict[str, Any]],
    expected_delivery_date: Optional[date] = None,
    created_by_user_id: Optional[str] = None,
    notes: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Creates a new draft purchase order.
    """
    if not items:
        raise PlatformError("Purchase order must have at least one line item")

    po_id = new_id("po")
    po_number = f"PO-{datetime.now(timezone.utc).strftime('%Y%m%d')}-{po_id[-5:].upper()}"

    total_cost_paise = 0
    po_items_data = []

    with conn.cursor() as cur:
        units = _unit_info(cur, [it["product_id"] for it in items])
        for it in items:
            pid = it["product_id"]
            info = units.get(pid)
            if not info:
                raise NotFoundError(f"Product '{pid}' not found")
            qty = _resolve_qty(cur, supplier_id=supplier_id, product_id=pid, qty=it.get("order_qty"),
                               purchase_units=it.get("purchase_units"), product_name=info["name"])
            unit_cost = int(it["unit_cost_paise"])  # per piece, or per kg/L for loose goods
            cost_unit_qty = info["cost_unit_qty"]
            line_cost = line_total(qty, unit_cost, cost_unit_qty)
            total_cost_paise += line_cost

            po_items_data.append({
                "id": new_id("poi"),
                "po_id": po_id,
                "tenant_id": tenant_id,
                "product_id": pid,
                "order_qty": qty,
                "unit_cost_paise": unit_cost,
                "cost_unit_qty": cost_unit_qty,
                "line_cost_paise": line_cost,
                "received_qty": 0,
            })

    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO purchase_orders (
                id, tenant_id, store_id, supplier_id, po_number, status,
                total_cost_paise, expected_delivery_date, created_by_user_id, notes
            )
            VALUES (%s, %s, %s, %s, %s, 'draft', %s, %s, %s, %s)
            RETURNING *;
            """,
            (
                po_id,
                tenant_id,
                store_id,
                supplier_id,
                po_number,
                total_cost_paise,
                expected_delivery_date,
                created_by_user_id,
                notes,
            ),
        )
        po = dict(cur.fetchone())

        for poi in po_items_data:
            cur.execute(
                """
                INSERT INTO po_items (
                    id, po_id, tenant_id, product_id, order_qty, unit_cost_paise, line_cost_paise, received_qty,
                    cost_unit_qty
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s);
                """,
                (
                    poi["id"],
                    poi["po_id"],
                    poi["tenant_id"],
                    poi["product_id"],
                    poi["order_qty"],
                    poi["unit_cost_paise"],
                    poi["line_cost_paise"],
                    0,
                    poi["cost_unit_qty"],
                ),
            )

    po["items"] = po_items_data
    return po


def issue_purchase_order(conn, *, po_id: str, store_id: str) -> Dict[str, Any]:
    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE purchase_orders
            SET status = 'issued', issued_at = now(), updated_at = now()
            WHERE id = %s AND store_id = %s AND status = 'draft'
            RETURNING *;
            """,
            (po_id, store_id),
        )
        po = cur.fetchone()
        if not po:
            raise ConflictError(f"Purchase order '{po_id}' cannot be issued (not in draft status or not found)")
        return dict(po)


def receive_goods_receipt(
    conn,
    *,
    tenant_id: str,
    store_id: str,
    po_id: str,
    supplier_invoice_no: Optional[str],
    received_items: List[Dict[str, Any]],
    received_by_user_id: Optional[str] = None,
    notes: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Receives goods against a Purchase Order via Goods Receipt Note (GRN):
    1. Creates goods_receipts record.
    2. For each received line:
       - Records an authoritative RECEIPT movement via services.inventory.app.service (single writer, Invariant I1).
       - Updates or inserts into batches with batch number and expiry date.
       - Increments po_items.received_qty.
    3. Updates purchase_orders status to 'received' or 'partially_received'.
    """
    if not received_items:
        raise PlatformError("GRN must contain at least one received item")

    with conn.cursor() as cur:
        cur.execute(
            "SELECT * FROM purchase_orders WHERE id = %s AND store_id = %s FOR UPDATE;",
            (po_id, store_id),
        )
        po = cur.fetchone()
        if not po:
            raise NotFoundError(f"Purchase order '{po_id}' not found")
        if po["status"] not in ("issued", "partially_received"):
            raise ConflictError(f"Cannot receive goods for PO in '{po['status']}' status")

    grn_id = new_id("grn")
    grn_number = f"GRN-{datetime.now(timezone.utc).strftime('%Y%m%d')}-{grn_id[-5:].upper()}"

    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO goods_receipts (
                id, tenant_id, store_id, po_id, grn_number, supplier_invoice_no,
                received_by_user_id, notes
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING *;
            """,
            (
                grn_id,
                tenant_id,
                store_id,
                po_id,
                grn_number,
                supplier_invoice_no,
                received_by_user_id,
                notes,
            ),
        )
        grn = dict(cur.fetchone())

    with conn.cursor() as cur:
        units = _unit_info(cur, [it["product_id"] for it in received_items])

    # Process items and inventory movements
    for it in received_items:
        pid = it["product_id"]
        info = units.get(pid)
        if not info:
            raise NotFoundError(f"Product '{pid}' not found")
        with conn.cursor() as cur:
            received_qty = _resolve_qty(cur, supplier_id=po["supplier_id"], product_id=pid, qty=it.get("received_qty"),
                                        purchase_units=it.get("purchase_units"), product_name=info["name"])
        unit_cost_paise = int(it["unit_cost_paise"])  # per piece, or per kg/L for loose goods
        cost_unit_qty = info["cost_unit_qty"]
        batch_no = it.get("batch_number") or f"BAT-{datetime.now(timezone.utc).strftime('%y%m%d')}-{pid[-4:]}"
        expiry = it.get("expiry_date") # optional DATE

        # 1. Authoritative Inventory Ledger Movement (RECEIPT)
        inventory_client.record_movement(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            product_id=pid,
            qty_delta=received_qty,
            type="RECEIPT",
            idempotency_key=f"grn:{grn_id}:{pid}",
            ref_type="grn",
            ref_id=grn_id,
            actor_type="user",
            actor_id=received_by_user_id,
            unit_cost_paise=unit_cost_paise,
            cost_unit_qty=cost_unit_qty,
            reason=f"PO Goods Receipt ({grn_number})",
        )

        with conn.cursor() as cur:
            # 2. Insert GRN line
            cur.execute(
                """
                INSERT INTO grn_items (
                    id, grn_id, tenant_id, product_id, received_qty, unit_cost_paise,
                    batch_number, expiry_date, cost_unit_qty
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s);
                """,
                (
                    new_id("grni"),
                    grn_id,
                    tenant_id,
                    pid,
                    received_qty,
                    unit_cost_paise,
                    batch_no,
                    expiry,
                    cost_unit_qty,
                ),
            )

            # Latest purchase cost becomes the item's cost (margins, stock value, dead-stock money)
            cur.execute(
                """
                UPDATE store_products SET cost_paise = %s, cost_unit_qty = %s, updated_at = now()
                WHERE store_id = %s AND product_id = %s;
                """,
                (unit_cost_paise, cost_unit_qty, store_id, pid),
            )

            # 3. Create or update batch record
            if expiry:
                cur.execute(
                    """
                    INSERT INTO batches (
                        id, tenant_id, store_id, product_id, batch_number, expiry_date,
                        initial_qty, current_qty, cost_paise, cost_unit_qty
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (store_id, product_id, batch_number) DO UPDATE SET
                        current_qty = batches.current_qty + EXCLUDED.current_qty,
                        updated_at = now();
                    """,
                    (
                        new_id("bat"),
                        tenant_id,
                        store_id,
                        pid,
                        batch_no,
                        expiry,
                        received_qty,
                        received_qty,
                        unit_cost_paise,
                        cost_unit_qty,
                    ),
                )

            # 4. Increment PO line received qty
            cur.execute(
                """
                UPDATE po_items
                SET received_qty = received_qty + %s
                WHERE po_id = %s AND product_id = %s;
                """,
                (received_qty, po_id, pid),
            )

    # 5. Check if all PO items fully received
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT count(*) as pending_count
            FROM po_items
            WHERE po_id = %s AND received_qty < order_qty;
            """,
            (po_id,),
        )
        pending = cur.fetchone()["pending_count"]
        new_status = "received" if pending == 0 else "partially_received"

        cur.execute(
            "UPDATE purchase_orders SET status = %s, updated_at = now() WHERE id = %s;",
            (new_status, po_id),
        )

    # Emit procurement.goods_received outbox event (Spec 17 §4.3)
    emit(
        conn,
        aggregate_type="goods_receipt",
        aggregate_id=grn_id,
        event_type="procurement.goods_received",
        payload={
            "grn_id": grn_id,
            "po_id": po_id,
            "tenant_id": tenant_id,
            "store_id": store_id,
            "grn_number": grn_number,
            "lines": [
                {
                    "product_id": it["product_id"],
                    "received_qty": it.get("received_qty"),
                    "unit_cost_paise": it.get("unit_cost_paise"),
                    "cost_unit_qty": units.get(it["product_id"], {}).get("cost_unit_qty", 1),
                    "batch_number": it.get("batch_number"),
                    "expiry_date": it.get("expiry_date"),
                }
                for it in items
            ],
        },
        schema="core",
    )

    return grn
