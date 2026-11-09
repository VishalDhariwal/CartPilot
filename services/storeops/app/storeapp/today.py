import math
import time
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo
from fastapi import APIRouter, Depends, Path, Query

from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction
from cartpilot_common.pricing import line_total
from cartpilot_common.availability import compute_availability
from services.storeops.app.ops.forecasting import compute_sales_velocity, compute_safety_stock
from services.storeops.app.ops.service import get_or_create_policy
from services.storeops.app.storeapp.inventory.stockout_risk import RiskStatus, classify_stockout_risk
from services.storeops.app.storeapp.brief import build_today_brief

router = APIRouter(prefix="/api/stores/{store_id}", tags=["Store Today"])

# 15s in-process cache per store
_TODAY_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}


def bust_today_cache(store_id: str) -> None:
    _TODAY_CACHE.pop(store_id, None)


def _format_qty_helper(qty: int, unit: str) -> str:
    if unit == "piece":
        return f"{qty} pc{'s' if qty != 1 else ''}"
    big = "L" if unit == "ml" else "kg"
    small = "ml" if unit == "ml" else "g"
    if abs(qty) < 1000:
        return f"{qty} {small}"
    v = qty / 1000
    formatted = f"{v:.1f}" if qty % 100 == 0 else f"{v:.2f}"
    if formatted.endswith(".0"):
        formatted = formatted[:-2]
    return f"{formatted} {big}"


def format_waiting_time(minutes: int) -> str:
    if minutes < 60:
        return f"{minutes} min"
    hours = minutes // 60
    rem_min = minutes % 60
    if hours < 24:
        return f"{hours}h {rem_min}m" if rem_min else f"{hours}h"
    days = hours // 24
    rem_hours = hours % 24
    return f"{days}d {rem_hours}h" if rem_hours else f"{days}d"


def format_rupees_paise_helper(paise: int) -> str:
    rs = paise / 100.0
    if rs >= 100000:
        lakhs = rs / 100000.0
        formatted = f"{lakhs:.2f}".rstrip("0").rstrip(".")
        return f"₹{formatted} L"
    return f"₹{int(rs):,}"


@router.get("/today")
def get_store_today(
    store_id: str = Path(...),
    refresh: bool = Query(False),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Unified Today dashboard endpoint (Spec 11 §5.2).
    Cached per store for 15s. Respects role permissions (masks money for unauthorized staff).
    """
    settings = store_ctx.store.get("settings") or {}
    staff_can_see_money = bool(settings.get("staff_can_see_money", False))
    can_see_money = store_ctx.role in ("owner", "manager") or staff_can_see_money

    cached = _TODAY_CACHE.get(store_id)
    now_ts = time.time()
    if not refresh and cached and (now_ts - cached[0]) < 15.0:
        data = dict(cached[1])
        # Mask money fields if viewer cannot see money
        if not can_see_money:
            data["today"] = {
                **data.get("today", {}),
                "sales_paise": None,
                "counter_paise": None,
                "online_paise": None,
                "refunds_paise": None,
                "avg_bill_paise": None,
                "profit_paise": None,
                "profit_cost_coverage_pct": None,
                "vs_same_weekday_pct": None,
            }
            data["not_selling"] = []
            data["top_selling_today"] = [
                {**it, "gross_sales_paise": None, "gross_sales_rupees": None}
                for it in data.get("top_selling_today", [])
            ]
        data["viewer"] = {
            "role": store_ctx.role,
            "can_see_money": can_see_money,
            "name": store_ctx.user_name or ("Owner" if store_ctx.role == "owner" else "Staff"),
        }
        return data

    tz_name = store_ctx.store.get("timezone") or "Asia/Kolkata"
    try:
        tz = ZoneInfo(tz_name)
    except Exception:
        tz_name, tz = "Asia/Kolkata", ZoneInfo("Asia/Kolkata")

    now_utc = datetime.now(timezone.utc)
    now_local = now_utc.astimezone(tz)
    today_date = now_local.date()
    yesterday_date = today_date - timedelta(days=1)
    weekday_names = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
    current_weekday_name = weekday_names[today_date.weekday()]

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            # 1. Counter Sales today
            cur.execute(
                """
                SELECT
                    COALESCE(SUM(total_paise), 0) AS counter_paise,
                    COUNT(*) AS bills
                FROM pos.v_sales
                WHERE store_id = %s
                  AND status <> 'voided'
                  AND (sold_at AT TIME ZONE %s)::date = %s;
                """,
                (store_id, tz_name, today_date),
            )
            cs_row = cur.fetchone()
            counter_paise = int(cs_row["counter_paise"] or 0)
            bills_count = int(cs_row["bills"] or 0)
            avg_bill_paise = (counter_paise // bills_count) if bills_count > 0 else 0

            # 2. Refunds today
            cur.execute(
                """
                SELECT COALESCE(SUM(refund_paise), 0) AS refunds_paise
                FROM pos.v_returns
                WHERE store_id = %s
                  AND (created_at AT TIME ZONE %s)::date = %s;
                """,
                (store_id, tz_name, today_date),
            )
            refunds_paise = int(cur.fetchone()["refunds_paise"] or 0)

            # 3. Online completed sales today
            cur.execute(
                """
                SELECT COALESCE(SUM(total_paise), 0) AS online_paise
                FROM orders.v_orders
                WHERE store_id = %s
                  AND status = 'COMPLETED'
                  AND (COALESCE(updated_at, created_at) AT TIME ZONE %s)::date = %s;
                """,
                (store_id, tz_name, today_date),
            )
            online_paise = int(cur.fetchone()["online_paise"] or 0)
            sales_today_paise = counter_paise + online_paise - refunds_paise

            # 4. Profit calculation for today
            # POS lines with known cost
            cur.execute(
                """
                SELECT
                    psi.qty,
                    psi.line_total_paise,
                    psi.discount_paise,
                    psi.cost_paise,
                    psi.cost_unit_qty
                FROM pos.v_sale_lines psi
                JOIN pos.v_sales ps ON ps.id = psi.pos_sale_id
                WHERE ps.store_id = %s
                  AND ps.status <> 'voided'
                  AND (ps.sold_at AT TIME ZONE %s)::date = %s;
                """,
                (store_id, tz_name, today_date),
            )
            pos_lines = cur.fetchall()

            # Online lines with known cost for today's completed orders
            cur.execute(
                """
                SELECT
                    oi.qty,
                    oi.line_total_paise,
                    oi.cost_paise,
                    oi.cost_unit_qty
                FROM orders.v_order_lines oi
                JOIN orders.v_orders o ON o.id = oi.order_id
                WHERE o.store_id = %s
                  AND o.status = 'COMPLETED'
                  AND (COALESCE(o.updated_at, o.created_at) AT TIME ZONE %s)::date = %s;
                """,
                (store_id, tz_name, today_date),
            )
            online_lines = cur.fetchall()

            total_rev_known = 0
            total_rev_all = 0
            gross_profit = 0

            for pl in pos_lines:
                net_rev = pl["line_total_paise"] - (pl["discount_paise"] or 0)
                total_rev_all += net_rev
                c_paise = pl["cost_paise"]
                if c_paise is not None:
                    total_rev_known += net_rev
                    cost = line_total(pl["qty"], c_paise, pl["cost_unit_qty"] or 1)
                    gross_profit += (net_rev - cost)

            for ol in online_lines:
                rev = ol["line_total_paise"]
                total_rev_all += rev
                c_paise = ol["cost_paise"]
                if c_paise is not None:
                    total_rev_known += rev
                    cost = line_total(ol["qty"], c_paise, ol["cost_unit_qty"] or 1)
                    gross_profit += (rev - cost)

            coverage_pct = round((total_rev_known / total_rev_all * 100), 1) if total_rev_all > 0 else None

            # 5. vs_same_weekday_pct (compare today so far with last 4 same-weekday sales up to same time)
            cur.execute(
                """
                SELECT
                    (sold_at AT TIME ZONE %s)::date AS s_date,
                    SUM(total_paise) AS day_paise
                FROM pos.v_sales
                WHERE store_id = %s
                  AND status <> 'voided'
                  AND EXTRACT(DOW FROM (sold_at AT TIME ZONE %s)) = EXTRACT(DOW FROM TIMESTAMP %s)
                  AND (sold_at AT TIME ZONE %s)::time <= %s::time
                  AND (sold_at AT TIME ZONE %s)::date >= %s - interval '28 days'
                  AND (sold_at AT TIME ZONE %s)::date < %s
                GROUP BY (sold_at AT TIME ZONE %s)::date;
                """,
                (
                    tz_name, store_id, tz_name, now_local.strftime("%Y-%m-%d %H:%M:%S"),
                    tz_name, now_local.strftime("%H:%M:%S"),
                    tz_name, today_date,
                    tz_name, today_date,
                    tz_name,
                ),
            )
            past_weekday_rows = cur.fetchall()
            vs_same_weekday_pct = None
            if len(past_weekday_rows) >= 2:
                avg_past_paise = sum(r["day_paise"] for r in past_weekday_rows) / len(past_weekday_rows)
                if avg_past_paise > 0:
                    vs_same_weekday_pct = round(((counter_paise - avg_past_paise) / avg_past_paise) * 100, 1)

            # 6. Orders counts & status
            cur.execute(
                """
                SELECT
                    COUNT(*) FILTER (WHERE status IN ('CONFIRMED', 'RESERVED')) AS waiting,
                    COUNT(*) FILTER (WHERE status = 'PICKING') AS packing,
                    COUNT(*) FILTER (WHERE status IN ('READY_FOR_PICKUP', 'OUT_FOR_DELIVERY')) AS ready,
                    COUNT(*) FILTER (WHERE status = 'COMPLETED' AND (COALESCE(updated_at, created_at) AT TIME ZONE %s)::date = %s) AS done_today,
                    MIN(created_at) FILTER (WHERE status IN ('CONFIRMED', 'RESERVED')) AS oldest_waiting_created
                FROM orders.v_orders
                WHERE store_id = %s;
                """,
                (tz_name, today_date, store_id),
            )
            ord_counts = dict(cur.fetchone())
            oldest_waiting_min = 0
            oldest_waiting_id = ""
            if ord_counts["oldest_waiting_created"]:
                oldest_waiting_min = max(0, int((now_utc - ord_counts["oldest_waiting_created"]).total_seconds() // 60))
                cur.execute(
                    """
                    SELECT id
                    FROM orders.v_orders
                    WHERE store_id = %s AND status IN ('CONFIRMED', 'RESERVED')
                    ORDER BY created_at ASC
                    LIMIT 1;
                    """,
                    (store_id,),
                )
                ow_row = cur.fetchone()
                if ow_row:
                    oldest_waiting_id = ow_row["id"]

            # 7. Approvals pending
            try:
                from services.storeops.app.clients.pos_client import pos_client
                pos_apprs = pos_client.get_pending_approvals(conn, store_id=store_id)
                approvals_pending = len(pos_apprs)
            except Exception:
                approvals_pending = 0

            # 8. Yesterday closed status
            cur.execute(
                "SELECT id, difference_paise, counted_cash_paise, expected_cash_paise, status FROM storeops.day_closings WHERE store_id = %s AND business_date = %s;",
                (store_id, yesterday_date),
            )
            yesterday_closing = cur.fetchone()
            yesterday_closed = bool(yesterday_closing and yesterday_closing["status"] == "closed")

            # Last closing for brief
            cur.execute(
                "SELECT difference_paise, counted_cash_paise, expected_cash_paise, business_date FROM storeops.day_closings WHERE store_id = %s ORDER BY business_date DESC LIMIT 1;",
                (store_id,),
            )
            last_closing = cur.fetchone()
            last_closing_dict = dict(last_closing) if last_closing else None

            # 9. Stock overview & velocity
            policy = get_or_create_policy(conn, store_id, store_ctx.tenant_id)
            warning_days = int(policy.get("running_out_warning_days", 5))
            service_level_z = float(policy.get("service_level_z", 1.65))

            # Batch query open PO quantities and earliest expected arrival date
            cur.execute(
                """
                SELECT
                    poi.product_id,
                    COALESCE(SUM(poi.order_qty - poi.received_qty), 0) AS open_po_qty,
                    MIN(po.expected_delivery_date) FILTER (WHERE po.expected_delivery_date IS NOT NULL) AS expected_date
                FROM procurement.po_items poi
                JOIN procurement.purchase_orders po ON po.id = poi.po_id
                WHERE po.store_id = %s AND po.status IN ('draft', 'issued', 'partially_received')
                GROUP BY poi.product_id;
                """,
                (store_id,),
            )
            open_po_map = {
                r["product_id"]: {
                    "qty": int(r["open_po_qty"] or 0),
                    "expected_date": r["expected_date"],
                }
                for r in cur.fetchall()
            }

            # Batch query supplier lead times & supplier info per product
            cur.execute(
                """
                SELECT
                    sprod.product_id,
                    sprod.supplier_id,
                    s.name AS supplier_name,
                    sprod.cost_paise AS supplier_cost_paise,
                    sprod.cost_unit_qty AS supplier_cost_unit_qty,
                    sprod.lead_time_days,
                    sprod.is_preferred,
                    sprod.moq,
                    sprod.pack_qty
                FROM procurement.supplier_products sprod
                JOIN procurement.suppliers s ON s.id = sprod.supplier_id
                WHERE sprod.tenant_id = %s
                ORDER BY sprod.is_preferred DESC, sprod.lead_time_days ASC;
                """,
                (store_ctx.tenant_id,),
            )
            supplier_lead_times: Dict[str, int] = {}
            supplier_product_map: Dict[str, dict] = {}
            for slr in cur.fetchall():
                p_id = slr["product_id"]
                if p_id not in supplier_lead_times and slr["lead_time_days"] is not None:
                    supplier_lead_times[p_id] = int(slr["lead_time_days"])
                if p_id not in supplier_product_map:
                    supplier_product_map[p_id] = slr

            velocity = compute_sales_velocity(conn, store_id=store_id, days=28)
            cur.execute(
                """
                SELECT
                    sp.product_id, sp.price_paise, sp.online_price_paise, sp.mrp_paise,
                    sp.cost_paise, sp.cost_unit_qty, sp.listed, sp.active,
                    sp.online_buffer, sp.max_online_qty, 0 AS reorder_point, 0 AS reorder_qty,
                    sp.price_unit_qty, sp.pack_options,
                    p.name, p.unit, p.brand,
                    c.restricted, c.default_online_buffer, c.few_left_threshold,
                    COALESCE(sl.on_hand, 0) AS on_hand,
                    COALESCE(sl.reserved, 0) AS reserved,
                    (
                        SELECT MIN(b.expiry_date)
                        FROM inventory.v_batches b
                        WHERE b.store_id = sp.store_id AND b.product_id = sp.product_id AND b.current_qty > 0
                    ) AS nearest_expiry
                FROM catalog.v_store_prices sp
                JOIN catalog.v_items p ON p.id = sp.product_id
                LEFT JOIN catalog.v_categories c ON c.id = p.category_id
                LEFT JOIN inventory.v_stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
                WHERE sp.store_id = %s;
                """,
                (store_id,),
            )
            products = cur.fetchall()

            stock_low = 0
            stock_out = 0
            stock_not_selling = 0
            not_selling_val = 0
            expiring_7d = 0

            running_out_candidates = []
            not_selling_candidates = []
            top_seller_running_out = None

            for row in products:
                r = dict(row)
                pid = r["product_id"]
                avail = compute_availability(
                    store=store_ctx.store,
                    store_product=r,
                    category=r,
                    stock_level={"on_hand": r["on_hand"], "reserved": r["reserved"]},
                    product=r,
                )
                if avail.state == "out_of_stock":
                    stock_out += 1
                elif avail.state == "few_left":
                    stock_low += 1

                n_exp = r.get("nearest_expiry")
                if n_exp:
                    exp_days = (n_exp - today_date).days
                    if exp_days <= 7:
                        expiring_7d += 1

                # Sales velocity & replenishment risk evaluation
                v = velocity.get(pid, {})
                fdd = float(v.get("weighted_fdd") or v.get("ads") or 0.0)
                ads = float(v.get("ads") or 0.0)
                daily_stddev = float(v.get("daily_sales_stddev") or 0.0)
                ever_sold = bool(v.get("ever_sold", False))
                on_hand = int(r["on_hand"])
                reserved = int(r["reserved"])
                cost_paise = r.get("cost_paise")
                cost_unit_qty = int(r.get("cost_unit_qty") or 1)

                lead_time_val = supplier_lead_times.get(pid)
                lead_time_missing = (lead_time_val is None)
                lead_time = lead_time_val if lead_time_val is not None else 3

                po_info = open_po_map.get(pid, {})
                open_po_qty = int(po_info.get("qty") or 0)
                po_expected = po_info.get("expected_date")

                ss = compute_safety_stock(fdd, daily_stddev, lead_time_days=lead_time, service_level_z=service_level_z)
                rop_override = r.get("reorder_point")
                if rop_override is not None and int(rop_override) > 0:
                    rop = int(rop_override)
                else:
                    rop = int(math.ceil(fdd * lead_time)) + ss

                risk_res = classify_stockout_risk(
                    on_hand=on_hand,
                    reserved=reserved,
                    open_po_qty=open_po_qty,
                    po_expected_date=po_expected,
                    forecast_daily_demand=fdd,
                    daily_stddev=daily_stddev,
                    lead_time_days=lead_time,
                    lead_time_is_estimated=lead_time_missing,
                    safety_stock=ss,
                    reorder_point=rop,
                    today=today_date,
                    warning_days=warning_days,
                    ever_sold=ever_sold,
                )

                # Check incoming stock before calculating running out soon
                # If an order is already placed (open_po_qty > 0) or incoming stock covers reorder point,
                # do NOT show it in "Running out soon"
                has_placed_order = open_po_qty > 0
                effective_position = (on_hand - reserved) + open_po_qty

                if has_placed_order or effective_position >= rop:
                    # Item has an open PO or incoming stock covers reorder point; not running out soon!
                    pass
                elif risk_res.risk_status in (
                    RiskStatus.CRITICAL,
                    RiskStatus.REORDER,
                    RiskStatus.WARNING,
                    RiskStatus.NO_STOCK,
                ):
                    sup_info = supplier_product_map.get(pid)
                    cand = {
                        "product_id": pid,
                        "name": r["name"],
                        "unit": r["unit"],
                        "on_hand": on_hand,
                        "per_day": round(fdd if fdd > 0 else ads, 1),
                        "days_left": round(risk_res.days_of_supply if risk_res.days_of_supply is not None else 0.0, 1),
                        "on_hand_formatted": _format_qty_helper(on_hand, r["unit"]),
                        "per_day_formatted": _format_qty_helper(int(fdd if fdd > 0 else ads), r["unit"]),
                        "available_stock": risk_res.available_stock,
                        "forecast_daily_demand": round(risk_res.forecast_daily_demand, 2),
                        "days_of_supply": risk_res.days_of_supply,
                        "supplier_lead_time_days": risk_res.supplier_lead_time_days,
                        "lead_time_demand": round(risk_res.lead_time_demand, 2),
                        "safety_stock": risk_res.safety_stock,
                        "reorder_point": risk_res.reorder_point,
                        "inventory_position": risk_res.inventory_position,
                        "open_po_qty": risk_res.open_po_qty,
                        "projected_stockout_date": risk_res.projected_stockout_date.isoformat() if risk_res.projected_stockout_date else None,
                        "risk_status": risk_res.risk_status,
                        "replenishment_shortfall": risk_res.replenishment_shortfall,
                        "risk_reason": risk_res.risk_reason,
                        "lead_time_is_estimated": risk_res.lead_time_is_estimated,
                        "stockout_risk_days": risk_res.stockout_risk_days,
                        "ranking_score": risk_res.ranking_score,
                        "supplier_id": sup_info.get("supplier_id") if sup_info else None,
                        "supplier_name": sup_info.get("supplier_name") if sup_info else None,
                        "cost_paise": sup_info.get("supplier_cost_paise") if (sup_info and sup_info.get("supplier_cost_paise") is not None) else r.get("cost_paise"),
                        "cost_unit_qty": sup_info.get("supplier_cost_unit_qty") if (sup_info and sup_info.get("supplier_cost_unit_qty") is not None) else (r.get("cost_unit_qty") or 1),
                        "moq": sup_info.get("moq") if sup_info else 1,
                        "pack_qty": sup_info.get("pack_qty") if sup_info else 1,
                        "suggested_order_qty": max(risk_res.replenishment_shortfall, int(math.ceil((fdd if fdd > 0 else 1.0) * 7))) if risk_res.replenishment_shortfall > 0 else max(1, int(math.ceil((fdd if fdd > 0 else 1.0) * 7))),
                    }
                    running_out_candidates.append(cand)

                # Not selling check (on_hand > 0, no sale in 30+ days or never sold)
                days_no_sale = v.get("days_since_last_sale")
                if days_no_sale is None:
                    days_no_sale = v.get("days_in_stock_without_sale") or 45

                if on_hand > 0 and (days_no_sale is None or days_no_sale >= 30):
                    stock_not_selling += 1
                    val_paise = line_total(on_hand, cost_paise, cost_unit_qty) if cost_paise else 0
                    not_selling_val += val_paise
                    not_selling_candidates.append({
                        "product_id": pid,
                        "name": r["name"],
                        "unit": r["unit"],
                        "on_hand": on_hand,
                        "on_hand_formatted": _format_qty_helper(on_hand, r["unit"]),
                        "value_at_cost_paise": val_paise,
                        "days_no_sale": days_no_sale or 30,
                    })

            running_out_candidates.sort(key=lambda x: (x["ranking_score"], x["days_left"]))
            not_selling_candidates.sort(key=lambda x: x["value_at_cost_paise"], reverse=True)
            if running_out_candidates:
                top_seller_running_out = running_out_candidates[0]

            # 10. Supplier dues check for brief and needs-you
            # Overdue or due <= 3 days from contract view procurement.v_supplier_dues
            cur.execute(
                """
                SELECT
                    supplier_id,
                    supplier_name AS name,
                    phone,
                    payment_terms_days,
                    total_received_paise,
                    total_paid_paise,
                    oldest_grn_date,
                    due_paise
                FROM procurement.v_supplier_dues
                WHERE store_id = %s;
                """,
                (store_id,),
            )
            sup_rows = cur.fetchall()
            due_supplier_for_brief = None
            urgent_suppliers = []
            for sr in sup_rows:
                due_paise = int(sr["total_received_paise"] or 0) - int(sr["total_paid_paise"] or 0)
                if due_paise > 0:
                    terms = int(sr["payment_terms_days"] or 7)
                    oldest_dt = sr["oldest_grn_date"]
                    due_date = (oldest_dt.date() + timedelta(days=terms)) if oldest_dt else (today_date + timedelta(days=terms))
                    days_until_due = (due_date - today_date).days
                    item = {
                        "id": sr["supplier_id"],
                        "name": sr["name"],
                        "phone": sr["phone"],
                        "due_paise": due_paise,
                        "due_date": due_date,
                        "days_until_due": days_until_due,
                        "is_overdue": days_until_due < 0,
                        "due_day_label": "overdue" if days_until_due < 0 else (f"in {days_until_due} days" if days_until_due > 0 else "today"),
                    }
                    if days_until_due <= 3:
                        urgent_suppliers.append(item)
                    if days_until_due <= 2 and not due_supplier_for_brief:
                        due_supplier_for_brief = item

            urgent_suppliers.sort(key=lambda x: x["days_until_due"])

            # 11. Recent Activity (last 5 rows)
            cur.execute(
                """
                SELECT id, actor_name, actor_role, action, summary, amount_paise, created_at
                FROM storeops.store_activity
                WHERE store_id = %s
                ORDER BY created_at DESC
                LIMIT 5;
                """,
                (store_id,),
            )
            recent_acts = [dict(r) for r in cur.fetchall()]
            for a in recent_acts:
                if a["created_at"]:
                    a["created_at"] = a["created_at"].isoformat()

            # 12. Needs You Now items (prioritized by severity)
            needs_you: List[Dict[str, Any]] = []

            # Orders waiting
            w_count = ord_counts["waiting"] or 0
            if w_count > 0:
                sev = "red" if oldest_waiting_min >= 10 else "amber"
                order_link = f"/store-admin/orders?orderId={oldest_waiting_id}&stage=new" if oldest_waiting_id else "/store-admin/orders?stage=new"
                needs_you.append({
                    "kind": "orders_waiting",
                    "severity": sev,
                    "text": f"{w_count} online order{'s' if w_count != 1 else ''} waiting (oldest {format_waiting_time(oldest_waiting_min)})",
                    "link": order_link,
                    "button_text": "View",
                    "meta": {"count": w_count, "minutes": oldest_waiting_min, "order_id": oldest_waiting_id},
                })

            # Pending approvals
            if approvals_pending > 0 and store_ctx.role in ("owner", "manager"):
                needs_you.append({
                    "kind": "pending_approvals",
                    "severity": "red",
                    "text": f"{approvals_pending} request{'s' if approvals_pending != 1 else ''} need your OK",
                    "link": "/store-admin/approvals",
                    "button_text": "Approve",
                    "meta": {"count": approvals_pending},
                })

            # Running out top candidates
            if running_out_candidates:
                uncovered = [
                    c for c in running_out_candidates
                    if c.get("open_po_qty", 0) == 0 and c.get("replenishment_shortfall", 0) > 0
                ]
                if uncovered:
                    top_ro = uncovered[0]
                    sev = "red" if top_ro.get("risk_status") in ("CRITICAL_STOCKOUT_RISK", "NO_STOCK") else "amber"
                    days_left = top_ro.get("days_left")
                    if days_left is not None and days_left > 0:
                        action_text = f"{top_ro['name']}: ~{days_left} days left ({top_ro['on_hand_formatted']} in stock)"
                    else:
                        action_text = f"{top_ro['name']}: Out of stock ({top_ro['on_hand_formatted']} in stock)"
                    needs_you.append({
                        "kind": "running_out",
                        "severity": sev,
                        "text": action_text,
                        "link": f"/store-admin/buying?productId={top_ro['product_id']}",
                        "button_text": "Buy",
                        "meta": {
                            "product_id": top_ro["product_id"],
                            "product": top_ro,
                            "risk_status": top_ro.get("risk_status"),
                            "days_of_supply": top_ro.get("days_of_supply"),
                        },
                    })

            # Flagged bills
            cur.execute("SELECT COUNT(*) AS flagged_count FROM pos.v_sales WHERE store_id = %s AND needs_review = true;", (store_id,))
            flagged_count = int(cur.fetchone()["flagged_count"] or 0)
            if flagged_count > 0:
                needs_you.append({
                    "kind": "flagged_bills",
                    "severity": "amber",
                    "text": f"{flagged_count} bill{'s' if flagged_count != 1 else ''} need a check",
                    "link": "/store-admin/pos?needs_review=1",
                    "button_text": "View",
                    "meta": {"count": flagged_count},
                })

            # Expiring <= 7 days or expired
            if expiring_7d > 0:
                needs_you.append({
                    "kind": "expiring_stock",
                    "severity": "amber",
                    "text": f"{expiring_7d} batch{'es' if expiring_7d != 1 else ''} expire within 7 days",
                    "link": "/store-admin/stock?filter=expiring",
                    "button_text": "View",
                    "meta": {"count": expiring_7d},
                })

            # Negative stock
            cur.execute("SELECT COUNT(*) AS neg_count FROM inventory.v_stock_levels WHERE store_id = %s AND on_hand < 0;", (store_id,))
            neg_count = int(cur.fetchone()["neg_count"] or 0)
            if neg_count > 0:
                needs_you.append({
                    "kind": "negative_stock",
                    "severity": "red",
                    "text": f"{neg_count} item{'s show' if neg_count != 1 else ' shows'} negative stock, count it",
                    "link": "/store-admin/stock?filter=out",
                    "button_text": "Resolve",
                    "meta": {"count": neg_count},
                })

            # Yesterday not closed
            if not yesterday_closed and store_ctx.role in ("owner", "manager"):
                needs_you.append({
                    "kind": "yesterday_unclosed",
                    "severity": "amber",
                    "text": "Yesterday's cash wasn't closed",
                    "link": "/store-admin/money?tab=close_day",
                    "button_text": "Resolve",
                    "meta": {},
                })

            # Supplier due <= 3 days / overdue
            if urgent_suppliers and store_ctx.role in ("owner", "manager"):
                us = urgent_suppliers[0]
                sev = "red" if us["is_overdue"] else "amber"
                status_str = "overdue" if us["is_overdue"] else f"due {us['due_day_label']}"
                needs_you.append({
                    "kind": "supplier_due",
                    "severity": sev,
                    "text": f"{format_rupees_paise_helper(us['due_paise'])} due to {us['name']} ({status_str})",
                    "link": f"/store-admin/money?tab=supplier_dues&supplierId={us['id']}",
                    "button_text": "Pay",
                    "meta": {"supplier_id": us["id"]},
                })

            # Open order issues (Spec 13 §4.3)
            cur.execute(
                """
                SELECT oi.id, oi.kind, oi.order_id, o.id as order_full_id, c.name as customer_name
                FROM orders.order_issues oi
                JOIN orders.v_orders o ON o.id = oi.order_id
                JOIN identity.customers c ON c.id = oi.customer_id
                WHERE oi.store_id = %s
                  AND oi.status = 'open'
                ORDER BY oi.created_at DESC
                LIMIT 3;
                """,
                (store_id,),
            )
            for oi in cur.fetchall():
                num = (zlib.crc32(oi['order_full_id'].encode()) % 900000000) + 100000000
                short_code = f"{store_prefix}_{num}"
                cust = oi["customer_name"] or "Customer"
                kind_clean = oi["kind"].replace("_", " ")
                needs_you.append({
                    "kind": "order_issue",
                    "severity": "red",
                    "text": f"{cust} reported {kind_clean} on {short_code}",
                    "link": "/store-admin/orders?tab=issues",
                    "button_text": "Resolve",
                    "meta": {"issue_id": oi["id"], "order_id": oi["order_id"]},
                })

            # Ratings belong to the shopper side; the store app no longer surfaces them here.

            # Ratings this week (last 7 days)
            cur.execute(
                """
                SELECT COALESCE(AVG(stars), 0) AS avg_stars, COUNT(*) AS rating_count
                FROM market.order_ratings
                WHERE store_id = %s
                  AND created_at >= (now() - interval '7 days');
                """,
                (store_id,),
            )
            r_row = cur.fetchone()
            ratings_week_avg = round(float(r_row["avg_stars"]), 1) if r_row and r_row["rating_count"] > 0 else None
            ratings_week_count = int(r_row["rating_count"]) if r_row else 0

            # Sort needs_you: red first, then amber
            severity_order = {"red": 0, "amber": 1, "grey": 2}
            needs_you.sort(key=lambda x: severity_order.get(x["severity"], 2))

            # 13. Top 5 items selling today (POS + Online)
            cur.execute(
                """
                SELECT
                    product_name,
                    SUM(line_total_paise) AS gross_sales_paise,
                    SUM(qty) AS total_qty
                FROM (
                    SELECT p.name AS product_name, psi.line_total_paise, psi.qty
                    FROM pos.v_sale_lines psi
                    JOIN pos.v_sales ps ON ps.id = psi.pos_sale_id
                    JOIN catalog.v_items p ON p.id = psi.product_id
                    WHERE ps.store_id = %s
                      AND ps.status <> 'voided'
                      AND (ps.sold_at AT TIME ZONE %s)::date = %s

                    UNION ALL

                    SELECT oi.name_snapshot AS product_name, oi.line_total_paise, oi.qty
                    FROM orders.v_order_lines oi
                    JOIN orders.v_orders o ON o.id = oi.order_id
                    WHERE o.store_id = %s
                      AND o.status NOT IN ('CANCELLED', 'REJECTED')
                      AND (COALESCE(o.updated_at, o.created_at) AT TIME ZONE %s)::date = %s
                ) t
                GROUP BY product_name
                ORDER BY gross_sales_paise DESC
                LIMIT 5;
                """,
                (store_id, tz_name, today_date, store_id, tz_name, today_date),
            )
            top_today_rows = cur.fetchall()
            is_recent = False
            if not top_today_rows:
                # Fall back to past 30 days if today has no sales yet
                cur.execute(
                    """
                    SELECT
                        product_name,
                        SUM(line_total_paise) AS gross_sales_paise,
                        SUM(qty) AS total_qty
                    FROM (
                        SELECT p.name AS product_name, psi.line_total_paise, psi.qty
                        FROM pos.v_sale_lines psi
                        JOIN pos.v_sales ps ON ps.id = psi.pos_sale_id
                        JOIN catalog.v_items p ON p.id = psi.product_id
                        WHERE ps.store_id = %s
                          AND ps.status <> 'voided'
                          AND (ps.sold_at AT TIME ZONE %s) >= (now() - interval '30 days')

                        UNION ALL

                        SELECT oi.name_snapshot AS product_name, oi.line_total_paise, oi.qty
                        FROM orders.v_order_lines oi
                        JOIN orders.v_orders o ON o.id = oi.order_id
                        WHERE o.store_id = %s
                          AND o.status NOT IN ('CANCELLED', 'REJECTED')
                          AND (COALESCE(o.updated_at, o.created_at) AT TIME ZONE %s) >= (now() - interval '30 days')
                    ) t
                    GROUP BY product_name
                    ORDER BY gross_sales_paise DESC
                    LIMIT 5;
                    """,
                    (store_id, tz_name, store_id, tz_name),
                )
                top_today_rows = cur.fetchall()
                if top_today_rows:
                    is_recent = True

            top_selling_today = [
                {
                    "name": r["product_name"],
                    "gross_sales_paise": int(r["gross_sales_paise"]) if can_see_money else None,
                    "gross_sales_rupees": round(int(r["gross_sales_paise"]) / 100.0, 2) if can_see_money else None,
                    "qty": int(r["total_qty"]),
                    "is_recent": is_recent,
                }
                for r in top_today_rows
            ]

            # 14. Brief rules
            brief = build_today_brief(
                waiting_orders_count=w_count,
                oldest_waiting_minutes=oldest_waiting_min,
                vs_same_weekday_pct=vs_same_weekday_pct if can_see_money else None,
                weekday_name=current_weekday_name,
                running_out_top_seller=top_seller_running_out,
                last_closing=last_closing_dict if can_see_money else None,
                due_supplier=due_supplier_for_brief if can_see_money else None,
                not_selling_count=stock_not_selling,
                not_selling_value_paise=not_selling_val if can_see_money else 0,
            )

    result = {
        "store": {
            "name": store_ctx.store.get("name"),
            "timezone": tz_name,
            "online_paused": bool(settings.get("online_paused", False)),
            "online_paused_note": settings.get("online_paused_note") or "",
            "is_open_now": True,
        },
        "viewer": {
            "role": store_ctx.role,
            "can_see_money": can_see_money,
            "name": store_ctx.user_name or ("Owner" if store_ctx.role == "owner" else "Staff"),
        },
        "today": {
            "sales_paise": sales_today_paise if can_see_money else None,
            "counter_paise": counter_paise if can_see_money else None,
            "online_paise": online_paise if can_see_money else None,
            "refunds_paise": refunds_paise if can_see_money else None,
            "bills": bills_count,
            "avg_bill_paise": avg_bill_paise if can_see_money else None,
            "profit_paise": gross_profit if can_see_money else None,
            "profit_cost_coverage_pct": coverage_pct if can_see_money else None,
            "vs_same_weekday_pct": vs_same_weekday_pct if can_see_money else None,
        },
        "orders": {
            "waiting": ord_counts["waiting"] or 0,
            "packing": ord_counts["packing"] or 0,
            "ready": ord_counts["ready"] or 0,
            "done_today": ord_counts["done_today"] or 0,
            "oldest_waiting_minutes": oldest_waiting_min,
        },
        "stock": {
            "low": stock_low,
            "out": stock_out,
            "not_selling": stock_not_selling,
            "not_selling_value_paise": not_selling_val if can_see_money else None,
            "expiring_7d": expiring_7d,
        },
        "needs_you": needs_you,
        "brief": brief,
        "running_out": running_out_candidates[:5],
        "not_selling": not_selling_candidates[:5] if can_see_money else [],
        "top_selling_today": top_selling_today,
        "approvals_pending": approvals_pending,
        "activity": recent_acts,
        "yesterday_closed": yesterday_closed,
        "ratings_week": {
            "avg": ratings_week_avg,
            "count": ratings_week_count,
        },
        "generated_at": now_utc.isoformat(),
    }

    _TODAY_CACHE[store_id] = (now_ts, result)
    return result
