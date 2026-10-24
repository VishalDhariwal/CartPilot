import time
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo
from fastapi import APIRouter, Depends, Path

from backend.core.auth import StoreContext, require_store_access
from backend.core.db import transaction
from backend.core.pricing import line_total
from backend.inventory.availability import compute_availability
from backend.ops_agent.forecasting import compute_sales_velocity
from backend.storeapp.brief import build_today_brief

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


@router.get("/today")
def get_store_today(
    store_id: str = Path(...),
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
    if cached and (now_ts - cached[0]) < 15.0:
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
                FROM pos_sales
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
                FROM pos_returns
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
                FROM orders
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
                FROM pos_sale_items psi
                JOIN pos_sales ps ON ps.id = psi.pos_sale_id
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
                FROM order_items oi
                JOIN orders o ON o.id = oi.order_id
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
                FROM pos_sales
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
                FROM orders
                WHERE store_id = %s;
                """,
                (tz_name, today_date, store_id),
            )
            ord_counts = dict(cur.fetchone())
            oldest_waiting_min = 0
            if ord_counts["oldest_waiting_created"]:
                oldest_waiting_min = max(0, int((now_utc - ord_counts["oldest_waiting_created"]).total_seconds() // 60))

            # 7. Approvals pending
            cur.execute(
                "SELECT COUNT(*) AS pending_count FROM approval_requests WHERE store_id = %s AND status = 'pending' AND expires_at > now();",
                (store_id,),
            )
            approvals_pending = int(cur.fetchone()["pending_count"] or 0)

            # 8. Yesterday closed status
            cur.execute(
                "SELECT id, difference_paise, counted_cash_paise, expected_cash_paise, status FROM day_closings WHERE store_id = %s AND business_date = %s;",
                (store_id, yesterday_date),
            )
            yesterday_closing = cur.fetchone()
            yesterday_closed = bool(yesterday_closing and yesterday_closing["status"] == "closed")

            # Last closing for brief
            cur.execute(
                "SELECT difference_paise, counted_cash_paise, expected_cash_paise, business_date FROM day_closings WHERE store_id = %s ORDER BY business_date DESC LIMIT 1;",
                (store_id,),
            )
            last_closing = cur.fetchone()
            last_closing_dict = dict(last_closing) if last_closing else None

            # 9. Stock overview & velocity
            velocity = compute_sales_velocity(conn, store_id=store_id, days=28)
            cur.execute(
                """
                SELECT
                    sp.product_id, sp.price_paise, sp.online_price_paise, sp.mrp_paise,
                    sp.cost_paise, sp.cost_unit_qty, sp.listed, sp.active,
                    sp.online_buffer, sp.max_online_qty, sp.reorder_point, sp.reorder_qty,
                    sp.price_unit_qty, sp.pack_options,
                    p.name, p.unit, p.brand,
                    c.restricted, c.default_online_buffer, c.few_left_threshold,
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

                # Sales velocity info
                v = velocity.get(pid, {})
                ads = float(v.get("ads") or 0.0)
                on_hand = int(r["on_hand"])
                cost_paise = r.get("cost_paise")
                cost_unit_qty = int(r.get("cost_unit_qty") or 1)

                if on_hand > 0 and ads > 0:
                    days_left = on_hand / ads
                    if days_left <= 2.0:
                        cand = {
                            "product_id": pid,
                            "name": r["name"],
                            "unit": r["unit"],
                            "on_hand": on_hand,
                            "per_day": round(ads, 1),
                            "days_left": round(days_left, 1),
                            "on_hand_formatted": _format_qty_helper(on_hand, r["unit"]),
                            "per_day_formatted": _format_qty_helper(int(ads), r["unit"]),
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

            running_out_candidates.sort(key=lambda x: x["days_left"])
            not_selling_candidates.sort(key=lambda x: x["value_at_cost_paise"], reverse=True)
            if running_out_candidates:
                top_seller_running_out = running_out_candidates[0]

            # 10. Supplier dues check for brief and needs-you
            # Overdue or due <= 3 days
            cur.execute(
                """
                SELECT
                    s.id AS supplier_id,
                    s.name,
                    s.phone,
                    s.payment_terms_days,
                    COALESCE(
                        SUM(ROUND((gi.received_qty::numeric * gi.unit_cost_paise::numeric) / COALESCE(NULLIF(gi.cost_unit_qty, 0), 1))),
                        0
                    )::bigint AS total_received_paise,
                    COALESCE(
                        (SELECT SUM(sp.amount_paise) FROM supplier_payments sp WHERE sp.store_id = %s AND sp.supplier_id = s.id AND sp.deleted_at IS NULL),
                        0
                    )::bigint AS total_paid_paise,
                    MIN(gr.received_at) FILTER (WHERE gi.id IS NOT NULL) AS oldest_grn_date
                FROM suppliers s
                LEFT JOIN purchase_orders po ON po.supplier_id = s.id AND po.store_id = %s
                LEFT JOIN goods_receipts gr ON gr.po_id = po.id AND gr.store_id = %s
                LEFT JOIN grn_items gi ON gi.grn_id = gr.id
                WHERE s.active = true
                GROUP BY s.id, s.name, s.phone, s.payment_terms_days;
                """,
                (store_id, store_id, store_id),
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
                FROM store_activity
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
                needs_you.append({
                    "kind": "orders_waiting",
                    "severity": sev,
                    "text": f"{w_count} online order{'s' if w_count != 1 else ''} waiting (oldest {oldest_waiting_min} min)",
                    "link": "/store-admin/orders?tab=new",
                    "button_text": "View orders",
                    "meta": {"count": w_count, "minutes": oldest_waiting_min},
                })

            # Pickup ready > 30 min
            cur.execute(
                """
                SELECT o.id, o.pickup_code, o.created_at, c.name, c.phone
                FROM orders o
                LEFT JOIN customers c ON c.id = o.customer_id
                WHERE o.store_id = %s AND o.status = 'READY_FOR_PICKUP'
                  AND o.updated_at < now() - interval '30 minutes'
                ORDER BY o.updated_at ASC
                LIMIT 1;
                """,
                (store_id,),
            )
            uncollected = cur.fetchone()
            if uncollected:
                age_m = int((now_utc - uncollected["created_at"]).total_seconds() // 60)
                needs_you.append({
                    "kind": "pickup_uncollected",
                    "severity": "amber",
                    "text": f"{uncollected['name'] or 'Customer'} hasn't collected #{uncollected['id'][-4:].upper()} ({age_m} min)",
                    "link": f"tel:{uncollected['phone'] or ''}",
                    "button_text": "Call",
                    "meta": {"phone": uncollected["phone"]},
                })

            # Pending approvals
            if approvals_pending > 0 and store_ctx.role in ("owner", "manager"):
                needs_you.append({
                    "kind": "pending_approvals",
                    "severity": "red",
                    "text": f"{approvals_pending} request{'s' if approvals_pending != 1 else ''} need your OK",
                    "link": "/store-admin/approvals",
                    "button_text": "Review",
                    "meta": {"count": approvals_pending},
                })

            # Running out top candidates
            if running_out_candidates:
                top_ro = running_out_candidates[0]
                needs_you.append({
                    "kind": "running_out",
                    "severity": "amber",
                    "text": f"{top_ro['name']}: {top_ro['on_hand_formatted']} left, sells {top_ro['per_day_formatted']}/day",
                    "link": "/store-admin/buying",
                    "button_text": "Shopping list",
                    "meta": {"product_id": top_ro["product_id"]},
                })

            # Flagged bills
            cur.execute("SELECT COUNT(*) AS flagged_count FROM pos_sales WHERE store_id = %s AND needs_review = true;", (store_id,))
            flagged_count = int(cur.fetchone()["flagged_count"] or 0)
            if flagged_count > 0:
                needs_you.append({
                    "kind": "flagged_bills",
                    "severity": "amber",
                    "text": f"{flagged_count} bill{'s' if flagged_count != 1 else ''} need a check",
                    "link": "/store-admin/pos?needs_review=1",
                    "button_text": "Check bills",
                    "meta": {"count": flagged_count},
                })

            # Expiring <= 7 days or expired
            if expiring_7d > 0:
                needs_you.append({
                    "kind": "expiring_stock",
                    "severity": "amber",
                    "text": f"{expiring_7d} batch{'es' if expiring_7d != 1 else ''} expire within 7 days",
                    "link": "/store-admin/stock?filter=expiring",
                    "button_text": "View stock",
                    "meta": {"count": expiring_7d},
                })

            # Negative stock
            cur.execute("SELECT COUNT(*) AS neg_count FROM stock_levels WHERE store_id = %s AND on_hand < 0;", (store_id,))
            neg_count = int(cur.fetchone()["neg_count"] or 0)
            if neg_count > 0:
                needs_you.append({
                    "kind": "negative_stock",
                    "severity": "red",
                    "text": f"{neg_count} item{'s show' if neg_count != 1 else ' shows'} negative stock, count it",
                    "link": "/store-admin/stock?filter=out",
                    "button_text": "Fix stock",
                    "meta": {"count": neg_count},
                })

            # Yesterday not closed
            if not yesterday_closed and store_ctx.role in ("owner", "manager"):
                needs_you.append({
                    "kind": "yesterday_unclosed",
                    "severity": "amber",
                    "text": "Yesterday's cash wasn't closed",
                    "link": "/store-admin/money?tab=close",
                    "button_text": "Close the day",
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
                    "text": f"₹{us['due_paise']//100:,} due to {us['name']} ({status_str})",
                    "link": "/store-admin/money?tab=dues",
                    "button_text": "Supplier dues",
                    "meta": {"supplier_id": us["id"]},
                })

            # Open order issues (Spec 13 §4.3)
            cur.execute(
                """
                SELECT oi.id, oi.kind, oi.order_id, o.id as order_full_id, c.name as customer_name
                FROM order_issues oi
                JOIN orders o ON o.id = oi.order_id
                JOIN customers c ON c.id = oi.customer_id
                WHERE oi.store_id = %s
                  AND oi.status = 'open'
                ORDER BY oi.created_at DESC
                LIMIT 3;
                """,
                (store_id,),
            )
            for oi in cur.fetchall():
                short_code = oi["order_full_id"][-4:].upper()
                cust = oi["customer_name"] or "Customer"
                kind_clean = oi["kind"].replace("_", " ")
                needs_you.append({
                    "kind": "order_issue",
                    "severity": "red",
                    "text": f"{cust} reported {kind_clean} on #{short_code}",
                    "link": "/store-admin/orders?tab=issues",
                    "button_text": "Resolve",
                    "meta": {"issue_id": oi["id"], "order_id": oi["order_id"]},
                })

            # Low ratings (1-2★) in last 3 days (Spec 13 §3.3)
            cur.execute(
                """
                SELECT r.order_id, r.stars, r.tags, r.comment, o.id as order_full_id, c.name as customer_name
                FROM order_ratings r
                JOIN orders o ON o.id = r.order_id
                JOIN customers c ON c.id = r.customer_id
                WHERE r.store_id = %s
                  AND r.stars <= 2
                  AND r.created_at >= (now() - interval '3 days')
                ORDER BY r.created_at DESC
                LIMIT 3;
                """,
                (store_id,),
            )
            for lr in cur.fetchall():
                short_code = lr["order_full_id"][-4:].upper()
                tag_str = f": {lr['tags'][0].replace('_', ' ')}" if lr["tags"] else ""
                cust = lr["customer_name"] or "Customer"
                needs_you.append({
                    "kind": "rating_low",
                    "severity": "amber",
                    "text": f"{cust} rated {lr['stars']}★{tag_str} on #{short_code}",
                    "link": "/store-admin/orders?tab=ratings",
                    "button_text": "View & Reply",
                    "meta": {"order_id": lr["order_id"]},
                })

            # Ratings this week (last 7 days)
            cur.execute(
                """
                SELECT COALESCE(AVG(stars), 0) AS avg_stars, COUNT(*) AS rating_count
                FROM order_ratings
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

            # 13. Brief rules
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
