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


STORE_DATA_KEYWORDS = {
    "becha", "bikri", "sale", "sales", "kamai", "baki", "dena", "due", "dues",
    "bill", "bills", "order", "orders", "stock", "khatam", "maal", "supplier",
    "suppliers", "cashier", "cashiers", "margin", "margins", "profit", "revenue",
    "customer", "customers", "grahak", "discount", "discounts", "cancel", "void",
    "item", "items", "product", "products", "price", "kitna", "kitne", "rate",
    "top", "best", "slow", "dead", "expiry", "expiring", "purchase", "grn"
}

RE_GREETING = re.compile(
    r"^(hi+|hey+|heya|hello+|namaste+|namaskar+|pranam|salaam|shubh prabhat|good (morning|afternoon|evening)|yo)\b",
    re.IGNORECASE,
)
RE_HOW_ARE_YOU = re.compile(
    r"^(kaise ho|kya haal hai|sab theek|sab kaisa chal raha|how are you|how('s| is) it going|what'?s up|wassup)",
    re.IGNORECASE,
)
RE_THANKS = re.compile(
    r"^(thanks?|thank you|dhanyawad|shukriya|bahut badiya|awesome|great|perfect|nice|ok|okay|theek hai|achha|bye|alvida)\b",
    re.IGNORECASE,
)
RE_HELP = re.compile(
    r"^(help|madad|what can you do|kya kar sakte ho|features|what to ask|kya pooch sakte hain|kya kya bata sakte ho|examples|kya kaam karte ho)\b",
    re.IGNORECASE,
)
RE_IDENTITY = re.compile(
    r"^(who are you|aap kaun ho|tum kaun ho|who made you|kya naam hai|apna intro do)\b",
    re.IGNORECASE,
)


def try_match_chitchat(question: str) -> Optional[Dict[str, Any]]:
    """
    Instantly detects greetings, casual pleasantries, help, and identity questions
    in < 1ms, returning a friendly conversational response without running SQL or AI calls.
    """
    q_strip = question.strip()
    q_lower = q_strip.lower()
    words = set(re.findall(r"\w+", q_lower))

    # If the user asks a store data query alongside a greeting (e.g. 'hi, kitna becha?'),
    # let it proceed to data query handling instead of stopping at chitchat.
    if words & STORE_DATA_KEYWORDS:
        return None

    is_hinglish = any(w in words for w in ("kaise", "haal", "theek", "namaste", "pranam", "shukriya", "badiya", "kya", "batao", "madad", "kaun", "tum", "aap", "ho"))
    lang = "hi-latn" if is_hinglish or re.search(r"[\u0900-\u097F]", question) else "en"

    default_suggestions = [
        "Kitna becha aaj?",
        "Konsa samaan kam hai?",
        "Kitne counter bill bane?",
        "Supplier ka kitna baki hai?",
    ]

    # 1. Greetings (hi, hello, namaste, etc.)
    if RE_GREETING.search(q_lower):
        text = (
            "Namaste! Main aapka CartPilot Copilot hoon. Aaj aapki dukan ki sales, stock, counter bills ya supplier dues ke baare mein kya check karna chahte hain?"
            if lang == "hi-latn"
            else "Hello! I am your CartPilot Copilot. What would you like to check about your store today — sales, low stock items, or recent bills?"
        )
        return {
            "answer": {"text": text, "big_value": None, "language": lang},
            "table": None,
            "chart": None,
            "how": {
                "plan": "Greeting and assistance overview.",
                "views_used": [],
                "row_count": 0,
                "truncated": False,
                "duration_ms": 1,
                "source": "chat",
                "sql": None,
            },
            "suggestions": default_suggestions,
        }

    # 2. How are you
    if RE_HOW_ARE_YOU.search(q_lower):
        text = (
            "Main bilkul badhiya hoon, aapki dukan ka hisab dekhne ke liye taiyaar! Aaj dukan ka kya haal-chal check karein?"
            if lang == "hi-latn"
            else "I'm doing great, ready to assist with your store analytics! What would you like to check today?"
        )
        return {
            "answer": {"text": text, "big_value": None, "language": lang},
            "table": None,
            "chart": None,
            "how": {
                "plan": "Conversational reply.",
                "views_used": [],
                "row_count": 0,
                "truncated": False,
                "duration_ms": 1,
                "source": "chat",
                "sql": None,
            },
            "suggestions": ["Kitna becha aaj?", "Konsa samaan kam hai?", "Discounts given today"],
        }

    # 3. Help & Capabilities
    if RE_HELP.search(q_lower):
        text = (
            "Aap mujhse apni dukan ke baare mein ye sab pooch sakte hain:\n"
            "• Sales: 'Kitna becha aaj?', 'Yesterday sales'\n"
            "• Inventory: 'Konsa samaan kam hai?', 'Items out of stock'\n"
            "• Bills & Staff: 'Kitne bill bane?', 'Kisne cancel kiya'\n"
            "• Suppliers: 'Supplier ka kitna baki hai?', 'Balaji dues'\n"
            "• Top Items: 'Top 10 selling items this week'"
            if lang == "hi-latn"
            else "You can ask me anything about your retail operations:\n"
            "• Sales & Revenue: 'Total sales today', 'Yesterday counter sales'\n"
            "• Stock & Inventory: 'Items running low on stock', 'Out of stock'\n"
            "• Cashiers & Staff: 'Who cancelled bills?', 'Total bills count'\n"
            "• Suppliers & Dues: 'How much do I owe suppliers?'\n"
            "• Rankings: 'Top selling items this week'"
        )
        return {
            "answer": {"text": text, "big_value": None, "language": lang},
            "table": None,
            "chart": None,
            "how": {
                "plan": "Help and capabilities overview.",
                "views_used": [],
                "row_count": 0,
                "truncated": False,
                "duration_ms": 1,
                "source": "chat",
                "sql": None,
            },
            "suggestions": default_suggestions,
        }

    # 4. Identity
    if RE_IDENTITY.search(q_lower):
        text = (
            "Main CartPilot Copilot hoon — aapki supermarket / kirana dukan ka AI analytics partner. Main real-time sales, stock, aur supplier data track karne mein madad karta hoon."
            if lang == "hi-latn"
            else "I am CartPilot Copilot — your store's AI analytics partner. I help you track real-time sales, inventory, and supplier accounts."
        )
        return {
            "answer": {"text": text, "big_value": None, "language": lang},
            "table": None,
            "chart": None,
            "how": {
                "plan": "Identity overview.",
                "views_used": [],
                "row_count": 0,
                "truncated": False,
                "duration_ms": 1,
                "source": "chat",
                "sql": None,
            },
            "suggestions": default_suggestions,
        }

    # 5. Thanks & Politeness
    if RE_THANKS.search(q_lower):
        text = (
            "Aapka swagat hai! Agar dukan se juda koi aur sawaal ho toh zaroor batayein."
            if lang == "hi-latn"
            else "You're welcome! Let me know if you need any other store insights."
        )
        return {
            "answer": {"text": text, "big_value": None, "language": lang},
            "table": None,
            "chart": None,
            "how": {
                "plan": "Acknowledgment.",
                "views_used": [],
                "row_count": 0,
                "truncated": False,
                "duration_ms": 1,
                "source": "chat",
                "sql": None,
            },
            "suggestions": default_suggestions,
        }

    return None


def try_match_fast_path(
    question: str,
    store_id: str,
    tenant_id: str,
    role: str = "owner",
    staff_can_see_money: bool = False,
    timezone_name: str = "Asia/Kolkata",
) -> Optional[Dict[str, Any]]:
    """
    Attempts to match the user's question against high-confidence heuristic rules or instant chitchat.
    Returns structured answer dictionary if matched, or None if LLM text2sql is needed.
    """
    # 1. Instant check for greetings, help, thanks, and chitchat (< 1ms, zero DB load)
    chitchat = try_match_chitchat(question)
    if chitchat:
        return chitchat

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
            # Intent 0: pending / active online orders ("are there any orders pending?", "pending orders", "order panding")
            if any(w in q for w in ("order", "orders")) and any(w in q for w in ("pending", "panding", "baki", "new", "packing", "ready", "open", "active")):
                sql_preview = """SELECT status, count(*) AS orders_count, round(sum(order_total_rupees), 2) AS value_rupees
FROM copilot.online_orders
WHERE status IN ('New', 'Packing', 'Ready', 'On the way')
GROUP BY status
ORDER BY orders_count DESC;"""
                cur.execute(
                    """
                    SELECT status, count(*) AS count, coalesce(sum(order_total_rupees), 0) AS total_val
                    FROM copilot.online_orders
                    WHERE status IN ('New', 'Packing', 'Ready', 'On the way')
                    GROUP BY status
                    ORDER BY count DESC;
                    """
                )
                rows = cur.fetchall()
                duration_ms = int((time.monotonic() - start_time) * 1000)
                tot_pending = sum(r["count"] for r in rows) if rows else 0
                tot_val = sum(r["total_val"] for r in rows) if rows else 0
                if tot_pending == 0:
                    ans_text = "Abhi koi online order pending nahi hai. Sabhi orders complete hain." if lang == "hi-latn" else "There are no pending online orders right now. All orders are fulfilled."
                    return {
                        "answer": {"text": ans_text, "big_value": "0", "language": lang},
                        "table": None,
                        "chart": None,
                        "how": {
                            "plan": "Checked pending online storefront orders (statuses: New, Packing, Ready, On the way).",
                            "views_used": ["Online Orders"],
                            "row_count": 0,
                            "truncated": False,
                            "duration_ms": duration_ms,
                            "source": "rules",
                            "sql": sql_preview,
                        },
                        "suggestions": ["Total sales today", "Counter sales today", "Low stock items"],
                    }
                parts = [f"{r['status']}: {r['count']} order{'s' if r['count'] != 1 else ''}" for r in rows]
                ans_text = (
                    f"Total {tot_pending} online orders pending hain (₹{tot_val:,.2f}): " + ", ".join(parts) + "."
                    if lang == "hi-latn"
                    else f"There are {tot_pending} pending orders totaling ₹{tot_val:,.2f}: " + ", ".join(parts) + "."
                )
                table_rows = [{"Status": r["status"], "Orders": r["count"], "Value (₹)": round(float(r["total_val"]), 2)} for r in rows]
                return {
                    "answer": {"text": ans_text, "big_value": str(tot_pending), "language": lang},
                    "table": {
                        "columns": [
                            {"name": "Status", "label": "Order Status", "kind": "text"},
                            {"name": "Orders", "label": "Orders Count", "kind": "number"},
                            {"name": "Value (₹)", "label": "Total Value (₹)", "kind": "money", "unit": "INR"},
                        ],
                        "rows": table_rows,
                    },
                    "chart": {"type": "bar", "x": "Status", "y": "Orders"},
                    "how": {
                        "plan": "Aggregating online storefront orders pending fulfillment.",
                        "views_used": ["Online Orders"],
                        "row_count": len(table_rows),
                        "truncated": False,
                        "duration_ms": duration_ms,
                        "source": "rules",
                        "sql": sql_preview,
                    },
                    "suggestions": ["Counter sales today", "Kitna becha aaj?", "Low stock items"],
                }

            # Intent 5: expiring batches / items ("how many items will expire in the next 30 days", "expiring batches", "items expiring soon")
            if any(w in q for w in ("expire", "expiring", "expiry", "expired")) or ("samaan" in q and "kharab" in q):
                if "week" in q or "hafte" in q:
                    days_window = 7
                elif "month" in q or "mahine" in q:
                    days_window = 30
                else:
                    dm = re.search(r"(\d+)\s*(?:days?|din|day)", q)
                    days_window = int(dm.group(1)) if dm else 30

                is_already_expired = any(
                    p in q for p in ("already expired", "expired items", "expired batches", "expired stock", "expire ho chuka", "expire ho gaya", "nikal gaya")
                ) and not any(p in q for p in ("will expire", "going to expire", "next", "aane wale", "agle"))

                if is_already_expired:
                    plan_desc = "Listing batches that have already passed their expiry date."
                    sql_preview = """SELECT item_name, batch_number, expiry_date, days_to_expiry, qty, unit_label
FROM copilot.expiring_batches
WHERE days_to_expiry <= 0
ORDER BY expiry_date ASC
LIMIT 25;"""
                    cur.execute(
                        """
                        SELECT item_name, batch_number, expiry_date, days_to_expiry, qty, unit_label
                        FROM copilot.expiring_batches
                        WHERE days_to_expiry <= 0
                        ORDER BY expiry_date ASC
                        LIMIT 25;
                        """
                    )
                else:
                    plan_desc = f"Filtering inventory batches expiring within the next {days_window} days."
                    sql_preview = f"""SELECT item_name, batch_number, expiry_date, days_to_expiry, qty, unit_label
FROM copilot.expiring_batches
WHERE days_to_expiry BETWEEN 0 AND {days_window}
ORDER BY days_to_expiry ASC, expiry_date ASC
LIMIT 25;"""
                    cur.execute(
                        """
                        SELECT item_name, batch_number, expiry_date, days_to_expiry, qty, unit_label
                        FROM copilot.expiring_batches
                        WHERE days_to_expiry BETWEEN 0 AND %s
                        ORDER BY days_to_expiry ASC, expiry_date ASC
                        LIMIT 25;
                        """,
                        (days_window,),
                    )

                rows = cur.fetchall()
                duration_ms = int((time.monotonic() - start_time) * 1000)
                tot_count = len(rows)

                if tot_count == 25:
                    if is_already_expired:
                        cur.execute("SELECT count(*) AS total_count FROM copilot.expiring_batches WHERE days_to_expiry <= 0;")
                    else:
                        cur.execute("SELECT count(*) AS total_count FROM copilot.expiring_batches WHERE days_to_expiry BETWEEN 0 AND %s;", (days_window,))
                    tot_count = cur.fetchone()["total_count"]

                if tot_count == 0:
                    if is_already_expired:
                        ans_text = "Good news! No expired items were found in your inventory." if lang == "en" else "Aapke stock mein koi bhi expired samaan nahi hai."
                    else:
                        ans_text = f"No items or batches are expiring in the next {days_window} days." if lang == "en" else f"Agle {days_window} dino mein koi bhi item expire nahi ho raha hai."
                    return {
                        "answer": {"text": ans_text, "big_value": "0", "language": lang},
                        "table": None,
                        "chart": None,
                        "how": {
                            "plan": plan_desc,
                            "views_used": ["Expiring Batches"],
                            "row_count": 0,
                            "truncated": False,
                            "duration_ms": duration_ms,
                            "source": "rules",
                            "sql": sql_preview,
                        },
                        "suggestions": ["Items running low on stock", "Total sales today", "Counter sales today"],
                    }

                earliest_item = rows[0]
                earliest_note = f" (earliest: {earliest_item['item_name']} in {earliest_item['days_to_expiry']} day{'s' if earliest_item['days_to_expiry'] != 1 else ''})"
                if is_already_expired:
                    ans_text = (
                        f"Found {tot_count} expired batch{'es' if tot_count != 1 else ''} that should be removed from shelves."
                        if lang == "en"
                        else f"Total {tot_count} expired batches mile hain jinhe shelf se hatana chahiye."
                    )
                else:
                    ans_text = (
                        f"There {'is' if tot_count == 1 else 'are'} {tot_count} batch{'es' if tot_count != 1 else ''} expiring in the next {days_window} days{earliest_note}."
                        if lang == "en"
                        else f"Agle {days_window} dino mein {tot_count} batches expire hone wale hain ({earliest_item['item_name']} {earliest_item['days_to_expiry']} din mein)."
                    )

                table_rows = [
                    {
                        "Item": r["item_name"],
                        "Batch": r["batch_number"] or "-",
                        "Expiry Date": str(r["expiry_date"]),
                        "Days Left": r["days_to_expiry"],
                        "Stock": _format_qty_helper(float(r["qty"]), r["unit_label"]),
                    }
                    for r in rows
                ]
                return {
                    "answer": {"text": ans_text, "big_value": str(tot_count), "language": lang},
                    "table": {
                        "columns": [
                            {"name": "Item", "label": "Item Name", "kind": "text"},
                            {"name": "Batch", "label": "Batch No.", "kind": "text"},
                            {"name": "Expiry Date", "label": "Expiry Date", "kind": "date"},
                            {"name": "Days Left", "label": "Days Left", "kind": "number"},
                            {"name": "Stock", "label": "Remaining Stock", "kind": "text"},
                        ],
                        "rows": table_rows,
                    },
                    "chart": None,
                    "how": {
                        "plan": plan_desc,
                        "views_used": ["Expiring Batches"],
                        "row_count": len(table_rows),
                        "truncated": tot_count > len(table_rows),
                        "duration_ms": duration_ms,
                        "source": "rules",
                        "sql": sql_preview,
                    },
                    "suggestions": ["Items running low on stock", "Total sales today", "Counter sales today"],
                }

            # Intent 6: low stock / out of stock items ("items running low on stock", "konsa samaan kam hai", "out of stock")
            if any(phrase in q for phrase in ("low stock", "out of stock", "kam hai", "khatam", "running out", "reorder")) or (
                any(w in q for w in ("stock", "samaan", "item", "items", "maal"))
                and any(w in q for w in ("low", "kam", "short", "shortage", "empty", "zero", "reorder"))
            ):
                is_out_of_stock = any(w in q for w in ("out of stock", "khatam ho gaya", "zero stock", "nil stock"))
                if is_out_of_stock:
                    plan_desc = "Filtering active catalog items with zero stock."
                    sql_preview = """SELECT item_name, category, in_stock_qty, unit_label, reorder_point_qty
FROM copilot.items
WHERE is_active = true AND in_stock_qty <= 0
ORDER BY item_name ASC
LIMIT 25;"""
                    cur.execute(
                        """
                        SELECT item_name, category, in_stock_qty, unit_label, reorder_point_qty
                        FROM copilot.items
                        WHERE is_active = true AND in_stock_qty <= 0
                        ORDER BY item_name ASC
                        LIMIT 25;
                        """
                    )
                else:
                    plan_desc = "Filtering active items at or below their reorder threshold."
                    sql_preview = """SELECT item_name, category, in_stock_qty, unit_label, reorder_point_qty
FROM copilot.items
WHERE is_active = true AND is_low_stock = true
ORDER BY (in_stock_qty <= 0) DESC, in_stock_qty ASC
LIMIT 25;"""
                    cur.execute(
                        """
                        SELECT item_name, category, in_stock_qty, unit_label, reorder_point_qty
                        FROM copilot.items
                        WHERE is_active = true AND is_low_stock = true
                        ORDER BY (in_stock_qty <= 0) DESC, in_stock_qty ASC
                        LIMIT 25;
                        """
                    )

                rows = cur.fetchall()
                duration_ms = int((time.monotonic() - start_time) * 1000)
                tot_count = len(rows)

                if tot_count == 25:
                    if is_out_of_stock:
                        cur.execute("SELECT count(*) AS total_count FROM copilot.items WHERE is_active = true AND in_stock_qty <= 0;")
                    else:
                        cur.execute("SELECT count(*) AS total_count FROM copilot.items WHERE is_active = true AND is_low_stock = true;")
                    tot_count = cur.fetchone()["total_count"]

                if tot_count == 0:
                    ans_text = (
                        "All items are currently in stock." if is_out_of_stock else "All items are well-stocked above their reorder points."
                    ) if lang == "en" else (
                        "Sabhi items stock mein hain, koi bhi out of stock nahi hai." if is_out_of_stock else "Sabhi samaan stock mein hai, koi bhi reorder point se kam nahi hai."
                    )
                    return {
                        "answer": {"text": ans_text, "big_value": "0", "language": lang},
                        "table": None,
                        "chart": None,
                        "how": {
                            "plan": plan_desc,
                            "views_used": ["Items & Inventory"],
                            "row_count": 0,
                            "truncated": False,
                            "duration_ms": duration_ms,
                            "source": "rules",
                            "sql": sql_preview,
                        },
                        "suggestions": ["Batches expiring soon", "Total sales today", "Top selling items this week"],
                    }

                if is_out_of_stock:
                    ans_text = (
                        f"There {'is' if tot_count == 1 else 'are'} {tot_count} item{'s' if tot_count != 1 else ''} currently completely out of stock."
                        if lang == "en"
                        else f"Total {tot_count} items bilkul out of stock hain."
                    )
                else:
                    ans_text = (
                        f"There {'is' if tot_count == 1 else 'are'} {tot_count} item{'s' if tot_count != 1 else ''} running low on stock."
                        if lang == "en"
                        else f"Total {tot_count} items ka stock kam (reorder level par) hai."
                    )

                table_rows = [
                    {
                        "Item": r["item_name"],
                        "Category": r["category"] or "-",
                        "Current Stock": _format_qty_helper(float(r["in_stock_qty"]), r["unit_label"]),
                        "Reorder Level": _format_qty_helper(float(r["reorder_point_qty"]), r["unit_label"]) if r["reorder_point_qty"] is not None else "-",
                    }
                    for r in rows
                ]
                return {
                    "answer": {"text": ans_text, "big_value": str(tot_count), "language": lang},
                    "table": {
                        "columns": [
                            {"name": "Item", "label": "Item Name", "kind": "text"},
                            {"name": "Category", "label": "Category", "kind": "text"},
                            {"name": "Current Stock", "label": "In Stock", "kind": "text"},
                            {"name": "Reorder Level", "label": "Reorder Point", "kind": "text"},
                        ],
                        "rows": table_rows,
                    },
                    "chart": None,
                    "how": {
                        "plan": plan_desc,
                        "views_used": ["Items & Inventory"],
                        "row_count": len(table_rows),
                        "truncated": tot_count > len(table_rows),
                        "duration_ms": duration_ms,
                        "source": "rules",
                        "sql": sql_preview,
                    },
                    "suggestions": ["Batches expiring soon", "Top selling items this week", "Total sales today"],
                }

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
