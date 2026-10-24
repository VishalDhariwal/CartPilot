"""
Answer Builder for Ask CartPilot Copilot.
Spec 14 §7.3–7.4:
- Deterministic single-value / table / chart formatting
- Multi-row LLM summary generation over <= 30 returned rows
- Strict anti-hallucination number checking (drops prose if ungrounded numbers detected)
- Column kind derivation for proper frontend formatting (₹, kg, dates)
"""

import re
from typing import Any, Dict, List, Optional, Set, Tuple
from backend.copilot.metadata import get_column_kind, COPILOT_SCHEMA
from backend.copilot.prompt import ChartHint
from backend.engine.llm import generate_text


def _extract_all_numbers(text: str) -> List[float]:
    """Extracts all numeric tokens from text, removing commas and currency symbols."""
    clean = text.replace(",", "").replace("₹", "").replace("%", "")
    tokens = re.findall(r"[-+]?\d*\.?\d+", clean)
    numbers = []
    for t in tokens:
        if t and t != "." and t != "-" and t != "+":
            try:
                numbers.append(float(t))
            except ValueError:
                pass
    return numbers


def _extract_allowed_numbers_from_rows(rows: List[Dict[str, Any]]) -> Set[float]:
    """Collects all numbers appearing in result rows, including row count and date parts."""
    nums = {float(len(rows))}
    for r in rows:
        for val in r.values():
            if isinstance(val, (int, float)):
                nums.add(round(float(val), 2))
                nums.add(round(float(val), 1))
                nums.add(round(float(val), 0))
            elif isinstance(val, str):
                # Check for ISO dates YYYY-MM-DD
                parts = re.findall(r"\d+", val)
                for p in parts:
                    try:
                        nums.add(float(p))
                    except ValueError:
                        pass
    return nums


def verify_summary_numbers(summary_text: str, rows: List[Dict[str, Any]]) -> bool:
    """
    Spec 14 §7.4 Anti-hallucination check:
    Every number in the summary must match a value in the rows or row count within rounding.
    Returns True if valid, False if hallucinated numbers are found.
    """
    summary_nums = _extract_all_numbers(summary_text)
    if not summary_nums:
        return True

    allowed_nums = _extract_allowed_numbers_from_rows(rows)

    for s_num in summary_nums:
        # Check if s_num matches any allowed number within a small delta
        matched = False
        for a_num in allowed_nums:
            if abs(s_num - a_num) < 0.05 or abs(s_num - round(a_num)) < 0.05:
                matched = True
                break
        if not matched:
            return False

    return True


def format_single_value(
    row: Dict[str, Any],
    column_name: str,
    language: str = "en",
) -> Tuple[str, str]:
    """
    Produces deterministic (text, big_value) for 1-row × 1-column or 1-row × 2-column results.
    """
    val = row[column_name]
    kind = get_column_kind(column_name)

    if kind == "money":
        big = f"₹{val:,.2f}" if isinstance(val, (int, float)) else f"₹{val}"
        col_clean = column_name.replace("_rupees", "").replace("_paise", "").replace("_", " ").title()
        if language == "hi-latn":
            text = f"Total {col_clean}: {big}"
        else:
            text = f"{col_clean}: {big}"
        return text, big

    elif kind == "qty":
        unit = row.get("unit_label") or "pcs"
        big = f"{val:,.2f} {unit}" if isinstance(val, float) else f"{val} {unit}"
        text = f"Quantity: {big}" if language == "en" else f"Kul quantity: {big}"
        return text, big

    elif kind == "number":
        big = f"{val:,}" if isinstance(val, int) else f"{val}"
        col_clean = column_name.replace("_count", "s").replace("_", " ").title()
        text = f"Total {col_clean}: {big}"
        return text, big

    else:
        big = str(val)
        col_clean = column_name.replace("_", " ").title()
        text = f"{col_clean}: {big}"
        return text, big


def generate_multiline_summary(
    question: str,
    columns: List[str],
    rows: List[Dict[str, Any]],
    language: str = "en",
) -> Tuple[str, bool]:
    """
    Generates a 1-2 sentence summary over at most 30 rows.
    Validates numbers against rows. Returns (summary_text, summary_rejected).
    """
    sample_rows = rows[:30]
    prompt = (
        f"User question: {question}\n"
        f"Query columns: {', '.join(columns)}\n"
        f"Returned data (first {len(sample_rows)} rows):\n{sample_rows}\n\n"
        "Instructions: Write 1-2 short factual sentences summarizing these results. "
        "Use ONLY numbers that appear directly in the returned rows. Do not calculate unlisted sums or give advice. "
        f"Respond in {'Hinglish (Hindi written in Latin script)' if language == 'hi-latn' else 'plain English'}."
    )

    try:
        summary = generate_text(prompt, system_prompt="You are a precise data assistant.")
        summary = summary.strip().replace("\n", " ")

        if verify_summary_numbers(summary, rows):
            return summary, False
        else:
            fallback = f"Found {len(rows)} matching records." if language == "en" else f"{len(rows)} records mile."
            return fallback, True

    except Exception:
        fallback = f"Found {len(rows)} matching records." if language == "en" else f"{len(rows)} records mile."
        return fallback, False


def build_follow_up_suggestions(views_used: List[str]) -> List[str]:
    """Generates 2-3 contextual follow-up suggestions based on queried views."""
    suggestions = []
    views_lower = [v.lower() for v in views_used]

    if any("daily_sales" in v for v in views_lower):
        suggestions.extend(["Sales by payment mode today", "Sales by hour today", "Top 10 items this week"])
    elif any("counter_bills" in v for v in views_lower):
        suggestions.extend(["Cashier comparison today", "Bills cancelled today", "Average bill value this week"])
    elif any("items" in v or "counter_bill_lines" in v for v in views_lower):
        suggestions.extend(["Which items haven't sold in 30 days?", "Items running low on stock", "Sales by category this month"])
    elif any("suppliers" in v or "goods_received" in v for v in views_lower):
        suggestions.extend(["How much do I owe suppliers?", "Recent goods received this week", "Expenses this month"])
    elif any("expenses" in v for v in views_lower):
        suggestions.extend(["Expenses this month by category", "Day cash closings this week"])
    else:
        suggestions.extend(["Sales today", "Top selling items this week", "Items running low on stock"])

    return suggestions[:3]


def build_answer(
    question: str,
    plan: str,
    rows: List[Dict[str, Any]],
    columns: List[str],
    views_used: List[str],
    chart_hint: Optional[ChartHint] = None,
    language: str = "en",
    can_see_money: bool = True,
) -> Dict[str, Any]:
    """
    Constructs the complete structured answer response.
    """
    row_count = len(rows)

    # 1. Zero rows
    if row_count == 0:
        ans_text = "Nothing found for that query." if language == "en" else "Is query ke liye koi data nahi mila."
        return {
            "answer": {
                "text": f"{ans_text} ({plan})",
                "big_value": None,
                "language": language,
            },
            "table": None,
            "chart": None,
            "suggestions": build_follow_up_suggestions(views_used),
            "summary_rejected": False,
        }

    # 2. Single value (1 row, 1-2 columns)
    if row_count == 1 and len(columns) in (1, 2):
        # Pick the non-unit column
        target_col = columns[0]
        if len(columns) == 2 and columns[0] in ("unit_label", "unit"):
            target_col = columns[1]
        elif len(columns) == 2 and columns[1] not in ("unit_label", "unit"):
            target_col = columns[1]

        ans_text, big_val = format_single_value(rows[0], target_col, language)
        return {
            "answer": {
                "text": ans_text,
                "big_value": big_val,
                "language": language,
            },
            "table": None,
            "chart": None,
            "suggestions": build_follow_up_suggestions(views_used),
            "summary_rejected": False,
        }

    # 3. Multi-row or multi-column result
    table_columns = []
    for col in columns:
        kind = get_column_kind(col)
        unit = "INR" if kind == "money" else (rows[0].get("unit_label") if kind == "qty" else None)
        pretty_label = col.replace("_rupees", " (₹)").replace("_", " ").title()
        table_columns.append({
            "name": col,
            "label": pretty_label,
            "kind": kind,
            "unit": unit,
        })

    # Summary sentence
    summary_text, summary_rejected = generate_multiline_summary(question, columns, rows, language)

    # Chart hint validation
    chart_data = None
    if chart_hint and chart_hint.type in ("bar", "line") and chart_hint.x and chart_hint.y:
        if chart_hint.x in columns and chart_hint.y in columns and row_count <= 60:
            chart_data = {
                "type": chart_hint.type,
                "x": chart_hint.x,
                "y": chart_hint.y,
            }

    return {
        "answer": {
            "text": summary_text,
            "big_value": None,
            "language": language,
        },
        "table": {
            "columns": table_columns,
            "rows": rows,
        },
        "chart": chart_data,
        "suggestions": build_follow_up_suggestions(views_used),
        "summary_rejected": summary_rejected,
    }
