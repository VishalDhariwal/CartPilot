import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from cartpilot_common.db import transaction
from cartpilot_common.errors import ConflictError, InsufficientStockError, NotFoundError, PlatformError
from cartpilot_common.ids import new_id
from cartpilot_common.outbox import emit
from services.core.app.clients.inventory_client import inventory_client
import json
from cartpilot_common.pricing import (
    calculate_tax_breakdown,
    line_total as calc_line_total,
)
from cartpilot_common.availability import LOOSE_UNITS, normalize_pack_options, pack_label as make_pack_label
from cartpilot_common.marketplace.search import haversine_distance_km, is_open_at, is_store_currently_open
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


def compute_order_display_id(store_name_or_slug: Optional[str], order_id: str) -> str:
    """
    Conventional order ID format: <store_initials>_<9_digit_number>
    e.g. ssk_989742514
    """
    import re, zlib
    raw = store_name_or_slug or "ord"
    words = re.sub(r'[^a-zA-Z0-9]', ' ', str(raw)).split()
    if len(words) >= 2:
        prefix = "".join(w[0] for w in words).lower()[:4]
    elif len(words) == 1:
        prefix = words[0][:3].lower()
    else:
        prefix = "ord"
    num = (zlib.crc32(order_id.encode()) % 900000000) + 100000000
    return f"{prefix}_{num}"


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
    Creates a new customer order with inventory reservation and authoritative price calculation (§9.3).
    - Never trusts client pricing (recalculates from store_products).
    - Reserves stock atomically using reserve_items.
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
            FROM orders
            WHERE customer_id = %s AND idempotency_key = %s;
            """,
            (customer_id, idempotency_key),
        )
        existing = cur.fetchone()
        if existing:
            return {"order": dict(existing), "idempotent": True}

        # 2. Store validation reading strictly from store columns (C3 & C4)
        cur.execute(
            """
            SELECT
                id, tenant_id, name, lat, lng, status, settings,
                timezone, opening_hours, fulfillment_modes,
                delivery_radius_km, delivery_fee_paise, min_order_paise
            FROM stores
            WHERE slug = %s AND status = 'live';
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

        # Operating hours check (C4)
        is_open, hours_status = is_open_at(store.get("opening_hours"), store.get("timezone", "Asia/Kolkata"))
        if not is_open and not slot_start:
            raise ConflictError(f"Store '{store['name']}' is currently closed for instant orders ({hours_status})")

        # Scheduled orders: the slot must be in the future and inside the store's opening hours
        # (both start and end), checked in the store's own timezone.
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
                # check one minute before the end so a slot ending exactly at closing time is allowed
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

        if fulfillment not in modes:
            raise ConflictError(f"Store does not support '{fulfillment}' fulfillment")

        # Delivery validation and fee strictly from store columns (C3)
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

        # 3. Load Store Products & Recalculate Authoritative Pricing & Taxes (C18)
        product_ids = [it["product_id"] for it in items]
        cur.execute(
            """
            SELECT
                sp.product_id,
                sp.price_paise,
                sp.online_price_paise,
                sp.tax_rate_bps,
                sp.price_unit_qty,
                sp.cost_paise,
                sp.cost_unit_qty,
                sp.pack_options,
                sp.listed,
                sp.active,
                p.name,
                p.unit
            FROM store_products sp
            JOIN products p ON p.id = sp.product_id
            WHERE sp.store_id = %s AND sp.product_id = ANY(%s);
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
            if not sp or not sp["active"] or not sp["listed"]:
                raise ConflictError(f"Product '{pid}' is not available at this store")

            # Determine price: online_price_paise takes precedence for online orders
            unit_price = sp["online_price_paise"] if sp["online_price_paise"] is not None else sp["price_paise"]
            price_unit_qty = sp.get("price_unit_qty") or 1

            if sp["unit"] in LOOSE_UNITS:
                # Loose goods online are sold only in the store's pack sizes: qty = number of packs.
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
                qty = count * pack_qty  # grams/ml to reserve and ship
                # Price per pack first, then x count, so "2 x 500 g" costs exactly 2 x the 500 g price shown
                line_total = count * calc_line_total(pack_qty, unit_price, price_unit_qty)
                pack_label = f"{count} x {make_pack_label(pack_qty, sp['unit'])}"
            else:
                qty = count
                line_total = calc_line_total(qty, unit_price, price_unit_qty)
                pack_label = None
            subtotal_paise += line_total

            # GST inclusive calculation (C18 & Spec 09)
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

        # Minimum order check strictly from stores column (C3)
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
            pickup_code = generate_pickup_code()
        else:
            initial_status = STATUS_PENDING_PAYMENT
            payment_status = "unpaid"
            ttl_minutes = int(settings.get("payment_ttl_minutes", 15))
            expires_at = now + timedelta(minutes=ttl_minutes)
            pickup_code = None

        # 5. Reserve Items via Single Writer (All-or-Nothing)
        # Raises InsufficientStockError if short
        inventory_client.reserve(
            conn,
            store_id=store_id,
            order_id=order_id,
            items=reserve_requests,
            ttl_minutes=ttl_minutes,
        )

        # 6. Insert Order Record
        cur.execute(
            """
            INSERT INTO orders (
                id, tenant_id, store_id, customer_id, channel, fulfillment,
                status, subtotal_paise, delivery_fee_paise, total_paise,
                payment_status, pickup_code, delivery_address, slot_start, slot_end,
                expires_at, idempotency_key
            )
            VALUES (
                %s, %s, %s, %s, %s, %s,
                %s, %s, %s, %s,
                %s, %s, %s, %s, %s,
                %s, %s
            );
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
                None if not delivery_address else json.dumps(delivery_address),
                slot_start,
                slot_end,
                expires_at,
                idempotency_key,
            ),
        )

        # 7. Insert Order Items
        for itm in order_items_data:
            cur.execute(
                """
                INSERT INTO order_items (
                    id, order_id, tenant_id, product_id, name_snapshot, qty,
                    unit_price_paise, line_total_paise, tax_paise, price_unit_qty, pack_label,
                    cost_paise, cost_unit_qty
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s);
                """,
                (
                    itm["id"],
                    order_id,
                    tenant_id,
                    itm["product_id"],
                    itm["name_snapshot"],
                    itm["qty"],
                    itm["unit_price_paise"],
                    itm["line_total_paise"],
                    itm["tax_paise"],
                    itm["price_unit_qty"],
                    itm["pack_label"],
                    itm["cost_paise"],
                    itm["cost_unit_qty"],
                ),
            )

        # 8. Insert Initial Order Event
        cur.execute(
            """
            INSERT INTO order_events (order_id, tenant_id, from_status, to_status, actor_type, actor_id, note)
            VALUES (%s, %s, NULL, %s, %s, %s, %s);
            """,
            (order_id, tenant_id, initial_status, ACTOR_CUSTOMER, customer_id, "Order placed"),
        )

    # 9. Emit Outbox Event
    emit(
        conn,
        aggregate_type="order",
        aggregate_id=order_id,
        event_type="order.created",
        payload={
            "order_id": order_id,
            "tenant_id": tenant_id,
            "store_id": store_id,
            "total_paise": total_paise,
            "status": initial_status,
        },
    )

    # 10. Payment Order Initialization (for online checkout)
    payment_info = None
    if fulfillment in ("pickup", "delivery"):
        try:
            payment_info = create_payment_order(
                amount_paise=total_paise,
                order_id=order_id,
                notes={"store_id": store_id, "customer_id": customer_id or ""},
            )
            # Store razorpay_order_id
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE orders SET razorpay_order_id = %s WHERE id = %s;",
                    (payment_info["razorpay_order_id"], order_id),
                )
        except Exception as e:
            logger.error(f"Failed to generate payment order for {order_id}: {e}")
            # Release reservations and cancel order if payment init fails
            inventory_client.release(conn, order_id=order_id, to_status="cancelled", reason="Payment gateway init failed")
            with conn.cursor() as cur:
                cur.execute("UPDATE orders SET status = 'CANCELLED' WHERE id = %s;", (order_id,))
            raise PlatformError(f"Could not initialize payment: {e}")

    display_id = compute_order_display_id(store_slug, order_id)

    return {
        "order": {
            "id": order_id,
            "store_id": store_id,
            "store_slug": store_slug,
            "fulfillment": fulfillment,
            "status": initial_status,
            "subtotal_paise": subtotal_paise,
            "delivery_fee_paise": delivery_fee_paise,
            "total_paise": total_paise,
            "total_tax_paise": total_tax_paise,
            "cgst_paise": total_cgst_paise,
            "sgst_paise": total_sgst_paise,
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
        # Find order
        if custom_order_id:
            cur.execute("SELECT * FROM orders WHERE id = %s FOR UPDATE;", (custom_order_id,))
        else:
            cur.execute("SELECT * FROM orders WHERE razorpay_order_id = %s FOR UPDATE;", (razorpay_order_id,))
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
        # Extend reservations by 24h
        inventory_client.hold(conn, order_id=order_id, extend_by_minutes=1440)

        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE orders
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
        return {"status": "confirmed", "order_id": order_id}

    # 2. Late Payment Edge Case: Order was EXPIRED while payment was in-flight
    elif current_status == STATUS_EXPIRED:
        logger.warning(f"Late payment captured for expired order {order_id}. Attempting re-reserve...")
        with conn.cursor() as cur:
            cur.execute("SELECT product_id, qty FROM order_items WHERE order_id = %s;", (order_id,))
            items = cur.fetchall()

        try:
            # Attempt re-reservation
            inventory_client.reserve(
                conn,
                store_id=store_id,
                order_id=order_id,
                items=[{"product_id": it["product_id"], "qty": it["qty"]} for it in items],
                ttl_minutes=1440, # 24 hours
            )
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE orders SET payment_status = 'paid', razorpay_payment_id = %s WHERE id = %s;",
                    (payment_id, order_id),
                )
            transition_order(
                conn,
                order_id=order_id,
                to_status=STATUS_CONFIRMED,
                actor_type=ACTOR_SYSTEM,
                note="Re-reserved after late payment",
            )
            return {"status": "re_reserved_and_confirmed", "order_id": order_id}
        except InsufficientStockError:
            logger.error(f"Re-reserve failed for expired order {order_id} (stock gone). Refunding...")
            refund_payment(payment_id=payment_id, amount_paise=total_paise, reason="Stock unavailable on late payment")
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE orders SET payment_status = 'refund_pending', razorpay_payment_id = %s WHERE id = %s;",
                    (payment_id, order_id),
                )
            transition_order(
                conn,
                order_id=order_id,
                to_status=STATUS_FAILED_STOCK,
                actor_type=ACTOR_SYSTEM,
                note="Stock unavailable; refund initiated",
            )
            return {"status": "failed_stock_refunded", "order_id": order_id}

    # 3. Cancelled Order: Refund customer
    elif current_status in (STATUS_CANCELLED, STATUS_FAILED_STOCK):
        logger.warning(f"Payment received for cancelled/failed order {order_id}. Refunding...")
        refund_payment(payment_id=payment_id, amount_paise=total_paise, reason="Payment received for cancelled order")
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE orders SET payment_status = 'refund_pending', razorpay_payment_id = %s WHERE id = %s;",
                (payment_id, order_id),
            )
        return {"status": "refunded", "order_id": order_id}

    return {"status": "ignored", "order_id": order_id}


def handle_payment_failed(
    conn,
    *,
    razorpay_order_id: str,
    payment_id: Optional[str] = None,
    error_desc: str = "Payment failed",
    custom_order_id: Optional[str] = None,
) -> None:
    """
    Logs payment failure event without prematurely cancelling order (allows retry before TTL).
    """
    with conn.cursor() as cur:
        if custom_order_id:
            cur.execute("SELECT id, tenant_id FROM orders WHERE id = %s;", (custom_order_id,))
        else:
            cur.execute("SELECT id, tenant_id FROM orders WHERE razorpay_order_id = %s;", (razorpay_order_id,))
        order = cur.fetchone()
        if order:
            cur.execute(
                """
                INSERT INTO order_events (order_id, tenant_id, from_status, to_status, actor_type, note)
                VALUES (%s, %s, 'PAYMENT_FAILED', 'PAYMENT_FAILED', %s, %s);
                """,
                (order["id"], order["tenant_id"], ACTOR_SYSTEM, f"Payment failed: {error_desc}"),
            )


def get_order_details(conn, order_id: str, customer_id: Optional[str] = None) -> Dict[str, Any]:
    """
    Retrieves complete order details including items, timeline events, and store contact.
    """
    with conn.cursor() as cur:
        query = """
            SELECT
                o.*,
                s.name as store_name,
                s.slug as store_slug,
                s.phone as store_phone,
                s.address_line as store_address,
                s.lat as store_lat,
                s.lng as store_lng
            FROM orders o
            LEFT JOIN identity.stores s ON s.id = o.store_id
            WHERE o.id = %s
        """
        params = [order_id]
        if customer_id:
            query += " AND o.customer_id = %s"
            params.append(customer_id)

        cur.execute(query, tuple(params))
        order = cur.fetchone()
        if not order:
            raise NotFoundError(f"Order '{order_id}' not found")
        order = dict(order)

        # Load items
        cur.execute(
            """
            SELECT id, product_id, name_snapshot, qty, unit_price_paise, line_total_paise
            FROM order_items
            WHERE order_id = %s
            ORDER BY id ASC;
            """,
            (order_id,),
        )
        items = []
        for r in cur.fetchall():
            it = dict(r)
            it["product_name"] = it.get("name_snapshot") or "Product"
            it["total_paise"] = it.get("line_total_paise") or (it.get("unit_price_paise", 0) * it.get("qty", 1))
            items.append(it)
        order["items"] = items
        order["lines"] = items

        # Load events
        cur.execute(
            """
            SELECT id, from_status, to_status, actor_type, note, created_at
            FROM order_events
            WHERE order_id = %s
            ORDER BY created_at ASC;
            """,
            (order_id,),
        )
        events = [dict(e) for e in cur.fetchall()]

        # Load rating if submitted (Spec 13 §3)
        cur.execute(
            """
            SELECT stars, tags, comment, store_reply, store_replied_at, created_at, updated_at
            FROM order_ratings
            WHERE order_id = %s;
            """,
            (order_id,),
        )
        r = cur.fetchone()
        order["rating"] = dict(r) if r else None

        # Load issues (Spec 13 §4)
        cur.execute(
            """
            SELECT id, kind, item_ids, message, status, resolution, store_note, created_at
            FROM order_issues
            WHERE order_id = %s
            ORDER BY created_at DESC;
            """,
            (order_id,),
        )
        order["issues"] = [dict(iss) for iss in cur.fetchall()]

    for it in items:
        it["product_name"] = it.get("name_snapshot") or "Product"
        it["total_paise"] = it.get("line_total_paise") or (it.get("unit_price_paise", 0) * it.get("qty", 1))

    order["items"] = items
    order["lines"] = items
    order["events"] = events
    display_id = compute_order_display_id(order.get("store_name") or order.get("store_slug"), order["id"])
    order["display_id"] = display_id
    order["short_code"] = display_id
    return order
