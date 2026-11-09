import re
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo
from fastapi import APIRouter, Depends, Path
from pydantic import BaseModel, Field

from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction
from cartpilot_common.pricing import line_total
from services.storeops.app.ops.forecasting import compute_sales_velocity

router = APIRouter(prefix="/api/stores/{store_id}", tags=["Store Ask Assistant"])


class AskRequest(BaseModel):
    q: str = Field(..., min_length=1)


def _format_qty_helper(qty: int, unit: str) -> str:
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


@router.post("/ask")
def ask_assistant(
    req: AskRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Rule-based assistant for kirana queries (Spec 11 §13). No LLM calls.
    Supports English + common Hinglish keywords.
    """
    settings = store_ctx.store.get("settings") or {}
    can_see_money = store_ctx.role in ("owner", "manager") or bool(settings.get("staff_can_see_money", False))

    tz_name = store_ctx.store.get("timezone") or "Asia/Kolkata"
    try:
        tz = ZoneInfo(tz_name)
    except Exception:
        tz_name, tz = "Asia/Kolkata", ZoneInfo("Asia/Kolkata")

    now_local = datetime.now(timezone.utc).astimezone(tz)
    today = now_local.date()
    yesterday = today - timedelta(days=1)
    week_ago = today - timedelta(days=7)
    month_ago = today - timedelta(days=30)

    q = req.q.strip().lower()

    # Time period resolution
    if any(w in q for w in ("yesterday", "kal", "beeta kal")):
        start_d, end_d, period_label = yesterday, yesterday, "yesterday"
    elif any(w in q for w in ("week", "hafte", "hafta", "is hafte", "this week")):
        start_d, end_d, period_label = week_ago, today, "this week"
    elif any(w in q for w in ("month", "mahina", "mahine", "this month", "is mahine")):
        start_d, end_d, period_label = month_ago, today, "this month"
    else:
        start_d, end_d, period_label = today, today, "today"

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            # Intent 1: who cancelled / voided bills ("who cancelled", "kisne cancel kiya")
            if any(w in q for w in ("cancel", "void", "kisne cancel", "who cancel")):
                cur.execute(
                    """
                    SELECT u.name, COUNT(*) AS count
                    FROM pos_returns r
                    JOIN identity.v_staff_names u ON u.id = r.created_by
                    WHERE r.store_id = %s AND r.kind = 'void'
                      AND (r.created_at AT TIME ZONE %s)::date BETWEEN %s AND %s
                    GROUP BY u.name;
                    """,
                    (store_id, tz_name, start_d, end_d),
                )
                rows = cur.fetchall()
                if not rows:
                    return {
                        "answer": f"No bills were cancelled {period_label}.",
                        "based_on": f"pos_returns where kind='void' for {start_d} to {end_d}",
                    }
                parts = [f"{r['name']}: {r['count']} bill{'s' if r['count'] != 1 else ''}" for r in rows]
                return {
                    "answer": f"Bills cancelled {period_label}: " + ", ".join(parts) + ".",
                    "based_on": f"Audit of voided counter bills from {start_d} to {end_d}",
                }

            # Intent 2: supplier due ("how much do i owe", "sharma ka kitna baki", "supplier due")
            if any(w in q for w in ("owe", "supplier", "baki", "dena", "due")):
                if not can_see_money:
                    return {"answer": "Money information is restricted for your role.", "based_on": "Access control"}

                # Check if specific supplier mentioned
                cur.execute(
                    """
                    SELECT s.id, s.name, s.payment_terms_days,
                           (
                               COALESCE(SUM(ROUND((gi.received_qty::numeric * gi.unit_cost_paise::numeric) / COALESCE(NULLIF(gi.cost_unit_qty, 0), 1))), 0) -
                               COALESCE((SELECT SUM(sp.amount_paise) FROM supplier_payments sp WHERE sp.store_id = %s AND sp.supplier_id = s.id AND sp.deleted_at IS NULL), 0)
                           )::bigint AS due_paise
                    FROM suppliers s
                    LEFT JOIN purchase_orders po ON po.supplier_id = s.id AND po.store_id = %s
                    LEFT JOIN goods_receipts gr ON gr.po_id = po.id AND gr.store_id = %s
                    LEFT JOIN grn_items gi ON gi.grn_id = gr.id
                    WHERE s.active = true
                    GROUP BY s.id, s.name, s.payment_terms_days;
                    """,
                    (store_id, store_id, store_id),
                )
                sups = cur.fetchall()
                matching = []
                for s in sups:
                    if any(term in q for term in s["name"].lower().split()):
                        matching.append(s)
                if not matching:
                    matching = [s for s in sups if s["due_paise"] > 0]

                if not matching:
                    return {"answer": "You don't have any outstanding dues to suppliers.", "based_on": "Goods receipts and supplier payments"}

                lines = []
                for m in matching[:5]:
                    lines.append(f"{m['name']}: ₹{m['due_paise']//100:,}")
                return {
                    "answer": "Current supplier dues: " + ", ".join(lines) + ".",
                    "based_on": f"Unsettled GRNs and supplier payments",
                }

            # Intent 3: top selling items ("top items", "sabse zyada kya bika")
            if any(w in q for w in ("top item", "top items", "top selling", "sabse zyada", "best seller")):
                cur.execute(
                    """
                    SELECT p.name, p.unit, SUM(psi.qty) as qty, SUM(psi.line_total_paise) as rev
                    FROM pos_sale_items psi
                    JOIN pos_sales ps ON ps.id = psi.pos_sale_id
                    JOIN products p ON p.id = psi.product_id
                    WHERE ps.store_id = %s AND ps.status <> 'voided'
                      AND (ps.sold_at AT TIME ZONE %s)::date BETWEEN %s AND %s
                    GROUP BY p.name, p.unit
                    ORDER BY rev DESC
                    LIMIT 5;
                    """,
                    (store_id, tz_name, start_d, end_d),
                )
                top_rows = cur.fetchall()
                if not top_rows:
                    return {"answer": f"No sales recorded {period_label}.", "based_on": "POS sales"}
                ans_parts = [f"{r['name']} ({_format_qty_helper(r['qty'], r['unit'])})" for r in top_rows]
                return {
                    "answer": f"Top selling items {period_label}: " + ", ".join(ans_parts) + ".",
                    "based_on": f"Sales revenue ranking from {start_d} to {end_d}",
                }

            # Intent 4: overall sales in period ("sales today", "sales yesterday", "kitna becha")
            if any(w in q for w in ("sales", "sale", "kamai", "bikri", "total sale")):
                if not can_see_money:
                    return {"answer": "Sales and revenue details are restricted for your role.", "based_on": "Access control"}
                cur.execute(
                    """
                    SELECT COUNT(*) as bills, COALESCE(SUM(total_paise), 0) as total
                    FROM pos_sales
                    WHERE store_id = %s AND status <> 'voided'
                      AND (sold_at AT TIME ZONE %s)::date BETWEEN %s AND %s;
                    """,
                    (store_id, tz_name, start_d, end_d),
                )
                s_row = cur.fetchone()
                bills = s_row["bills"] or 0
                tot = s_row["total"] or 0
                return {
                    "answer": f"Counter sales {period_label}: ₹{tot//100:,} across {bills} bill{'s' if bills != 1 else ''}.",
                    "based_on": f"Non-voided POS sales from {start_d} to {end_d}",
                }

            # Intent 5 & 6: Specific product stock or sales
            # Fuzzy match product using trigram similarity or ILIKE
            clean_search = re.sub(r"\b(stock|sold|becha|kitna|hai|ka|ki|ke|how|much|left|in|bika|aaj|kal)\b", "", q).strip()
            if clean_search:
                cur.execute(
                    """
                    SELECT p.id, p.name, p.unit, COALESCE(sl.on_hand, 0) AS on_hand,
                           similarity(p.name, %s) AS sim
                    FROM store_products sp
                    JOIN products p ON p.id = sp.product_id
                    LEFT JOIN stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
                    WHERE sp.store_id = %s AND (p.name ILIKE %s OR similarity(p.name, %s) > 0.2)
                    ORDER BY sim DESC, p.name ASC
                    LIMIT 1;
                    """,
                    (clean_search, store_id, f"%{clean_search}%", clean_search),
                )
                prod = cur.fetchone()
                if prod:
                    pid = prod["id"]
                    pname = prod["name"]
                    punit = prod["unit"]
                    on_hand = prod["on_hand"]

                    if any(w in q for w in ("stock", "left", "kitna hai", "available", "bacha")):
                        vel = compute_sales_velocity(conn, store_id=store_id, days=28)
                        v_data = vel.get(pid, {})
                        ads = float(v_data.get("ads") or 0.0)
                        days_left_str = f" (~{on_hand/ads:.1f} days left)" if (on_hand > 0 and ads > 0) else ""
                        return {
                            "answer": f"{pname} stock: {_format_qty_helper(on_hand, punit)}{days_left_str}.",
                            "based_on": f"Current ledger stock: {on_hand} base units, 28-day ADS: {ads:.1f}",
                        }
                    elif any(w in q for w in ("sold", "becha", "bika", "sales")):
                        cur.execute(
                            """
                            SELECT COALESCE(SUM(psi.qty), 0) AS qty,
                                   COALESCE(SUM(psi.line_total_paise - psi.discount_paise), 0) AS rev
                            FROM pos_sale_items psi
                            JOIN pos_sales ps ON ps.id = psi.pos_sale_id
                            WHERE ps.store_id = %s AND psi.product_id = %s AND ps.status <> 'voided'
                              AND (ps.sold_at AT TIME ZONE %s)::date BETWEEN %s AND %s;
                            """,
                            (store_id, pid, tz_name, start_d, end_d),
                        )
                        sold_row = cur.fetchone()
                        sqty = sold_row["qty"] or 0
                        srev = sold_row["rev"] or 0
                        rev_str = f" (₹{srev//100:,})" if can_see_money else ""
                        return {
                            "answer": f"{pname} sold {period_label}: {_format_qty_helper(sqty, punit)}{rev_str}.",
                            "based_on": f"POS sales line items for {pname} from {start_d} to {end_d}",
                        }

    return {
        "answer": "I can answer questions about sales, stock, staff activity and supplier dues. Try: 'sales today', 'toor dal stock', 'who cancelled bills today', or 'top items this week'.",
        "based_on": "Available question templates",
    }
