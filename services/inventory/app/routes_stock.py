"""
services.inventory.app.routes_stock
Stock Overview, Fix, Movements, and Batches endpoints (Spec 17 §5, Track C1)
Prefix: /api/stores/{store_id}/stock
"""

import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo
from fastapi import APIRouter, Depends, Path, Query
from pydantic import BaseModel, Field

from cartpilot_common.activity import emit as log_activity
from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction
from cartpilot_common.errors import ConflictError, ForbiddenError, NotFoundError, PlatformError
from cartpilot_common.pricing import line_total
from cartpilot_common.availability import compute_availability
from services.inventory.app.service import record_movement
from services.core.app.ops.forecasting import compute_sales_velocity

router = APIRouter(prefix="/api/stores/{store_id}/stock", tags=["Store Stock"])


class StockFixRequest(BaseModel):
    product_id: str
    mode: str = Field(..., pattern=r"^(counted|remove)$")
    qty: int = Field(..., ge=0)
    reason: Optional[str] = None
    client_txn_id: Optional[str] = None


def _format_qty(qty: int, unit: str) -> str:
    if unit in ("piece", "pcs"):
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


@router.get("/overview")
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
                    sp.product_id,
                    sp.name,
                    sp.brand,
                    sp.ean,
                    sp.unit,
                    i.category_id,
                    i.category_name,
                    sp.sku,
                    sp.price_paise,
                    sp.online_price_paise,
                    sp.mrp_paise,
                    sp.cost_paise,
                    sp.cost_unit_qty,
                    sp.listed,
                    sp.active,
                    sp.online_buffer,
                    sp.max_online_qty,
                    sp.pack_options,
                    sp.quick_weights,
                    COALESCE(sl.on_hand, 0) AS on_hand,
                    COALESCE(sl.reserved, 0) AS reserved
                FROM core.v_store_prices sp
                LEFT JOIN core.v_items i ON i.id = sp.product_id
                LEFT JOIN stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
                WHERE sp.store_id = %s;
                """,
                (store_id,),
            )
            raw_products = [dict(r) for r in cur.fetchall()]

            # Nearest expiry per product
            cur.execute(
                """
                SELECT product_id, MIN(expiry_date) AS nearest_expiry
                FROM batches
                WHERE store_id = %s AND current_qty > 0 AND expiry_date IS NOT NULL
                GROUP BY product_id;
                """,
                (store_id,),
            )
            expiries = {r["product_id"]: r["nearest_expiry"] for r in cur.fetchall()}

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
        v_info = velocity.get(pid, {})
        r["days_since_last_sale"] = v_info.get("days_since_last_sale")
        r["is_not_selling"] = bool(v_info.get("is_not_selling", False))
        r["ads"] = v_info.get("ads", 0.0)
        r["nearest_expiry"] = expiries.get(pid)

        avail = compute_availability(
            store=store_ctx.store,
            store_product=r,
            category=r,
            stock_level={"on_hand": r["on_hand"], "reserved": r["reserved"]},
            product=r,
        )
        r["available_qty"] = avail.available_qty
        r["availability_state"] = avail.state
        r["is_sellable_online"] = bool(getattr(avail, "sellable_online", False) or (avail.visible and avail.available_qty > 0))

        if not r.get("active"):
            tile_archived += 1
        else:
            if avail.state == "in_stock":
                tile_in_stock += 1
            elif avail.state == "few_left":
                tile_low += 1
            elif avail.state == "out_of_stock":
                tile_out += 1

            if r.get("is_not_selling"):
                tile_not_selling += 1

            if not r.get("listed"):
                tile_online_off += 1

            n_exp = r.get("nearest_expiry")
            if n_exp and (n_exp - today_date).days <= 7:
                tile_expiring += 1

        if can_see_cost and r.get("cost_paise") is not None and r["on_hand"] > 0:
            c_qty = int(r.get("cost_unit_qty") or 1)
            r["stock_value_at_cost_paise"] = line_total(r["on_hand"], r["cost_paise"], c_qty)
        else:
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


@router.post("/fix")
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
                SELECT sp.name, sp.unit, COALESCE(sl.on_hand, 0) AS on_hand, sp.cost_paise, sp.cost_unit_qty
                FROM core.v_store_prices sp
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

            record_movement(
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

            record_movement(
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


@router.get("/movements/{product_id}")
def get_stock_movements_for_product(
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
                FROM core.v_items p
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


@router.get("/batches/{product_id}")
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
