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
from cartpilot_common.db import transaction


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
                    SELECT by_person AS name, COUNT(*) AS count
                    FROM copilot.counter_returns
                    WHERE kind = 'cancelled bill'
                      AND return_date BETWEEN %s AND %s
                    GROUP BY by_person;
                    """,
                    (start_d, end_d),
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
                    SELECT supplier_name AS name, payment_terms_days,
                           ROUND(COALESCE(amount_due_rupees, 0) * 100)::bigint AS due_paise
                    FROM copilot.suppliers;
                    """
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
                    SELECT item_name AS name, unit_label AS unit, SUM(qty) as qty,
                           ROUND(SUM(line_total_rupees) * 100)::bigint as rev
                    FROM copilot.counter_bill_lines
                    WHERE sale_date BETWEEN %s AND %s
                    GROUP BY item_name, unit_label
                    ORDER BY rev DESC
                    LIMIT 10;
                    """,
                    (start_d, end_d),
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

            # Intent 4: overall sales in period ("sales today", "kitna becha", "counter sale", "online sale")
            sales_keywords = (
                "sales", "sale", "kamai", "bikri", "total sale", "total sales",
                "kitna becha", "sell", "revenue", "turnover", "online order", "online orders",
            )
            if any(w in q for w in sales_keywords):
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
                    SELECT
                        COALESCE(SUM(total_sales_rupees), 0) AS total_sales,
                        COALESCE(SUM(counter_sales_rupees), 0) AS counter_sales,
                        COALESCE(SUM(online_sales_rupees), 0) AS online_sales,
                        COALESCE(SUM(counter_returns_rupees), 0) AS returns,
                        COALESCE(SUM(bills_count), 0)::integer AS bills_count,
                        COALESCE(SUM(online_orders_completed), 0)::integer AS online_orders_completed
                    FROM copilot.daily_sales
                    WHERE sale_date BETWEEN %s AND %s;
                    """,
                    (start_d, end_d),
                )
                s_row = cur.fetchone()
                duration_ms = int((time.monotonic() - start_time) * 1000)

                tot_rupees = round(float(s_row["total_sales"] or 0), 2)
                counter_rupees = round(float(s_row["counter_sales"] or 0), 2)
                online_rupees = round(float(s_row["online_sales"] or 0), 2)
                returns_rupees = round(float(s_row["returns"] or 0), 2)
                bills = int(s_row["bills_count"] or 0)
                online_orders = int(s_row["online_orders_completed"] or 0)

                # Check if specifically counter-only or online-only
                is_counter_only = (
                    any(w in q for w in ("counter", "pos", "offline", "dukaan pe", "counter pe"))
                    and not any(w in q for w in ("total", "both", "dono", "sab", "overall", "online"))
                )
                is_online_only = (
                    any(w in q for w in ("online", "storefront", "website", "web order", "web orders", "app order", "app orders"))
                    and not any(w in q for w in ("total", "both", "dono", "sab", "overall", "counter", "pos"))
                )

                if is_counter_only:
                    big_value = f"₹{counter_rupees:,.2f}"
                    if lang == "hi-latn":
                        ans_text = f"{period_label.capitalize()} ki counter sale: ₹{counter_rupees:,.2f} ({bills} bills)."
                    else:
                        ans_text = f"Counter sales {period_label}: ₹{counter_rupees:,.2f} across {bills} bill{'s' if bills != 1 else ''}."

                    sql_preview = f"""SELECT sum(bills_count) AS total_bills,
       round(coalesce(sum(counter_sales_rupees), 0), 2) AS counter_sales_rupees
FROM copilot.daily_sales
WHERE sale_date BETWEEN '{start_d}' AND '{end_d}';"""

                    return {
                        "answer": {
                            "text": ans_text,
                            "big_value": big_value,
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
                        "suggestions": ["Online sales today", "Total sales today", "Sales by hour today", "Top 10 items this week"],
                    }

                elif is_online_only:
                    big_value = f"₹{online_rupees:,.2f}"
                    if lang == "hi-latn":
                        ans_text = f"{period_label.capitalize()} ki online sale: ₹{online_rupees:,.2f} ({online_orders} completed orders)."
                    else:
                        ans_text = f"Online sales {period_label}: ₹{online_rupees:,.2f} across {online_orders} completed order{'s' if online_orders != 1 else ''}."

                    sql_preview = f"""SELECT sum(online_orders_completed) AS total_orders,
       round(coalesce(sum(online_sales_rupees), 0), 2) AS online_sales_rupees
FROM copilot.daily_sales
WHERE sale_date BETWEEN '{start_d}' AND '{end_d}';"""

                    return {
                        "answer": {
                            "text": ans_text,
                            "big_value": big_value,
                            "language": lang,
                        },
                        "how": {
                            "plan": f"Aggregating completed online storefront orders from {start_d} to {end_d}.",
                            "views_used": ["Daily Sales", "Online Orders"],
                            "row_count": 1,
                            "truncated": False,
                            "duration_ms": duration_ms,
                            "source": "rules",
                            "sql": sql_preview,
                        },
                        "suggestions": ["Counter sales today", "Total sales today", "Sales by hour today", "Top 10 items this week"],
                    }

                else:
                    # Total sales (both counter and online)
                    big_value = f"₹{tot_rupees:,.2f}"
                    if online_rupees > 0 or online_orders > 0:
                        if lang == "hi-latn":
                            ans_text = f"{period_label.capitalize()} ki total sale: ₹{tot_rupees:,.2f} (Counter: ₹{counter_rupees:,.2f} across {bills} bills · Online: ₹{online_rupees:,.2f} across {online_orders} order{'s' if online_orders != 1 else ''})."
                        else:
                            ans_text = f"Total sales {period_label}: ₹{tot_rupees:,.2f} (Counter: ₹{counter_rupees:,.2f} across {bills} bill{'s' if bills != 1 else ''} · Online: ₹{online_rupees:,.2f} across {online_orders} order{'s' if online_orders != 1 else ''})."
                    else:
                        if lang == "hi-latn":
                            ans_text = f"{period_label.capitalize()} ki total sale: ₹{tot_rupees:,.2f} ({bills} bills, sabhi counter se)."
                        else:
                            ans_text = f"Total sales {period_label}: ₹{tot_rupees:,.2f} across {bills} bill{'s' if bills != 1 else ''} (all from counter)."

                    table_rows = [
                        {"Channel": "Counter (POS)", "Sales": counter_rupees, "Orders / Bills": bills},
                        {"Channel": "Online Storefront", "Sales": online_rupees, "Orders / Bills": online_orders},
                    ]
                    if returns_rupees > 0:
                        table_rows.append({"Channel": "Returns / Refunds", "Sales": -returns_rupees, "Orders / Bills": 0})

                    table = {
                        "columns": [
                            {"name": "Channel", "label": "Sales Channel", "kind": "text"},
                            {"name": "Sales", "label": "Sales (₹)", "kind": "money", "unit": "INR"},
                            {"name": "Orders / Bills", "label": "Bills / Orders", "kind": "number"},
                        ],
                        "rows": table_rows,
                    }
                    chart = {"type": "bar", "x": "Channel", "y": "Sales"}

                    sql_preview = f"""SELECT round(sum(total_sales_rupees), 2) AS total_sales_rupees,
       round(sum(counter_sales_rupees), 2) AS counter_sales_rupees,
       round(sum(online_sales_rupees), 2) AS online_sales_rupees,
       sum(bills_count) AS total_counter_bills,
       sum(online_orders_completed) AS total_online_orders
FROM copilot.daily_sales
WHERE sale_date BETWEEN '{start_d}' AND '{end_d}';"""

                    return {
                        "answer": {
                            "text": ans_text,
                            "big_value": big_value,
                            "language": lang,
                        },
                        "table": table,
                        "chart": chart,
                        "how": {
                            "plan": f"Aggregating total sales (counter POS and online storefront) from {start_d} to {end_d}.",
                            "views_used": ["Daily Sales"],
                            "row_count": len(table_rows),
                            "truncated": False,
                            "duration_ms": duration_ms,
                            "source": "rules",
                            "sql": sql_preview,
                        },
                        "suggestions": ["Counter sales today", "Online orders today", "Sales by hour today", "Top 10 items this week"],
                    }

    return None
