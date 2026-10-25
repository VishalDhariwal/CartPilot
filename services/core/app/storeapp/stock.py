import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo
from fastapi import APIRouter, Depends, Path, Query
from pydantic import BaseModel, Field

from cartpilot_common.activity import emit as log_activity
from backend.core.auth import StoreContext, require_store_access
from backend.core.db import transaction
from backend.core.errors import ConflictError, ForbiddenError, NotFoundError, PlatformError
from backend.core.outbox import emit
from backend.core.pricing import line_total
from backend.inventory.availability import compute_availability
from services.core.app.clients.inventory_client import inventory_client
from backend.ops_agent.forecasting import compute_sales_velocity

router = APIRouter(prefix="/api/stores/{store_id}", tags=["Store Stock"])


class StockFixRequest(BaseModel):
    product_id: str
    mode: str = Field(..., pattern=r"^(counted|remove)$")
    qty: int = Field(..., ge=0)
    reason: Optional[str] = None
    client_txn_id: Optional[str] = None


class BulkPriceRequest(BaseModel):
    product_ids: List[str] = Field(..., min_items=1)
    op: str = Field(..., pattern=r"^(set|add|pct)$")
    value: float  # For 'set' / 'add': in rupees (or paise if int); for 'pct': percentage (e.g. 5 for +5%)
    is_paise: bool = False
    apply_to: str = Field("both", pattern=r"^(counter|online|both)$")


def _format_qty(qty: int, unit: str) -> str:
    if unit == "piece":
        return f"{qty} pc{'s' if qty != 1 else ''}"
    big = "L" if unit == "ml" else "kg"
    small = "ml" if unit == "ml" else "g"
    if abs(qty) < 1000:
        return f"{qty} {small}"
    v = qty / 1000
    s = f"{v:.1f}" if qty % 100 == 0 else f"{v:.2f}"
    if s.endswith(".0"):
        s = s[:-2]
    return f"{s} {big}"


@router.get("/stock/overview")
def get_stock_overview(
    store_id: str = Path(...),
    filter: Optional[str] = Query("all", pattern=r"^(all|in_stock|low|out|not_selling|expiring|online_off|archived)$"),
    q: Optional[str] = Query(None),
    sort: Optional[str] = Query(None),
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=500),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Consolidated stock overview (Spec 11 §9.2).
    Returns filter tiles, availability, velocity, and pricing.
    """
    can_see_cost = store_ctx.role in ("owner", "manager")
    tz_name = store_ctx.store.get("timezone") or "Asia/Kolkata"
    try:
        tz = ZoneInfo(tz_name)
    except Exception:
        tz_name, tz = "Asia/Kolkata", ZoneInfo("Asia/Kolkata")
    today_date = datetime.now(timezone.utc).astimezone(tz).date()

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        velocity = compute_sales_velocity(conn, store_id=store_id, days=28)
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    p.id AS product_id,
                    p.name,
                    p.brand,
                    p.ean,
                    p.unit,
                    p.pack_size,
                    p.images,
                    c.id AS category_id,
                    c.name AS category_name,
                    c.restricted,
                    c.default_online_buffer,
                    c.few_left_threshold,
                    sp.store_sku AS sku,
                    sp.price_paise,
                    sp.online_price_paise,
                    sp.mrp_paise,
                    sp.cost_paise,
                    sp.cost_unit_qty,
                    sp.listed,
                    sp.active,
                    sp.online_buffer,
                    sp.max_online_qty,
                    sp.reorder_point,
                    sp.reorder_qty,
                    sp.price_unit_qty,
                    sp.pack_options,
                    sp.quick_weights,
                    COALESCE(sl.on_hand, 0) AS on_hand,
                    COALESCE(sl.reserved, 0) AS reserved,
                    (
                        SELECT MIN(b.expiry_date)
                        FROM batches b
                        WHERE b.store_id = sp.store_id AND b.product_id = sp.product_id AND b.current_qty > 0
                    ) AS nearest_expiry
                FROM store_products sp
                JOIN products p ON p.id = sp.product_id
                JOIN categories c ON c.id = p.category_id
                LEFT JOIN stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
                WHERE sp.store_id = %s
                ORDER BY p.name ASC;
                """,
                (store_id,),
            )
            raw_products = [dict(r) for r in cur.fetchall()]

    tile_in_stock = 0
    tile_low = 0
    tile_out = 0
    tile_not_selling = 0
    tile_expiring = 0
    tile_online_off = 0
    tile_archived = 0

    annotated = []
    for r in raw_products:
        pid = r["product_id"]
        is_active = bool(r.get("active"))

        if not is_active:
            tile_archived += 1
            annotated.append(r)
            continue

        avail = compute_availability(
            store=store_ctx.store,
            store_product=r,
            category=r,
            stock_level={"on_hand": r["on_hand"], "reserved": r["reserved"]},
            product=r,
        )
        r["availability_state"] = avail.state
        r["available_qty"] = avail.available_qty

        on_hand = r["on_hand"]
        if on_hand > 0:
            tile_in_stock += 1

        if avail.state == "few_left":
            tile_low += 1
        elif avail.state == "out_of_stock":
            tile_out += 1

        if not r.get("listed"):
            tile_online_off += 1

        n_exp = r.get("nearest_expiry")
        if n_exp:
            exp_days = (n_exp - today_date).days
            if exp_days <= 7:
                tile_expiring += 1

        v = velocity.get(pid, {})
        days_no_sale = v.get("days_since_last_sale")
        if days_no_sale is None:
            days_no_sale = v.get("days_in_stock_without_sale")
        r["days_since_last_sale"] = days_no_sale
        r["ads"] = float(v.get("ads") or 0.0)

        if on_hand > 0 and (days_no_sale is None or days_no_sale >= 30):
            tile_not_selling += 1
            r["is_not_selling"] = True
        else:
            r["is_not_selling"] = False

        c_paise = r.get("cost_paise")
        c_unit_qty = int(r.get("cost_unit_qty") or 1)
        if can_see_cost and c_paise is not None:
            r["stock_value_at_cost_paise"] = line_total(on_hand, c_paise, c_unit_qty)
        else:
            r["cost_paise"] = None
            r["cost_unit_qty"] = None
            r["stock_value_at_cost_paise"] = None

        annotated.append(r)

    # Filter logic
    filtered = []
    for item in annotated:
        if q:
            term = q.strip().lower()
            name_m = term in (item["name"] or "").lower()
            brand_m = term in (item["brand"] or "").lower()
            ean_m = term in (item["ean"] or "").lower()
            sku_m = term in (item.get("sku") or "").lower()
            if not (name_m or brand_m or ean_m or sku_m):
                continue

        f = filter.lower() if filter else "all"
        if f == "archived":
            if item.get("active"):
                continue
        else:
            if not item.get("active"):
                continue

        if f == "low" and item.get("availability_state") != "few_left":
            continue
        elif f == "out" and item.get("availability_state") != "out_of_stock":
            continue
        elif f == "in_stock" and (item.get("on_hand") or 0) <= 0:
            continue
        elif f == "not_selling" and not item.get("is_not_selling"):
            continue
        elif f == "online_off" and item.get("listed"):
            continue
        elif f == "expiring":
            n_exp = item.get("nearest_expiry")
            if not n_exp or (n_exp - today_date).days > 7:
                continue

        filtered.append(item)

    # Sorting
    if sort == "value" and can_see_cost:
        filtered.sort(key=lambda x: (x.get("stock_value_at_cost_paise") or 0), reverse=True)
    elif sort == "status":
        state_order = {"out_of_stock": 0, "few_left": 1, "in_stock": 2}
        filtered.sort(key=lambda x: (state_order.get(x["availability_state"], 3), x["name"]))
    else:
        filtered.sort(key=lambda x: x["name"])

    total = len(filtered)
    offset = (page - 1) * limit
    paged_items = filtered[offset : offset + limit]

    for item in paged_items:
        if item.get("nearest_expiry"):
            item["nearest_expiry"] = item["nearest_expiry"].isoformat()

    return {
        "tiles": {
            "in_stock": tile_in_stock,
            "low": tile_low,
            "out": tile_out,
            "not_selling": tile_not_selling,
            "expiring": tile_expiring,
            "online_off": tile_online_off,
            "archived": tile_archived,
        },
        "items": paged_items,
        "total": total,
    }


@router.post("/stock/fix")
def fix_stock(
    req: StockFixRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Stock count fix or removal (Spec 11 §9.1/9.2).
    mode 'counted' sets stock to target qty via ADJUSTMENT_COUNT.
    mode 'remove' writes off qty as DAMAGE or EXPIRY.
    """
    client_key = req.client_txn_id or str(uuid.uuid4())
    reason_clean = (req.reason or "").strip() or ("Stock count" if req.mode == "counted" else "Removed from stock")

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT p.name, p.unit, COALESCE(sl.on_hand, 0) AS on_hand, sp.cost_paise, sp.cost_unit_qty
                FROM store_products sp
                JOIN products p ON p.id = sp.product_id
                LEFT JOIN stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
                WHERE sp.store_id = %s AND sp.product_id = %s;
                """,
                (store_id, req.product_id),
            )
            prod = cur.fetchone()
            if not prod:
                raise NotFoundError("Product not found in this store")

        prod_name = prod["name"]
        prod_unit = prod["unit"]
        current_on_hand = int(prod["on_hand"])
        cost_paise = prod.get("cost_paise")
        cost_unit_qty = int(prod.get("cost_unit_qty") or 1)

        if req.mode == "counted":
            target_qty = req.qty
            delta = target_qty - current_on_hand
            if delta == 0:
                return {"message": "Stock already matches counted level", "on_hand": target_qty}

            inventory_client.record_movement(
                conn,
                tenant_id=store_ctx.tenant_id,
                store_id=store_id,
                product_id=req.product_id,
                qty_delta=delta,
                type="ADJUSTMENT_COUNT",
                idempotency_key=f"fix_count:{client_key}",
                actor_type="staff",
                actor_id=store_ctx.user_id,
                reason=reason_clean,
                unit_cost_paise=cost_paise,
                cost_unit_qty=cost_unit_qty,
                allow_negative=True,
            )
            actor = store_ctx.user_name or ("Owner" if store_ctx.role == "owner" else "Staff")
            delta_str = ("+" if delta > 0 else "") + _format_qty(delta, prod_unit)
            log_activity(
                conn,
                store_ctx,
                action="stock_count",
                summary=f"{actor} counted {prod_name}: {delta_str} (to {_format_qty(target_qty, prod_unit)})",
                amount_paise=abs(line_total(delta, cost_paise, cost_unit_qty)) if cost_paise else None,
                entity_type="product",
                entity_id=req.product_id,
            )
            return {"message": "Stock count recorded", "on_hand": target_qty}

        else:
            # remove mode
            remove_qty = abs(req.qty)
            if remove_qty == 0:
                raise PlatformError("Quantity to remove must be greater than zero")
            m_type = "EXPIRED" if "expire" in reason_clean.lower() else "DAMAGE"

            inventory_client.record_movement(
                conn,
                tenant_id=store_ctx.tenant_id,
                store_id=store_id,
                product_id=req.product_id,
                qty_delta=-remove_qty,
                type=m_type,
                idempotency_key=f"fix_remove:{client_key}",
                actor_type="staff",
                actor_id=store_ctx.user_id,
                reason=reason_clean,
                unit_cost_paise=cost_paise,
                cost_unit_qty=cost_unit_qty,
                allow_negative=True,
            )
            actor = store_ctx.user_name or ("Owner" if store_ctx.role == "owner" else "Staff")
            rem_str = _format_qty(remove_qty, prod_unit)
            val_removed = line_total(remove_qty, cost_paise, cost_unit_qty) if cost_paise else None
            log_activity(
                conn,
                store_ctx,
                action="stock_fix",
                summary=f"{actor} fixed {prod_name}: −{rem_str} ({reason_clean})",
                amount_paise=val_removed,
                entity_type="product",
                entity_id=req.product_id,
            )
            new_level = current_on_hand - remove_qty
            return {"message": "Stock removal recorded", "on_hand": new_level}


@router.post("/catalog/products/bulk-price")
@router.post("/stock/bulk-price")
def bulk_change_prices(
    req: BulkPriceRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Bulk price updates with atomic all-or-nothing MRP validation (Spec 11 §9.2).
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT sp.product_id, sp.price_paise, sp.online_price_paise, sp.mrp_paise, sp.price_unit_qty, p.name
                FROM store_products sp
                JOIN products p ON p.id = sp.product_id
                WHERE sp.store_id = %s AND sp.product_id = ANY(%s)
                FOR UPDATE;
                """,
                (store_id, req.product_ids),
            )
            products = cur.fetchall()
            if not products:
                raise NotFoundError("No matching products found")

            planned_updates = []
            for p in products:
                pid = p["product_id"]
                name = p["name"]
                mrp = p["mrp_paise"]
                curr_counter = p["price_paise"]
                curr_online = p["online_price_paise"] if p["online_price_paise"] is not None else curr_counter

                def _compute_new(curr: int) -> int:
                    if req.op == "set":
                        return int(req.value if req.is_paise else round(req.value * 100))
                    elif req.op == "add":
                        delta = int(req.value if req.is_paise else round(req.value * 100))
                        return max(1, curr + delta)
                    elif req.op == "pct":
                        mult = 1.0 + (req.value / 100.0)
                        return max(1, int(round(curr * mult)))
                    return curr

                new_counter = curr_counter
                new_online = curr_online

                if req.apply_to in ("counter", "both"):
                    new_counter = _compute_new(curr_counter)
                if req.apply_to in ("online", "both"):
                    new_online = _compute_new(curr_online)

                # Validate MRP
                if mrp:
                    if new_counter > mrp:
                        raise ConflictError(
                            f"New counter price ₹{new_counter/100:.2f} exceeds MRP ₹{mrp/100:.2f} for '{name}'",
                            code="PRICE_ABOVE_MRP",
                        )
                    if new_online > mrp:
                        raise ConflictError(
                            f"New online price ₹{new_online/100:.2f} exceeds MRP ₹{mrp/100:.2f} for '{name}'",
                            code="PRICE_ABOVE_MRP",
                        )

                planned_updates.append((pid, name, curr_counter, new_counter, curr_online, new_online))

            # Apply updates
            for pid, name, c_old, c_new, o_old, o_new in planned_updates:
                cur.execute(
                    """
                    UPDATE store_products
                    SET price_paise = %s, online_price_paise = %s, updated_at = now()
                    WHERE store_id = %s AND product_id = %s;
                    """,
                    (c_new, o_new, store_id, pid),
                )
                emit(
                    conn,
                    "listing",
                    f"{store_id}:{pid}",
                    "listing.changed",
                    {"store_id": store_id, "tenant_id": store_ctx.tenant_id, "product_id": pid},
                )

        actor = store_ctx.user_name or ("Owner" if store_ctx.role == "owner" else "Manager")
        log_activity(
            conn,
            store_ctx,
            action="price_change",
            summary=f"{actor} updated prices for {len(planned_updates)} items ({req.op} {req.value})",
            entity_type="bulk_price",
            entity_id=None,
        )

    return {"message": f"Successfully updated prices for {len(planned_updates)} products", "count": len(planned_updates)}


@router.get("/stock/movements/{product_id}")
def get_stock_movements(
    product_id: str = Path(...),
    store_id: str = Path(...),
    limit: int = Query(20, ge=1, le=100),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Returns last 20 ledger movements in plain words (Spec 11 §9.1 Item panel).
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT p.name, p.unit
                FROM products p
                WHERE p.id = %s;
                """,
                (product_id,),
            )
            p_row = cur.fetchone()
            if not p_row:
                raise NotFoundError("Product not found")
            unit = p_row["unit"]

            cur.execute(
                """
                SELECT
                    sm.id, sm.qty_delta, sm.type, sm.ref_type, sm.ref_id, sm.reason,
                    sm.actor_type, sm.actor_id, sm.created_at, sm.occurred_at,
                    u.name AS actor_name
                FROM stock_movements sm
                LEFT JOIN identity.v_staff_names u ON u.id = sm.actor_id
                WHERE sm.store_id = %s AND sm.product_id = %s
                ORDER BY sm.created_at DESC
                LIMIT %s;
                """,
                (store_id, product_id, limit),
            )
            rows = [dict(r) for r in cur.fetchall()]

    movements = []
    for r in rows:
        delta = r["qty_delta"]
        delta_str = ("+" if delta > 0 else "") + _format_qty(delta, unit)
        m_type = r["type"]
        actor = r.get("actor_name") or ("Staff" if r["actor_type"] == "staff" else "System")

        if m_type == "SALE_POS":
            plain = f"Sold at counter {delta_str}"
        elif m_type == "SALE_ONLINE":
            plain = f"Online order {delta_str}"
        elif m_type == "RECEIPT":
            plain = f"Received stock {delta_str}"
        elif m_type == "RETURN":
            plain = f"Customer returned {delta_str}"
        elif m_type == "DAMAGE":
            plain = f"Written off damaged {delta_str}"
        elif m_type == "EXPIRED":
            plain = f"Written off expired {delta_str}"
        elif m_type == "ADJUSTMENT_COUNT":
            plain = f"{actor} fixed stock {delta_str}"
        else:
            plain = f"{m_type} {delta_str}"

        if r.get("reason"):
            plain += f" ({r['reason']})"

        movements.append({
            "id": r["id"],
            "plain_text": plain,
            "qty_delta": delta,
            "qty_delta_formatted": delta_str,
            "type": m_type,
            "time": (r.get("occurred_at") or r["created_at"]).isoformat(),
        })

    return {"product_id": product_id, "movements": movements}


@router.get("/stock/batches/{product_id}")
def get_stock_batches(
    product_id: str = Path(...),
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Returns batches with expiry date and remaining quantity for product."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT b.id, b.batch_number, b.expiry_date, b.initial_qty AS qty_received, b.current_qty AS qty_remaining, b.cost_paise AS unit_cost_paise, b.created_at AS received_at
                FROM batches b
                WHERE b.store_id = %s AND b.product_id = %s AND b.current_qty > 0
                ORDER BY b.expiry_date ASC NULLS LAST;
                """,
                (store_id, product_id),
            )
            rows = [dict(r) for r in cur.fetchall()]
            for r in rows:
                if r.get("expiry_date"):
                    r["expiry_date"] = r["expiry_date"].isoformat()
                if r.get("received_at"):
                    r["received_at"] = r["received_at"].isoformat()

    return {"product_id": product_id, "batches": rows}
