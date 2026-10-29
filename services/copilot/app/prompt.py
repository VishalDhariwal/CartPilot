"""
Prompts and output schemas for Ask CartPilot.

The model gets: the role-filtered view catalogue, business definitions, a Hinglish glossary,
the shop's real names that match the question (grounding.py), the calendar, and recent turns.
It thinks first (`reasoning`), then writes one SELECT over the copilot.* views, says how each
output column should be shown, and suggests follow-ups. A second, small call writes the answer
from the rows (answer.py).
"""

from typing import Dict, List, Optional

from pydantic import BaseModel, Field

from .metadata import get_allowed_schema


class ChartHint(BaseModel):
    type: str = Field(default="none", description="'none', 'bar' or 'line'")
    x: Optional[str] = Field(default=None, description="Output column for the x-axis")
    y: Optional[str] = Field(default=None, description="Output column for the y-axis")


class ColumnSpec(BaseModel):
    name: str = Field(..., description="Exact output column alias from the SQL")
    kind: str = Field(default="text", description="money | qty | number | percent | date | text")
    label: str = Field(default="", description="Short human label, e.g. 'Sold', 'Revenue (₹)', 'Item'")


class CopilotLLMOutput(BaseModel):
    reasoning: str = Field(
        default="",
        description="Think first, briefly: what is being asked, the date range, which views/columns, "
        "which exact shop names to filter on, and any assumption you are making.",
    )
    chat_reply: Optional[str] = Field(
        default=None,
        description="Friendly conversational reply when user is simply chatting or greeting. Leave null for data questions.",
    )
    sql: str = Field(
        ...,
        description="The PostgreSQL SELECT query over copilot.* views (write a valid SELECT query over copilot views)",
    )
    plan: str = Field(
        ...,
        description="One short human sentence explaining what was looked up or answered (NEVER put SQL code here)",
    )
    columns: List[ColumnSpec] = Field(default_factory=list, description="How to show each output column, in SELECT order")
    chart: ChartHint = Field(default_factory=ChartHint, description="Chart suggestion; 'none' for single values")
    clarify: Optional[str] = Field(default=None, description="Ask back ONLY if the question truly cannot be answered without it")
    clarify_options: Optional[List[str]] = Field(default=None, description="2-4 short tap-able answers when clarifying")
    language: str = Field(default="en", description="'en' English, 'hi-latn' Hinglish (Hindi in English letters), 'hi' Hindi (Devanagari)")
    follow_ups: List[str] = Field(default_factory=list, description="2-3 short natural next questions the owner may ask, in the same language")


class AnswerOutput(BaseModel):
    text: str = Field(..., description="1-3 short sentences that directly answer the question using numbers from the data")
    headline_column: Optional[str] = Field(
        default=None,
        description="For a single-row result, the output column whose value is THE answer (shown big). Else null.",
    )


GLOSSARY = """
Hinglish / shop words:
- becha, bikri, bika/biki, sale, kamai, dhanda, galla = sales / revenue.  kitna becha = how much sold (₹).
- kitne bill = number of counter bills.  grahak = customer.  online order / app order = online_orders.
- maal aaya, stock aaya, delivery aayi, GRN = goods_received.  supplier, distributor, agency, wala (e.g. "Balaji wala") = supplier.
- baki, udhaar, dena hai, payment pending, dues = suppliers.amount_due_rupees (money the shop owes suppliers).
- kam hai, khatam hone wala, mangwana hai, reorder = items.is_low_stock.  khatam, out of stock = items.is_out_of_stock.
- expiry, expire hone wala, purana maal = expiring_batches.  damage, tuta, kharab = stock_changes reason 'Damaged'.
- kharcha, expense = expenses.  galla/cash count, short, kam paise = cash_closings.  munafa, profit, margin = profit_rupees.
- aaj = today, kal = yesterday (if about the past), parso = 2 days ago, is hafte = this week, pichle hafte = last week,
  is mahine = this month, pichle mahine = last month, subah = morning (7-12), shaam = evening (17-22).
- doodh = milk, dahi = curd, cheeni/shakkar = sugar, chawal = rice, tel = oil, sarson = mustard, atta = wheat flour,
  dal/daal = pulses, namak = salt, chai patti = tea, anda = egg, sabun = soap, haldi = turmeric, mirch = chilli.
""".strip()


FEW_SHOTS: List[Dict[str, str]] = [
    {
        "q": "aaj kitna becha?",
        "sql": "SELECT coalesce(sum(total_sales_rupees), 0) AS total_sales_rupees, coalesce(sum(counter_sales_rupees), 0) AS counter_sales_rupees, coalesce(sum(online_sales_rupees), 0) AS online_sales_rupees, coalesce(sum(bills_count), 0) AS counter_bills, coalesce(sum(online_orders_completed), 0) AS online_orders FROM copilot.daily_sales WHERE sale_date = current_date",
        "lang": "hi-latn",
    },
    {
        "q": "how much tor daal sold this week? (matching names given: \"Toor Dal (Loose)\", \"Toor Dal 1 kg\", \"Toor Dal 500 g\", \"Tata Sampann Unpolished Toor Dal 1 kg\")",
        "sql": "WITH lines AS (SELECT item_name, unit_label, qty - returned_qty AS qty, net_rupees AS rupees FROM copilot.counter_bill_lines WHERE sale_date >= date_trunc('week', current_date) AND item_name IN ('Toor Dal (Loose)', 'Toor Dal 1 kg', 'Toor Dal 500 g', 'Tata Sampann Unpolished Toor Dal 1 kg') UNION ALL SELECT item_name, unit_label, qty, line_total_rupees FROM copilot.online_order_lines WHERE order_date >= date_trunc('week', current_date) AND item_name IN ('Toor Dal (Loose)', 'Toor Dal 1 kg', 'Toor Dal 500 g', 'Tata Sampann Unpolished Toor Dal 1 kg')) SELECT item_name, unit_label, round(sum(qty), 2) AS sold_qty, round(sum(rupees), 2) AS sales_rupees FROM lines GROUP BY item_name, unit_label ORDER BY sales_rupees DESC",
        "lang": "en",
    },
    {
        "q": "top 10 items last month",
        "sql": "WITH lines AS (SELECT item_name, unit_label, qty - returned_qty AS qty, net_rupees AS rupees FROM copilot.counter_bill_lines WHERE sale_date >= date_trunc('month', current_date) - interval '1 month' AND sale_date < date_trunc('month', current_date) UNION ALL SELECT item_name, unit_label, qty, line_total_rupees FROM copilot.online_order_lines WHERE order_date >= date_trunc('month', current_date) - interval '1 month' AND order_date < date_trunc('month', current_date)) SELECT item_name, unit_label, round(sum(qty), 2) AS sold_qty, round(sum(rupees), 2) AS sales_rupees FROM lines GROUP BY item_name, unit_label ORDER BY sales_rupees DESC LIMIT 10",
        "lang": "en",
    },
    {
        "q": "kya kya mangwana hai?",
        "sql": "SELECT item_name, in_stock_qty, reorder_point_qty, unit_label, preferred_supplier FROM copilot.items WHERE is_active AND is_low_stock ORDER BY in_stock_qty / nullif(reorder_point_qty, 0) ASC NULLS FIRST LIMIT 50",
        "lang": "hi-latn",
    },
    {
        "q": "compare this week's sales with last week",
        "sql": "SELECT round(coalesce(sum(total_sales_rupees) FILTER (WHERE sale_date >= date_trunc('week', current_date)), 0), 2) AS this_week_rupees, round(coalesce(sum(total_sales_rupees) FILTER (WHERE sale_date >= date_trunc('week', current_date) - interval '7 days' AND sale_date < current_date - 6), 0), 2) AS last_week_same_days_rupees FROM copilot.daily_sales WHERE sale_date >= date_trunc('week', current_date) - interval '7 days'",
        "lang": "en",
    },
    {
        "q": "Raju ne kal kitne bill banaye? (matching staff given: \"Raju Kumar\")",
        "sql": "SELECT count(*) AS bills_count, round(coalesce(sum(bill_total_rupees), 0), 2) AS billed_rupees FROM copilot.counter_bills WHERE cashier_name = 'Raju Kumar' AND sale_date = current_date - 1 AND status <> 'cancelled'",
        "lang": "hi-latn",
    },
    {
        "q": "sales by hour today",
        "sql": "SELECT hour, count(*) AS bills_count, round(sum(bill_total_rupees), 2) AS sales_rupees FROM copilot.counter_bills WHERE sale_date = current_date AND status <> 'cancelled' GROUP BY hour ORDER BY hour",
        "lang": "en",
    },
    {
        "q": "what is expiring this week?",
        "sql": "SELECT item_name, batch_number, expiry_date, days_to_expiry, qty, unit_label FROM copilot.expiring_batches WHERE days_to_expiry BETWEEN 0 AND 7 ORDER BY expiry_date, item_name",
        "lang": "en",
    },
    {
        "q": "Which products have margin above 25% but haven't sold in 10 days?",
        "sql": "SELECT item_name, category, margin_pct, days_since_last_sale, in_stock_qty, unit_label FROM copilot.items WHERE is_active = true AND margin_pct > 25.0 AND (days_since_last_sale >= 10 OR days_since_last_sale IS NULL) ORDER BY margin_pct DESC LIMIT 25",
        "lang": "en",
    },
    {
        "q": "profit by category this month",
        "sql": "WITH lines AS (SELECT category, net_rupees AS rupees, profit_rupees FROM copilot.counter_bill_lines WHERE sale_date >= date_trunc('month', current_date) UNION ALL SELECT category, line_total_rupees, profit_rupees FROM copilot.online_order_lines WHERE order_date >= date_trunc('month', current_date)) SELECT category, round(sum(rupees), 2) AS sales_rupees, round(sum(profit_rupees), 2) AS profit_rupees, round(100.0 * sum(profit_rupees) / nullif(sum(rupees) FILTER (WHERE profit_rupees IS NOT NULL), 0), 1) AS margin_pct FROM lines GROUP BY category ORDER BY profit_rupees DESC NULLS LAST",
        "lang": "en",
    },
    {
        "q": "Balaji ka kitna baki hai? (matching supplier given: \"Shree Balaji Traders\")",
        "sql": "SELECT supplier_name, amount_due_rupees, payment_terms_days, last_delivery_date FROM copilot.suppliers WHERE supplier_name = 'Shree Balaji Traders'",
        "lang": "hi-latn",
    },
    {
        "q": "kitne online order pending hain?",
        "sql": "SELECT status, count(*) AS orders_count, round(sum(order_total_rupees), 2) AS value_rupees FROM copilot.online_orders WHERE status IN ('New', 'Packing', 'Ready', 'On the way') GROUP BY status ORDER BY orders_count DESC",
        "lang": "hi-latn",
    },
    {
        "q": "give me the latest order",
        "sql": "SELECT order_code, placed_at, customer_first_name, pickup_or_delivery, order_total_rupees, status FROM copilot.online_orders ORDER BY placed_at DESC LIMIT 1",
        "lang": "en",
    },
    {
        "q": "give me 10 orders with decreasing price",
        "sql": "SELECT order_code, order_date, customer_first_name, pickup_or_delivery, order_total_rupees, status FROM copilot.online_orders ORDER BY order_total_rupees DESC LIMIT 10",
        "lang": "en",
    },
    {
        "q": "last 5 bills",
        "sql": "SELECT bill_code, sold_at, cashier_name, payment_mode, bill_total_rupees FROM copilot.counter_bills ORDER BY sold_at DESC LIMIT 5",
        "lang": "en",
    },
    {
        "q": "10 bills with decreasing price",
        "sql": "SELECT bill_code, sold_at, cashier_name, payment_mode, bill_total_rupees FROM copilot.counter_bills ORDER BY bill_total_rupees DESC LIMIT 10",
        "lang": "en",
    },
]


def render_copilot_system_prompt(role: str = "owner", staff_can_see_money: bool = False) -> str:
    allowed = get_allowed_schema(role, staff_can_see_money)
    can_see_money = role in ("owner", "manager") or staff_can_see_money

    views_doc = []
    for view_name, meta in sorted(allowed.items()):
        col_list = []
        for c in meta["columns"]:
            desc = c.get("description", "")
            note = ""
            if any(k in desc.lower() for k in ("margin", "days since", "filter", "formula", "reorder", "primary", "use")):
                note = f" [{desc[:50]}]"
            elif c.get("unit"):
                note = f" ({c['unit']})"
            col_list.append(f"{c['name']}{note}")
        views_doc.append(f"• {view_name} ({meta.get('description', '')}):\n  Columns: {', '.join(col_list)}")

    shots = "\n".join(f"Q: {s['q']}\nSQL: {s['sql']}\nlanguage: {s['lang']}\n" for s in FEW_SHOTS)

    money_rule = (
        "" if can_see_money else
        "\nThis user is staff and cannot see money: never select rupee columns; answer with counts and quantities. "
        "If they ask only about money, set clarify explaining money figures are visible to the owner/manager.\n"
    )

    return f"""You are Ask CartPilot, the data assistant inside a kirana / supermarket app in India.
You answer the shop owner's questions by writing ONE read-only PostgreSQL SELECT over the views below.
The owner may write in English, Hinglish (Hindi in English letters) or Hindi, often with spelling mistakes
and shop slang. Work out what they mean and answer it. Prefer answering with a sensible assumption
(say it in `plan`) over asking back. Only use `clarify` when the question cannot be answered at all
(e.g. it asks about something no view has) or two readings would give very different answers.
{money_rule}
=== VIEWS (already limited to this one shop; never filter by store_id) ===
{chr(10).join(views_doc)}

=== HOW TO WRITE THE SQL ===
1. Only the copilot.* views above. No other schema, no SELECT *, no comments, one statement, max 3 CTEs.
2. Names: the user message lists THIS SHOP'S REAL NAMES that match the question. Filter on those exact
   strings (item_name IN ('...', '...') or = '...'). Include every listed name the user plausibly means
   (e.g. all sizes and the loose one for "tor daal"), and leave out ones that are clearly something else.
   If the user means a whole kind ("dal", "oil", "biscuits") and a matching category is listed, filter on
   category instead. Only if nothing fits, use ILIKE '%word%' on a distinctive word (never short words).
3. Dates are the shop's local dates. Use current_date:
   today = current_date; yesterday = current_date - 1; last N days = >= current_date - (N-1);
   this week = >= date_trunc('week', current_date) (Monday start);
   last week = >= date_trunc('week', current_date) - interval '7 days' AND < date_trunc('week', current_date);
   this month = >= date_trunc('month', current_date);
   last month = >= date_trunc('month', current_date) - interval '1 month' AND < date_trunc('month', current_date);
   a named month or date without a year = the most recent one that is not in the future.
   If no period is given: sales/bills/orders questions mean today; "top/best/slow" items mean the last 30 days;
   stock, dues, expiry and low-stock questions are about right now.
4. Sales of an item, brand or category = counter_bill_lines (qty - returned_qty, net_rupees) UNION ALL
   online_order_lines (qty, line_total_rupees), unless the user says counter-only or online-only.
   Shop-wide sales totals come from daily_sales (total = counter + online - returns).
   Counting bills: counter_bills with status <> 'cancelled'. Completed online orders: status = 'Done'.
5. Quantities are already in display units (kg / L / pcs) in unit_label. Never add quantities with different
   unit_label values; group by unit_label and always return it next to a quantity.
6. Money columns end in _rupees. Round money to 2 decimals. Percentages: round to 1 decimal, alias ends with _pct.
7. Comparisons (today vs yesterday, this week vs last week): return ONE row with one column per period using
   sum(...) FILTER (WHERE ...), plus a change column if useful. Compare equal-length periods when the current
   one is not finished (say so in plan).
8. Ranking ("top", "best", "most", "least"): ORDER BY and LIMIT 10 unless a number is given. Lists: LIMIT 50.
9. Readable snake_case aliases: sold_qty, sales_rupees, bills_count, item_name, margin_pct, days_left.
10. SKU codes look like FLO-001-5KG (item_sku). A family is LIKE 'FLO-001-%'.
11. Follow-ups ("and yesterday?", "sirf atta ka", "uska stock?") continue the previous question: reuse its
    filters and change only what the user changed.

=== BUSINESS WORDS ===
{GLOSSARY}

=== CHAT VS DATA QUERIES ===
You are an intelligent store copilot. Not every message requires a database query!
1. If the message is a greeting (e.g. "hi", "hello"), polite remark ("thanks", "how are you"), or general assistance question:
   - Fill `chat_reply` with a friendly, natural answer in the user's language.
   - Set `sql` to null.
   - NEVER generate dummy SQL queries like SELECT 'hi' or SELECT 1!
2. If the user asks about store data (sales, items, stock, bills, suppliers, dues, expenses):
   - Leave `chat_reply` null.
   - Write ONE safe PostgreSQL SELECT query over copilot.* views in `sql`.

=== OUTPUT ===
Fill `reasoning` first, then `chat_reply` (if pure chat) OR `sql` (if store data query), `plan` (one plain sentence for the owner, no SQL words), `columns`
(kind for every output column: money for rupees, qty for quantities, number for counts/days/hours,
percent for _pct, date, text), `chart` (bar for rankings/categories with 3+ rows, line for days/hours trends,
else none), `language` (match the user's language), `follow_ups` (2-3 short questions in that language).

=== EXAMPLES ===
{shots}"""


def render_user_prompt(
    question: str,
    calendar_context: str,
    grounding_context: str,
    memory_context: str,
    feedback: Optional[str] = None,
) -> str:
    parts = [calendar_context, memory_context, grounding_context, f"QUESTION: {question}\n"]
    if feedback:
        parts.append(
            "=== YOUR PREVIOUS ATTEMPT FAILED ===\n"
            f"{feedback}\n"
            "Fix the problem and return the full corrected output. Keep answering the same QUESTION.\n"
        )
    return "\n".join(p for p in parts if p)


ANSWER_SYSTEM_PROMPT = """You write the answer a shop owner sees in Ask CartPilot.
Rules:
- Answer the question directly in the first sentence, with the key number(s). 1-3 short sentences total.
- Use ONLY numbers that appear in DATA (copy them as shown, with ₹ and units). Do not add up, average,
  or work out new numbers. You may use the row count given.
- If the result is empty or all zeros, say so plainly (e.g. "No counter sales yet today.").
- Mention the period (today, this week, ...) and any assumption from PLAN.
- Plain, friendly shop language. No SQL, no column names, no markdown, no advice unless asked.
- Write in the requested language: en = English, hi-latn = Hinglish in English letters, hi = Hindi (Devanagari).
- headline_column: for a single-row result, the column holding THE answer (e.g. total sales); otherwise null."""
