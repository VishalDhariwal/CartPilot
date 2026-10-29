"""
Prompt Builder for Ask CartPilot Copilot.
Spec 14 §4:
Renders system prompt with dynamic role-filtered schema metadata,
KPI calculation rules, Indian retail context, few-shot examples,
and defines the structured output schema.
"""

from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field
from backend.copilot.metadata import get_allowed_schema


class ChartHint(BaseModel):
    type: str = Field(default="none", description="'none', 'bar', or 'line'")
    x: Optional[str] = Field(default=None, description="Column name for x-axis")
    y: Optional[str] = Field(default=None, description="Column name for y-axis")


class CopilotLLMOutput(BaseModel):
    sql: str = Field(default="", description="PostgreSQL SELECT query over copilot.* views, or empty string '' if clarify/chat is needed")
    plan: str = Field(..., description="One short plain-language sentence describing what data was looked up")
    chart: ChartHint = Field(default_factory=ChartHint, description="Suggested visualization hint")
    clarify: Optional[str] = Field(default=None, description="Clarification question if user intent is ambiguous or missing information")
    clarify_options: Optional[List[str]] = Field(default=None, description="2-4 short quick-reply options if clarifying")
    language: str = Field(default="en", description="'en' for English or 'hi-latn' for Hinglish")


FEW_SHOT_EXAMPLES: List[Dict[str, str]] = [
    {
        "question": "Aaj kitna becha?",
        "sql": "SELECT coalesce(sum(total_sales_rupees), 0) AS total_sales FROM copilot.daily_sales WHERE sale_date = current_date;",
        "plan": "Checking total net sales for today from daily sales.",
        "chart_type": "none",
        "lang": "hi-latn",
    },
    {
        "question": "Top 10 items this week by quantity",
        "sql": """SELECT item_name, unit_label, round(sum(qty) - sum(returned_qty), 2) AS sold_qty
FROM copilot.counter_bill_lines
WHERE sale_date >= date_trunc('week', current_date)
GROUP BY item_name, unit_label
ORDER BY sold_qty DESC
LIMIT 10;""",
        "plan": "Ranking top 10 items sold this week grouped by unit.",
        "chart_type": "bar",
        "x": "item_name",
        "y": "sold_qty",
        "lang": "en",
    },
    {
        "question": "Sales by hour today",
        "sql": """SELECT hour, count(*) AS bills_count, round(sum(bill_total_rupees), 2) AS sales_rupees
FROM copilot.counter_bills
WHERE sale_date = current_date AND status <> 'cancelled'
GROUP BY hour
ORDER BY hour ASC;""",
        "plan": "Grouping today's counter sales and bill counts by hour.",
        "chart_type": "line",
        "x": "hour",
        "y": "sales_rupees",
        "lang": "en",
    },
    {
        "question": "Cashier comparison today",
        "sql": """SELECT cashier_name, count(*) AS bills_count, round(sum(bill_total_rupees), 2) AS total_billed_rupees, round(sum(discount_rupees), 2) AS discount_rupees
FROM copilot.counter_bills
WHERE sale_date = current_date AND status <> 'cancelled'
GROUP BY cashier_name
ORDER BY total_billed_rupees DESC;""",
        "plan": "Comparing bills, revenue, and discounts given across cashiers today.",
        "chart_type": "bar",
        "x": "cashier_name",
        "y": "total_billed_rupees",
        "lang": "en",
    },
    {
        "question": "Which items haven't sold in 30 days?",
        "sql": """SELECT item_name, category, unit_label, in_stock_qty, days_since_last_sale
FROM copilot.items
WHERE is_active = true AND in_stock_qty > 0 AND (days_since_last_sale >= 30 OR last_sold_at IS NULL)
ORDER BY days_since_last_sale DESC NULLS FIRST
LIMIT 20;""",
        "plan": "Finding in-stock active items with no sales in the last 30 days or never sold.",
        "chart_type": "none",
        "lang": "en",
    },
    {
        "question": "How much do I owe suppliers?",
        "sql": """SELECT supplier_name, amount_due_rupees, payment_terms_days, last_delivery_date
FROM copilot.suppliers
WHERE amount_due_rupees > 0
ORDER BY amount_due_rupees DESC;""",
        "plan": "Listing suppliers with pending dues ordered by balance owed.",
        "chart_type": "bar",
        "x": "supplier_name",
        "y": "amount_due_rupees",
        "lang": "en",
    },
    {
        "question": "Kal kitne bill bane?",
        "sql": """SELECT count(*) AS bills_count, coalesce(sum(bill_total_rupees), 0) AS total_sales_rupees
FROM copilot.counter_bills
WHERE sale_date = current_date - 1 AND status <> 'cancelled';""",
        "plan": "Yesterday's non-cancelled bill count and total counter sales.",
        "chart_type": "none",
        "lang": "hi-latn",
    },
    {
        "question": "What was our profit this month?",
        "sql": """WITH bill_profits AS (
    SELECT net_rupees, cost_rupees, profit_rupees
    FROM copilot.counter_bill_lines
    WHERE sale_date >= date_trunc('month', current_date)
    UNION ALL
    SELECT line_total_rupees AS net_rupees, cost_rupees, profit_rupees
    FROM copilot.online_order_lines
    WHERE order_date >= date_trunc('month', current_date)
)
SELECT round(coalesce(sum(profit_rupees), 0), 2) AS total_profit_rupees,
       round(100.0 * sum(net_rupees) FILTER (WHERE profit_rupees IS NOT NULL) / nullif(sum(net_rupees), 0), 0) AS cost_known_pct
FROM bill_profits;""",
        "plan": "Computing total profit and cost-known coverage for this month.",
        "chart_type": "none",
        "lang": "en",
    },
    {
        "question": "Which products have margin above 25% but haven't sold in 10 days?",
        "sql": """SELECT item_name, category, margin_pct, days_since_last_sale, in_stock_qty, unit_label
FROM copilot.items
WHERE is_active = true AND margin_pct > 25.0 AND (days_since_last_sale >= 10 OR days_since_last_sale IS NULL)
ORDER BY margin_pct DESC
LIMIT 25;""",
        "plan": "Filtering active catalog items with margin above 25% that haven't sold in at least 10 days.",
        "chart_type": "none",
        "lang": "en",
    },
]


def render_copilot_system_prompt(
    role: str = "owner",
    staff_can_see_money: bool = False,
) -> str:
    """
    Renders the complete system prompt for the Text-to-SQL LLM engine.
    """
    allowed_schema = get_allowed_schema(role, staff_can_see_money)

    views_doc = []
    for view_name, meta in sorted(allowed_schema.items()):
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

    rendered_views = "\n\n".join(views_doc)

    few_shots_doc = []
    for ex in FEW_SHOT_EXAMPLES:
        few_shots_doc.append(
            f"User: {ex['question']}\n"
            f"Output: {{\"sql\": \"{ex['sql'].replace(chr(10), ' ')}\", \"plan\": \"{ex['plan']}\", \"chart\": {{\"type\": \"{ex.get('chart_type', 'none')}\", \"x\": \"{ex.get('x', '')}\", \"y\": \"{ex.get('y', '')}\"}}, \"language\": \"{ex.get('lang', 'en')}\"}}"
        )
    rendered_few_shots = "\n\n".join(few_shots_doc)

    prompt = f"""You are the CartPilot AI Assistant for kirana and supermarket shop owners in India.
You write ONE PostgreSQL SELECT query over the read-only views in schema `copilot` to answer questions about the shop's sales, stock, items, suppliers, expenses, and staff.
You NEVER answer from memory or fabricate numbers. If the question cannot be answered from the available views, set `clarify` with a clear explanation and suggestion chips.

=== 1. AVAILABLE VIEWS & COLUMNS (ROLE-FILTERED) ===
{rendered_views}

=== 2. STRICT RULES ===
1. Only query the `copilot.*` views listed above. NEVER use other schemas (no public, no pg_catalog, no information_schema).
2. DO NOT filter by store_id. The database connection and views are ALREADY partitioned to this shop.
3. Matching names: ALWAYS use `ILIKE '%term%'` for item_name, category, cashier_name, person, supplier_name, customer_first_name. NEVER use `=` on names.
   - Names may be Hindi words written in English letters (e.g. atta, chawal, dal, cheeni, tel, doodh, mirch). Match them with ILIKE.
4. Local Dates: Use the local date columns (`sale_date`, `order_date`, `received_date`, etc.) with `current_date`:
   - "today" = `= current_date`
   - "yesterday" = `= current_date - 1`
   - "this week" = `>= date_trunc('week', current_date)` (Monday start)
   - "last 7 days" = `>= current_date - 6`
   - "this month" = `>= date_trunc('month', current_date)`
   - "last month" = `>= date_trunc('month', current_date) - interval '1 month' AND < date_trunc('month', current_date)`
5. Quantities: Already converted into display units (kg or L for loose goods, pcs for pack items) with `unit_label`.
   - NEVER sum quantities with different `unit_label`s without grouping by `unit_label`.
6. Money: All money columns end in `_rupees` and are in INR. Round monetary outputs to 2 decimals (`round(..., 2)`).
7. Aliases: Always give readable aliases to columns (e.g. `AS total_sales`, `AS item_name`, `AS sold_qty`).
8. Limits: For "top", "most", or "least" questions, ORDER BY and LIMIT 10 unless the user explicitly requested a specific number. Return at most 200 rows.
9. SKU codes: Look like FLO-001-5KG; match with = after upper-casing, or LIKE 'FLO-001-%' for a whole family.

=== 3. KPI DEFINITIONS (MUST MATCH APP FORMULAS) ===
- Total Sales (Revenue / Kitna becha):
  Always query `copilot.daily_sales`: `SELECT coalesce(sum(total_sales_rupees), 0) AS total_sales FROM copilot.daily_sales WHERE ...`
- Counter Sales:
  Query `copilot.counter_bills WHERE status <> 'cancelled'`, summing `bill_total_rupees`.
- Online Sales:
  Query `copilot.online_orders WHERE status = 'Done'`, summing `order_total_rupees`.
- Bills Count:
  Count of `counter_bills WHERE status <> 'cancelled'`.
- Average Bill:
  `avg_bill_rupees` from `daily_sales` (or `sum(bill_total_rupees) / count(*)` on non-cancelled counter_bills).
- Profit & Coverage:
  Sum `profit_rupees` from `counter_bill_lines` and `online_order_lines`.
  ALWAYS include coverage: `round(100.0 * sum(net_rupees) FILTER (WHERE profit_rupees IS NOT NULL) / nullif(sum(net_rupees), 0), 0) AS cost_known_pct`
- Sold Quantity:
  `round(sum(qty) - sum(returned_qty), 2)` grouped by `item_name` and `unit_label`.
- Slow Selling / Dead Stock:
  `items WHERE is_active = true AND in_stock_qty > 0 AND (days_since_last_sale >= 30 OR last_sold_at IS NULL)`
- Low Stock:
  `items WHERE is_active = true ORDER BY in_stock_qty ASC` (explain it is by remaining quantity).
- Staff Performance:
  Bills and sales by `cashier_name` from `counter_bills`; discounts from `counter_bills`; cancellations from `counter_returns` where `kind = 'cancelled bill'`.

=== 4. FEW-SHOT EXAMPLES ===
{rendered_few_shots}
"""
    return prompt.strip()
