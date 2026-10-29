"""
Fast-Path Rule Intents for Ask CartPilot Copilot.
Spec 14 §7.1:
Free, instant rule-based answers ported from Spec 11 §13 / storeapp/ask.py.
Works without external AI provider calls or API keys.
"""

import re
import time
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo
import psycopg2
from backend.core.db import transaction
from backend.ops_agent.forecasting import compute_sales_velocity


def _format_qty_helper(qty: float, unit: str) -> str:
    if unit in ("piece", "pcs"):
        q_int = int(qty)
        return f"{q_int} pc{'s' if q_int != 1 else ''}"
    big = "L" if unit in ("ml", "l", "L") else "kg"
    small = "ml" if unit in ("ml", "l", "L") else "g"
    if abs(qty) < 1.0 and qty > 0:
        g = int(round(qty * 1000))
        return f"{g} {small}"
    s = f"{qty:.1f}" if round(qty, 1) == round(qty, 2) else f"{qty:.2f}"
    if s.endswith(".0"):
        s = s[:-2]
    return f"{s} {big}"


def try_match_fast_path(
    question: str,
    store_id: str,
    tenant_id: str,
    role: str = "owner",
    staff_can_see_money: bool = False,
    timezone_name: str = "Asia/Kolkata",
) -> Optional[Dict[str, Any]]:
    """
    Attempts to match the user's question against high-confidence heuristic rules.
    Returns structured answer dictionary if matched, or None if LLM text2sql is needed.
    """
    can_see_money = role in ("owner", "manager") or staff_can_see_money

    try:
        tz = ZoneInfo(timezone_name)
    except Exception:
        tz = ZoneInfo("Asia/Kolkata")

    now_local = datetime.now(timezone.utc).astimezone(tz)
    today = now_local.date()
    yesterday = today - timedelta(days=1)
    # Same calendar rules as the app and the AI prompt: week starts Monday, month on the 1st
    week_ago = today - timedelta(days=today.weekday())
    month_ago = today.replace(day=1)

    q = question.strip().lower()
    start_time = time.monotonic()

    # If the question is analytical, multi-metric, or has complex time windows,
    # NEVER hijack it with naive rules: let the actual LLM (Ollama Gemma 3) generate real SQL!
    complex_analytical_triggers = (
        "profit", "munafa", "margin", "expense", "expenses", "kharcha",
        "summary", "compare", "breakdown", "decreasing", "increasing",
        "latest", "din", "days", "30", "7", "14", "15", "60", "90", "pichle", "last",
        "dead stock", "fastest", "slow", "pairs", "ratio", "why", "kaunse",
        "gross", "net", "loss", "cheapest", "mehnga", "rate", "basket", "bracket",
        "hour", "hours", "hourly", "cashier", "who", "whom", "channel", "growth"
    )
    if any(term in q for term in complex_analytical_triggers):
        return None

    # Time period resolution
    if any(w in q for w in ("yesterday", "kal", "beeta kal")):
        start_d, end_d, period_label = yesterday, yesterday, "yesterday"
    elif any(w in q for w in ("week", "hafte", "hafta", "is hafte", "this week")):
        start_d, end_d, period_label = week_ago, today, "this week"
    elif any(w in q for w in ("month", "mahina", "mahine", "this month", "is mahine")):
        start_d, end_d, period_label = month_ago, today, "this month"
    else:
        start_d, end_d, period_label = today, today, "today"

    is_hinglish = any(w in q for w in ("aaj", "kal", "kitna", "becha", "bikri", "kamai", "baki", "dena", "kisne", "bacha", "hai"))
    lang = "hi-latn" if is_hinglish else "en"

    with transaction(tenant_id=tenant_id, store_id=store_id) as conn:
        with conn.cursor() as cur:
            # Intent 1: who cancelled / voided bills ("who cancelled", "kisne cancel kiya")
            if any(w in q for w in ("cancel", "void", "kisne cancel", "who cancel", "cancelled")):
                sql_preview = f"""SELECT cashier_name, count(*) AS cancelled_bills
FROM copilot.counter_returns
WHERE return_kind = 'void'
  AND return_date BETWEEN '{start_d}' AND '{end_d}'
GROUP BY cashier_name
ORDER BY cancelled_bills DESC;"""
                cur.execute(
                    """
                    SELECT u.name, COUNT(*) AS count
                    FROM pos_returns r
                    JOIN identity.v_staff_names u ON u.id = r.created_by
                    WHERE r.store_id = %s AND r.kind = 'void'
                      AND (r.created_at AT TIME ZONE %s)::date BETWEEN %s AND %s
                    GROUP BY u.name;
                    """,
                    (store_id, timezone_name, start_d, end_d),
                )
                rows = cur.fetchall()
                duration_ms = int((time.monotonic() - start_time) * 1000)
                if not rows:
                    ans_text = f"No bills were cancelled {period_label}." if lang == "en" else f"{period_label.capitalize()} koi bill cancel nahi hua."
                    return {
                        "answer": {"text": ans_text, "language": lang},
                        "how": {
                            "plan": f"Checking voided counter bills from {start_d} to {end_d}.",
                            "views_used": ["Counter Returns & Voids"],
                            "row_count": 0,
                            "truncated": False,
                            "duration_ms": duration_ms,
                            "source": "rules",
                            "sql": sql_preview,
                        },
                        "suggestions": ["Top selling items this week", "Sales today", "Staff activity today"],
                    }
                parts = [f"{r['name']}: {r['count']} bill{'s' if r['count'] != 1 else ''}" for r in rows]
                ans_text = f"Bills cancelled {period_label}: " + ", ".join(parts) + "."
                table_rows = [{"Cashier": r["name"], "Cancelled Bills": r["count"]} for r in rows]
                return {
                    "answer": {"text": ans_text, "language": lang},
                    "table": {
                        "columns": [
                            {"name": "Cashier", "label": "Cashier", "kind": "text"},
                            {"name": "Cancelled Bills", "label": "Cancelled Bills", "kind": "number"},
                        ],
                        "rows": table_rows,
                    },
                    "how": {
                        "plan": f"Count of voided counter bills by cashier from {start_d} to {end_d}.",
                        "views_used": ["Counter Returns & Voids"],
                        "row_count": len(rows),
                        "truncated": False,
                        "duration_ms": duration_ms,
                        "source": "rules",
                        "sql": sql_preview,
                    },
                    "suggestions": ["Discounts given today", "Sales today", "Cashier comparison"],
                }

            # Intent 2: supplier dues ("how much do i owe", "supplier due", "sharma ka baki")
            if any(w in q for w in ("owe", "supplier", "baki", "dena", "due", "dues")):
                sql_preview = """SELECT supplier_name, round(total_due_rupees, 2) AS due_rupees, payment_terms_days
FROM copilot.suppliers
WHERE is_active = true AND total_due_rupees > 0
ORDER BY due_rupees DESC;"""
                if not can_see_money:
                    return {
                        "answer": {"text": "Money information is restricted for your role.", "language": lang},
                        "how": {
                            "plan": "Role restriction: staff cannot view financial supplier dues.",
                            "views_used": ["Suppliers & Dues"],
                            "row_count": 0,
                            "truncated": False,
                            "duration_ms": 1,
                            "source": "rules",
                            "sql": "-- Restricted for staff role",
                        },
                        "suggestions": ["Items running low on stock", "Batches expiring soon"],
                    }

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
                duration_ms = int((time.monotonic() - start_time) * 1000)

                matching = []
                for s in sups:
                    if any(term in q for term in s["name"].lower().split()):
                        matching.append(s)
                if not matching:
                    matching = [s for s in sups if s["due_paise"] > 0]

                if not matching:
                    ans_text = "You don't have any outstanding dues to suppliers." if lang == "en" else "Suppliers ka koi baki nahi hai."
                    return {
                        "answer": {"text": ans_text, "big_value": "₹0.00", "language": lang},
                        "how": {
                            "plan": "Calculated total goods received minus payments made for all suppliers.",
                            "views_used": ["Suppliers & Dues"],
                            "row_count": 0,
                            "truncated": False,
                            "duration_ms": duration_ms,
                            "source": "rules",
                            "sql": sql_preview,
                        },
                        "suggestions": ["Recent goods received", "Expenses this month"],
                    }

                total_due = sum(max(0, m["due_paise"]) for m in matching) // 100
                table_rows = [
                    {
                        "Supplier": m["name"],
                        "Amount Due": round(max(0, m["due_paise"]) / 100.0, 2),
                        "Credit Days": m["payment_terms_days"],
                    }
                    for m in matching[:15]
                ]
                ans_text = f"Total supplier dues: ₹{total_due:,.2f}" if lang == "en" else f"Suppliers ka total baki: ₹{total_due:,.2f}"
                return {
                    "answer": {"text": ans_text, "big_value": f"₹{total_due:,.2f}", "language": lang},
                    "table": {
                        "columns": [
                            {"name": "Supplier", "label": "Supplier", "kind": "text"},
                            {"name": "Amount Due", "label": "Amount Due (₹)", "kind": "money", "unit": "INR"},
                            {"name": "Credit Days", "label": "Credit Window", "kind": "number"},
                        ],
                        "rows": table_rows,
                    },
                    "chart": {"type": "bar", "x": "Supplier", "y": "Amount Due"},
                    "how": {
                        "plan": "Aggregating unsettled goods receipt notes minus recorded supplier payments.",
                        "views_used": ["Suppliers & Dues"],
                        "row_count": len(table_rows),
                        "truncated": False,
                        "duration_ms": duration_ms,
                        "source": "rules",
                        "sql": sql_preview,
                    },
                    "suggestions": ["Recent goods received", "Expenses this month", "Sales today"],
                }

            # Intent 3: top selling items ("top items", "sabse zyada kya bika")
            if any(w in q for w in ("top item", "top items", "top selling", "sabse zyada", "best seller", "best sellers")):
                sql_preview = f"""SELECT item_name, sum(qty) AS sold_qty, unit_label,
       round(sum(line_total_rupees), 2) AS total_revenue_rupees
FROM copilot.counter_bill_lines
WHERE sale_date BETWEEN '{start_d}' AND '{end_d}'
GROUP BY item_name, unit_label
ORDER BY total_revenue_rupees DESC
LIMIT 10;"""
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
                    LIMIT 10;
                    """,
                    (store_id, timezone_name, start_d, end_d),
                )
                top_rows = cur.fetchall()
                duration_ms = int((time.monotonic() - start_time) * 1000)
                if not top_rows:
                    ans_text = f"No sales recorded {period_label}."
                    return {
                        "answer": {"text": ans_text, "language": lang},
                        "how": {
                            "plan": f"Checking POS bill line items from {start_d} to {end_d}.",
                            "views_used": ["Counter Bill Lines"],
                            "row_count": 0,
                            "truncated": False,
                            "duration_ms": duration_ms,
                            "source": "rules",
                            "sql": sql_preview,
                        },
                        "suggestions": ["Sales today", "Items running low on stock"],
                    }

                table_rows = []
                for r in top_rows:
                    disp_qty = r["qty"] / 1000.0 if r["unit"] in ("g", "ml") else float(r["qty"])
                    unit_label = "kg" if r["unit"] == "g" else ("L" if r["unit"] == "ml" else "pcs")
                    row_dict = {
                        "Item": r["name"],
                        "Sold Qty": round(disp_qty, 2),
                        "Unit": unit_label,
                    }
                    if can_see_money:
                        row_dict["Revenue"] = round(r["rev"] / 100.0, 2)
                    table_rows.append(row_dict)

                cols = [
                    {"name": "Item", "label": "Item", "kind": "text"},
                    {"name": "Sold Qty", "label": "Sold Qty", "kind": "qty"},
                    {"name": "Unit", "label": "Unit", "kind": "text"},
                ]
                if can_see_money:
                    cols.append({"name": "Revenue", "label": "Revenue (₹)", "kind": "money", "unit": "INR"})

                lead = top_rows[0]
                lead_qty_str = _format_qty_helper(lead["qty"] / 1000.0 if lead["unit"] in ("g", "ml") else lead["qty"], lead["unit"])
                ans_text = f"Top selling item {period_label}: {lead['name']} ({lead_qty_str})."

                return {
                    "answer": {"text": ans_text, "language": lang},
                    "table": {"columns": cols, "rows": table_rows},
                    "chart": {"type": "bar", "x": "Item", "y": "Revenue" if can_see_money else "Sold Qty"},
                    "how": {
                        "plan": f"Ranking top selling items by revenue from {start_d} to {end_d}.",
                        "views_used": ["Counter Bill Lines"],
                        "row_count": len(table_rows),
                        "truncated": False,
                        "duration_ms": duration_ms,
                        "source": "rules",
                        "sql": sql_preview,
                    },
                    "suggestions": ["Compare with last week", "Sales by hour today", "Which items haven't sold in 30 days?"],
                }

            # Intent 4: overall sales in period ("sales today", "kitna becha", "kal ki sale")
            if any(w in q for w in ("sales", "sale", "kamai", "bikri", "total sale", "kitna becha")):
                sql_preview = f"""SELECT count(*) AS total_bills,
       round(coalesce(sum(net_total_rupees), 0), 2) AS total_sales_rupees
FROM copilot.counter_bills
WHERE sale_date BETWEEN '{start_d}' AND '{end_d}';"""
                if not can_see_money:
                    return {
                        "answer": {"text": "Sales and revenue details are restricted for your role.", "language": lang},
                        "how": {
                            "plan": "Role restriction: staff cannot view revenue figures.",
                            "views_used": ["Daily Sales"],
                            "row_count": 0,
                            "truncated": False,
                            "duration_ms": 1,
                            "source": "rules",
                            "sql": "-- Restricted for staff role",
                        },
                        "suggestions": ["Top selling items this week", "Items running low on stock"],
                    }

                cur.execute(
                    """
                    SELECT COUNT(*) as bills, COALESCE(SUM(total_paise), 0) as total
                    FROM pos_sales
                    WHERE store_id = %s AND status <> 'voided'
                      AND (sold_at AT TIME ZONE %s)::date BETWEEN %s AND %s;
                    """,
                    (store_id, timezone_name, start_d, end_d),
                )
                s_row = cur.fetchone()
                duration_ms = int((time.monotonic() - start_time) * 1000)
                bills = s_row["bills"] or 0
                tot = s_row["total"] or 0
                tot_rupees = round(tot / 100.0, 2)

                if lang == "hi-latn":
                    ans_text = f"{period_label.capitalize()} ki counter sale: ₹{tot_rupees:,.2f} ({bills} bills)."
                else:
                    ans_text = f"Counter sales {period_label}: ₹{tot_rupees:,.2f} across {bills} bill{'s' if bills != 1 else ''}."

                return {
                    "answer": {
                        "text": ans_text,
                        "big_value": f"₹{tot_rupees:,.2f}",
                        "language": lang,
                    },
                    "how": {
                        "plan": f"Aggregating completed counter bills from {start_d} to {end_d}.",
                        "views_used": ["Daily Sales", "Counter Bills"],
                        "row_count": 1,
                        "truncated": False,
                        "duration_ms": duration_ms,
                        "source": "rules",
                        "sql": sql_preview,
                    },
                    "suggestions": ["Sales by hour today", "Top 10 items this week", "Sales by payment mode"],
                }

    return None
