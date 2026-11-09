import json
import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from cartpilot_common.errors import ConflictError, InsufficientStockError, NotFoundError, PlatformError
from cartpilot_common.ids import new_id
from cartpilot_common.outbox import emit
from services.core.app.clients.inventory_client import inventory_client
from cartpilot_common.pricing import (
    calculate_tax_breakdown,
    line_total as calc_line_total,
)
from cartpilot_common.availability import LOOSE_UNITS, normalize_pack_options, pack_label as make_pack_label
from cartpilot_common.marketplace.search import haversine_distance_km, is_open_at
from services.orders.app.config import OUTBOX_SCHEMA
from services.orders.app.payments import create_payment_order, refund_payment
from services.orders.app.state_machine import (
    ACTOR_CUSTOMER,
    ACTOR_STAFF,
    ACTOR_SYSTEM,
    STATUS_CANCELLED,
    STATUS_CONFIRMED,
    STATUS_EXPIRED,
    STATUS_FAILED_STOCK,
    STATUS_PENDING_PAYMENT,
    STATUS_RESERVED,
    generate_pickup_code,
    transition_order,
)

logger = logging.getLogger("cartpilot.orders.service")


def compute_order_display_id(
    store_name_or_slug: Optional[str],
    order_id: str,
    created_at: Optional[Any] = None,
) -> str:
    """
    Standard order ID format: ODR-YYYYMMDD-XXXX (e.g. ODR-20261108-0A1).
    Deterministic, sequential/alphanumeric suffix from order_id CRC32.
    """
    import zlib
    from datetime import datetime, timezone

    if not order_id:
        return "ODR-UNKNOWN"

    raw_str = str(order_id).strip()
    if raw_str.startswith("ODR-") and len(raw_str) >= 14:
        return raw_str.upper()

    if isinstance(created_at, datetime):
        date_str = created_at.strftime("%Y%m%d")
    elif isinstance(created_at, str) and len(created_at) >= 10:
        date_str = created_at[:10].replace("-", "")
    else:
        date_str = datetime.now(timezone.utc).strftime("%Y%m%d")

    code = (zlib.crc32(raw_str.encode()) % 4096)
    suffix = f"{code:03X}"
    return f"ODR-{date_str}-{suffix}"


def create_customer_order(
    conn,
    *,
    customer_id: Optional[str],
    store_slug: str,
    fulfillment: str,
    items: List[Dict[str, Any]],
    payment_method: str = "online",
    delivery_address: Optional[Dict[str, Any]] = None,
    slot_start: Optional[datetime] = None,
    slot_end: Optional[datetime] = None,
    idempotency_key: str,
    channel: str = "web",
) -> Dict[str, Any]:
    """
    Creates a new customer order with inventory reservation and authoritative price calculation (Spec 17 §4.2, §4.5).
    - Authoritative pricing recalculated from catalog.v_store_prices.
    - Synchronous reservation via inventory_client.reserve.
    - Idempotent on (customer_id, idempotency_key).
    """
    if fulfillment not in ("pickup", "delivery", "reserve"):
        raise PlatformError(f"Unsupported fulfillment mode: '{fulfillment}'")

    if not items:
        raise PlatformError("Order must contain at least one item")

    with conn.cursor() as cur:
        # 1. Idempotency Check
        cur.execute(
            """
            SELECT id, status, total_paise, payment_status, razorpay_order_id, pickup_code
            FROM orders.orders
            WHERE customer_id = %s AND idempotency_key = %s;
            """,
            (customer_id, idempotency_key),
        )
        existing = cur.fetchone()
        if existing:
            return {"order": dict(existing), "idempotent": True}

        # 2. Store validation
        cur.execute(
            """
            SELECT
                id, tenant_id, name, lat, lng, status, settings,
                timezone, opening_hours, fulfillment_modes,
                delivery_radius_km, delivery_fee_paise, min_order_paise
            FROM identity.v_public_stores
            WHERE slug = %s;
            """,
            (store_slug,),
        )
        store = cur.fetchone()

        if not store:
            raise NotFoundError(f"Store '{store_slug}' is not found or not active")

        store = dict(store)
        store_id = store["id"]
        tenant_id = store["tenant_id"]
        settings = store.get("settings") or {}

        # Check if store paused online orders
        if settings.get("online_paused"):
            note = settings.get("online_paused_note")
            msg = f"{store['name']} isn't taking online orders right now" + (f": {note}" if note else "")
            raise ConflictError(msg, code="ONLINE_PAUSED")

        # Operating hours check
        is_open, hours_status = is_open_at(store.get("opening_hours"), store.get("timezone", "Asia/Kolkata"))
        if not is_open and not slot_start:
            raise ConflictError(f"Store '{store['name']}' is currently closed for instant orders ({hours_status})")

        # Scheduled orders slot check
        if slot_start:
            s_start = slot_start if slot_start.tzinfo else slot_start.replace(tzinfo=timezone.utc)
            s_end = None
            if slot_end:
                s_end = slot_end if slot_end.tzinfo else slot_end.replace(tzinfo=timezone.utc)
                if s_end <= s_start:
                    raise ConflictError("Slot end must be after slot start")
            if s_start <= datetime.now(timezone.utc):
                raise ConflictError("Selected slot is in the past")
            tz_name = store.get("timezone") or "Asia/Kolkata"
            start_open, start_status = is_open_at(store.get("opening_hours"), tz_name, s_start)
            if not start_open:
                raise ConflictError(f"Store is closed at the selected slot start ({start_status})")
            if s_end is not None:
                end_open, end_status = is_open_at(store.get("opening_hours"), tz_name, s_end - timedelta(minutes=1))
                if not end_open:
                    raise ConflictError(f"Store closes before the selected slot ends ({end_status})")

        # Fulfillment mode allowed?
        modes = store.get("fulfillment_modes")
        if isinstance(modes, str):
            try:
                modes = json.loads(modes)
            except Exception:
                modes = ["pickup"]
        elif not isinstance(modes, list):
            modes = ["pickup"]

        allowed_modes = set(modes)
        if "pickup" in allowed_modes:
            allowed_modes.add("reserve")

        if fulfillment not in allowed_modes:
            raise ConflictError(f"Store does not support '{fulfillment}' fulfillment")

        # Delivery validation and fee
        delivery_fee_paise = 0
        if fulfillment == "delivery":
            if not delivery_address or "lat" not in delivery_address or "lng" not in delivery_address:
                raise PlatformError("Delivery address with lat/lng coordinates is required for delivery orders")
            cust_lat = float(delivery_address["lat"])
            cust_lng = float(delivery_address["lng"])
            store_lat = store.get("lat")
            store_lng = store.get("lng")
            if store_lat is None or store_lng is None:
                raise ConflictError("Store has no delivery location configured")

            dist = haversine_distance_km(cust_lat, cust_lng, store_lat, store_lng)
            max_radius = float(store["delivery_radius_km"]) if store.get("delivery_radius_km") is not None else None
            if max_radius is None:
                raise ConflictError("Store has no delivery radius configured")
            if dist > max_radius:
                raise ConflictError(
                    f"Delivery address is {dist:.1f} km away, exceeding store delivery radius of {max_radius:.1f} km"
                )
            delivery_fee_paise = int(store.get("delivery_fee_paise") or 0)

        # 3. Load authoritative pricing from catalog contract view: catalog.v_store_prices (Spec 17 §4.5)
        product_ids = [it["product_id"] for it in items]
        cur.execute(
            """
            SELECT
                product_id,
                price_paise,
                online_price_paise,
                tax_rate_bps,
                price_unit_qty,
                cost_paise,
                cost_unit_qty,
                pack_options,
                listed,
                active,
                name,
                unit
            FROM catalog.v_store_prices
            WHERE store_id = %s AND product_id = ANY(%s);
            """,
            (store_id, product_ids),
        )
        sp_rows = {r["product_id"]: dict(r) for r in cur.fetchall()}

        order_items_data = []
        subtotal_paise = 0
        total_tax_paise = 0
        total_cgst_paise = 0
        total_sgst_paise = 0
        reserve_requests = []

        for it in items:
            pid = it["product_id"]
            count = int(it["qty"])
            if count <= 0:
                raise PlatformError(f"Invalid quantity {count} for product {pid}")

            sp = sp_rows.get(pid)
            if not sp or not sp.get("active") or not sp.get("listed"):
                raise ConflictError(f"Product '{pid}' is not available at this store")

            # Determine price: online_price_paise takes precedence for online orders
            unit_price = sp["online_price_paise"] if sp.get("online_price_paise") is not None else sp["price_paise"]
            price_unit_qty = sp.get("price_unit_qty") or 1

            if sp.get("unit") in LOOSE_UNITS:
                packs = normalize_pack_options(sp.get("pack_options"))
                pack_qty = it.get("pack_qty")
                if pack_qty is None and packs:
                    if price_unit_qty in packs:
                        pack_qty = price_unit_qty
                    elif 1000 in packs:
                        pack_qty = 1000
                    else:
                        pack_qty = min(packs, key=lambda p: abs(p - (price_unit_qty or 1000)))
                elif pack_qty is None:
                    pack_qty = price_unit_qty or 1000
                pack_qty = int(pack_qty or 0)
                if not packs or pack_qty not in packs:
                    raise ConflictError(
                        f"'{sp['name']}' is sold online only in these sizes: "
                        + (", ".join(make_pack_label(p, sp["unit"]) for p in packs) or "none set by the store"),
                        code="INVALID_PACK_SIZE",
                    )
                qty = count * pack_qty
                line_total = count * calc_line_total(pack_qty, unit_price, price_unit_qty)
                pack_label = f"{count} x {make_pack_label(pack_qty, sp['unit'])}"
            else:
                qty = count
                line_total = calc_line_total(qty, unit_price, price_unit_qty)
                pack_label = None

            subtotal_paise += line_total

            # GST inclusive calculation
            r_bps = int(sp.get("tax_rate_bps") or 0)
            base_paise, tax_paise, cgst_paise, sgst_paise = calculate_tax_breakdown(line_total, r_bps)

            total_tax_paise += tax_paise
            total_cgst_paise += cgst_paise
            total_sgst_paise += sgst_paise

            order_items_data.append({
                "id": new_id("itm"),
                "product_id": pid,
                "name_snapshot": sp["name"],
                "qty": qty,
                "unit_price_paise": unit_price,
                "line_total_paise": line_total,
                "price_unit_qty": price_unit_qty,
                "pack_label": pack_label,
                "tax_rate_bps": r_bps,
                "taxable_amount_paise": base_paise,
                "cgst_paise": cgst_paise,
                "sgst_paise": sgst_paise,
                "tax_paise": tax_paise,
                "cost_paise": sp.get("cost_paise"),
                "cost_unit_qty": int(sp.get("cost_unit_qty") or 1),
            })
            reserve_requests.append({"product_id": pid, "qty": qty})

        # Minimum order check
        min_order = int(store.get("min_order_paise") or 0)
        if subtotal_paise < min_order:
            raise ConflictError(
                f"Minimum order amount for this store is ₹{min_order/100:.2f}. Current subtotal is ₹{subtotal_paise/100:.2f}."
            )

        total_paise = subtotal_paise + delivery_fee_paise

        # 4. Determine Initial Status and Reservation TTL
        order_id = new_id("ord")
        now = datetime.now(timezone.utc)

        is_pay_at_store = (fulfillment == "reserve") or (payment_method in ("cash", "counter", "pay_at_store", "cod"))

        if is_pay_at_store:
            initial_status = STATUS_CONFIRMED
            payment_status = "pay_at_store"
            ttl_minutes = int(settings.get("reserve_hold_minutes", 1440))
            expires_at = now + timedelta(minutes=ttl_minutes)
            pickup_code = generate_pickup_code() if fulfillment in ("pickup", "reserve") else None
        else:
            initial_status = STATUS_PENDING_PAYMENT
            payment_status = "unpaid"
            ttl_minutes = int(settings.get("payment_ttl_minutes", 15))
            expires_at = now + timedelta(minutes=ttl_minutes)
            pickup_code = None

        # 5. Synchronous Inventory Reservation (Spec 17 §4.1, §4.2)
        # Calls Inventory microservice (:8006). If 409, raises InsufficientStockError
        inventory_client.reserve(
            conn,
            store_id=store_id,
            order_id=order_id,
            items=reserve_requests,
            ttl_minutes=ttl_minutes,
        )

        # 6. Insert Order Record into orders.orders
        cur.execute(
            """
            INSERT INTO orders.orders (
                id, tenant_id, store_id, customer_id, channel, fulfillment,
                status, subtotal_paise, delivery_fee_paise, total_paise,
                payment_status, pickup_code, delivery_address, slot_start, slot_end,
                expires_at, idempotency_key
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s);
            """,
            (
                order_id,
                tenant_id,
                store_id,
                customer_id,
                channel,
                fulfillment,
                initial_status,
                subtotal_paise,
                delivery_fee_paise,
                total_paise,
                payment_status,
                pickup_code,
                json.dumps(delivery_address) if delivery_address else None,
                slot_start,
                slot_end,
                expires_at,
                idempotency_key,
            ),
        )

        # 7. Insert Items into orders.order_items
        for item in order_items_data:
            cur.execute(
                """
                INSERT INTO orders.order_items (
                    id, order_id, tenant_id, store_id, product_id, name_snapshot, qty,
                    unit_price_paise, line_total_paise, tax_paise, price_unit_qty,
                    pack_label, cost_paise, cost_unit_qty
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s);
                """,
                (
                    item["id"],
                    order_id,
                    tenant_id,
                    store_id,
                    item["product_id"],
                    item["name_snapshot"],
                    item["qty"],
                    item["unit_price_paise"],
                    item["line_total_paise"],
                    item["tax_paise"],
                    item["price_unit_qty"],
                    item["pack_label"],
                    item["cost_paise"],
                    item["cost_unit_qty"],
                ),
            )

        # 8. Record Initial Event in orders.order_events
        cur.execute(
            """
            INSERT INTO orders.order_events (order_id, tenant_id, store_id, from_status, to_status, actor_type, actor_id, note)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s);
            """,
            (order_id, tenant_id, store_id, "NONE", initial_status, ACTOR_CUSTOMER, customer_id, "Order created"),
        )

        # 9. Payment Order Initialization if online payment
        payment_info = None
        if initial_status == STATUS_PENDING_PAYMENT and total_paise > 0:
            try:
                payment_info = create_payment_order(
                    amount_paise=total_paise,
                    order_id=order_id,
                    notes={"store_id": store_id, "tenant_id": tenant_id},
                )
                if payment_info.get("razorpay_order_id"):
                    cur.execute(
                        "UPDATE orders.orders SET razorpay_order_id = %s WHERE id = %s;",
                        (payment_info["razorpay_order_id"], order_id),
                    )
            except Exception as e:
                logger.error(f"Failed to create payment order for {order_id}: {e}")

        # 10. Emit order.placed Event into orders.outbox
        placed_payload = {
            "order_id": order_id,
            "tenant_id": tenant_id,
            "store_id": store_id,
            "customer_id": customer_id,
            "status": initial_status,
            "total_paise": total_paise,
            "total_amount_paise": total_paise,
            "fulfillment": fulfillment,
            "channel": channel,
            "item_count": len(order_items_data),
            "customer_name": (delivery_address or {}).get("name") or "Customer",
        }
        emit(
            conn,
            aggregate_type="order",
            aggregate_id=order_id,
            event_type="order.placed",
            payload=placed_payload,
            schema=OUTBOX_SCHEMA,
        )

    display_id = compute_order_display_id(store_slug, order_id, now)

    return {
        "order": {
            "id": order_id,
            "store_id": store_id,
            "store_slug": store_slug,
            "status": initial_status,
            "subtotal_paise": subtotal_paise,
            "delivery_fee_paise": delivery_fee_paise,
            "total_paise": total_paise,
            "payment_status": payment_status,
            "pickup_code": pickup_code,
            "display_id": display_id,
            "short_code": display_id,
            "expires_at": expires_at.isoformat() if expires_at else None,
            "items": order_items_data,
        },
        "payment": payment_info,
        "idempotent": False,
    }


def handle_payment_captured(
    conn,
    *,
    razorpay_order_id: str,
    payment_id: str,
    custom_order_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Handles successful payment capture from webhook or checkout callback.
    - If PENDING_PAYMENT: extends reservation by 24h, marks paid, transitions to CONFIRMED.
    - If EXPIRED (late payment): attempts re-reserve. If succeeds -> CONFIRMED; if fails -> FAILED_STOCK and refund.
    - If CANCELLED: triggers refund.
    """
    with conn.cursor() as cur:
        if custom_order_id:
            cur.execute("SELECT * FROM orders.orders WHERE id = %s FOR UPDATE;", (custom_order_id,))
        else:
            cur.execute("SELECT * FROM orders.orders WHERE razorpay_order_id = %s FOR UPDATE;", (razorpay_order_id,))
        order = cur.fetchone()

        if not order:
            logger.warning(f"Order not found for captured payment {payment_id} (rzp_order: {razorpay_order_id})")
            return {"status": "order_not_found"}

        order = dict(order)
        order_id = order["id"]
        current_status = order["status"]
        tenant_id = order["tenant_id"]
        store_id = order["store_id"]
        total_paise = order["total_paise"]

    # 1. Normal Flow: PENDING_PAYMENT -> CONFIRMED
    if current_status == STATUS_PENDING_PAYMENT:
        inventory_client.hold(conn, order_id=order_id, extend_by_minutes=1440)

        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE orders.orders
                SET payment_status = 'paid', razorpay_payment_id = %s, updated_at = now()
                WHERE id = %s;
                """,
                (payment_id, order_id),
            )

        updated_order = transition_order(
            conn,
            order_id=order_id,
            to_status=STATUS_CONFIRMED,
            actor_type=ACTOR_SYSTEM,
            note=f"Payment captured: {payment_id}",
        )
        return {"status": "confirmed", "order": updated_order}

    # 2. Late Payment: Order already EXPIRED
    elif current_status == STATUS_EXPIRED:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT product_id, qty FROM orders.order_items WHERE order_id = %s;",
                (order_id,),
            )
            items = [dict(r) for r in cur.fetchall()]

        try:
            inventory_client.reserve(
                conn,
                store_id=store_id,
                order_id=order_id,
                items=[{"product_id": it["product_id"], "qty": it["qty"]} for it in items],
                ttl_minutes=1440,
            )
            # Re-reservation succeeded
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE orders.orders
                    SET payment_status = 'paid', razorpay_payment_id = %s, updated_at = now()
                    WHERE id = %s;
                    """,
                    (payment_id, order_id),
                )
            updated_order = transition_order(
                conn,
                order_id=order_id,
                to_status=STATUS_CONFIRMED,
                actor_type=ACTOR_SYSTEM,
                note=f"Late payment captured; re-reservation successful: {payment_id}",
                allow_override=True,
            )
            return {"status": "confirmed_late", "order": updated_order}

        except InsufficientStockError:
            # Stock gone -> refund
            refund = refund_payment(
                payment_id=payment_id,
                amount_paise=total_paise,
                reason="Order expired and items no longer available in stock",
            )
            refund_status = "refunded" if str((refund or {}).get("status", "")).lower() == "processed" else "refund_pending"

            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE orders.orders
                    SET payment_status = %s, razorpay_payment_id = %s, updated_at = now()
                    WHERE id = %s;
                    """,
                    (refund_status, payment_id, order_id),
                )
            transition_order(
                conn,
                order_id=order_id,
                to_status=STATUS_FAILED_STOCK,
                actor_type=ACTOR_SYSTEM,
                note=f"Late payment captured but stock depleted; issued refund ({payment_id})",
                allow_override=True,
            )
            return {"status": "failed_stock_refunded", "order_id": order_id}

    # 3. Order was CANCELLED before payment captured
    elif current_status == STATUS_CANCELLED:
        refund = refund_payment(
            payment_id=payment_id,
            amount_paise=total_paise,
            reason="Order was cancelled prior to payment capture",
        )
        refund_status = "refunded" if str((refund or {}).get("status", "")).lower() == "processed" else "refund_pending"
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE orders.orders
                SET payment_status = %s, razorpay_payment_id = %s, updated_at = now()
                WHERE id = %s;
                """,
                (refund_status, payment_id, order_id),
            )
        return {"status": "cancelled_refunded", "order_id": order_id}

    return {"status": "noop", "order_id": order_id, "current_status": current_status}


def handle_payment_failed(
    conn,
    *,
    razorpay_order_id: str,
    payment_id: Optional[str] = None,
    error_desc: str = "Payment failed",
    custom_order_id: Optional[str] = None,
) -> None:
    """
    Handles payment failure notification from webhook or checkout callback.
    """
    with conn.cursor() as cur:
        if custom_order_id:
            cur.execute("SELECT id, tenant_id, store_id FROM orders.orders WHERE id = %s;", (custom_order_id,))
        else:
            cur.execute("SELECT id, tenant_id, store_id FROM orders.orders WHERE razorpay_order_id = %s;", (razorpay_order_id,))
        order = cur.fetchone()
        if not order:
            return

        order_id = order["id"]
        tenant_id = order["tenant_id"]
        store_id = order["store_id"]

        cur.execute(
            """
            INSERT INTO orders.order_events (order_id, tenant_id, store_id, from_status, to_status, actor_type, actor_id, note)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s);
            """,
            (order_id, tenant_id, store_id, "PENDING_PAYMENT", "PENDING_PAYMENT", ACTOR_SYSTEM, payment_id, f"Payment failed: {error_desc}"),
        )


def get_order_details(conn, order_id: str) -> Optional[Dict[str, Any]]:
    """
    Returns full details for an order including items and timeline.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT
                o.*,
                c.name AS customer_name,
                c.phone AS customer_phone,
                s.name AS store_name,
                s.slug AS store_slug,
                s.phone AS store_phone
            FROM orders.orders o
            LEFT JOIN identity.customers c ON c.id = o.customer_id
            LEFT JOIN identity.stores s ON s.id = o.store_id
            WHERE o.id = %s;
            """,
            (order_id,),
        )
        order = cur.fetchone()
        if not order:
            return None
        order = dict(order)

        display_id = compute_order_display_id(order.get("store_name") or order.get("store_slug"), order["id"], order.get("created_at"))
        order["display_id"] = display_id
        order["short_code"] = display_id

        cur.execute(
            """
            SELECT * FROM orders.order_items
            WHERE order_id = %s
            ORDER BY created_at ASC;
            """,
            (order_id,),
        )
        items = []
        for r in cur.fetchall():
            item_dict = dict(r)
            item_dict["product_name"] = item_dict.get("name_snapshot") or item_dict.get("product_name") or "Product"
            item_dict["total_paise"] = item_dict.get("line_total_paise") or (item_dict.get("unit_price_paise", 0) * item_dict.get("qty", 1))
            items.append(item_dict)
        order["items"] = items
        order["lines"] = items

        cur.execute(
            """
            SELECT * FROM orders.order_events
            WHERE order_id = %s
            ORDER BY created_at ASC;
            """,
            (order_id,),
        )
        order["timeline"] = [dict(r) for r in cur.fetchall()]

        # Customer rating for completed orders (Spec 16)
        try:
            cur.execute(
                """
                SELECT stars, tags, comment, store_reply, store_replied_at, created_at, updated_at
                FROM market.order_ratings
                WHERE order_id = %s;
                """,
                (order_id,),
            )
            rating_row = cur.fetchone()
            if rating_row:
                r_dict = dict(rating_row)
                if r_dict.get("created_at"):
                    r_dict["created_at"] = r_dict["created_at"].isoformat()
                if r_dict.get("updated_at"):
                    r_dict["updated_at"] = r_dict["updated_at"].isoformat()
                if r_dict.get("store_replied_at"):
                    r_dict["store_replied_at"] = r_dict["store_replied_at"].isoformat()
                order["rating"] = r_dict
            else:
                order["rating"] = None
        except Exception as e:
            logger.warning(f"Failed to fetch order rating for {order_id}: {e}")
            order["rating"] = None

        return order
