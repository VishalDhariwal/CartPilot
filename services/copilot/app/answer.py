"""
Answer builder for Ask CartPilot.

- Formats every cell by what it is (₹ with Indian grouping, kg / L / pcs, %, dates), using the column
  kinds the SQL model declared, then the view metadata, then the alias name.
- Asks the model for a short answer in the user's language from the formatted rows.
- Guards against made-up numbers: every number in the answer must be in the data (or the question / plan).
  One retry with feedback, then a plain deterministic answer.
- Picks the headline value, validates the chart and passes the model's follow-up questions through.
"""

import re
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from cartpilot_common.engine.llm import generate_structured

from .metadata import get_column_kind
from .prompt import ANSWER_SYSTEM_PROMPT, AnswerOutput, ChartHint, ColumnSpec

VALID_KINDS = {"money", "qty", "number", "percent", "date", "text", "bool"}
MAX_ROWS_FOR_ANSWER = 10


# --------------------------------------------------------------------------- formatting

def _indian_group(int_part: str) -> str:
    neg = int_part.startswith("-")
    s = int_part.lstrip("-")
    if len(s) > 3:
        head, tail = s[:-3], s[-3:]
        groups = []
        while len(head) > 2:
            groups.insert(0, head[-2:])
            head = head[:-2]
        if head:
            groups.insert(0, head)
        s = ",".join(groups + [tail])
    return ("-" if neg else "") + s


def _num(value: Any) -> Optional[float]:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float, Decimal)):
        return float(value)
    try:
        return float(str(value))
    except ValueError:
        return None


def format_money(value: Any) -> str:
    f = _num(value)
    if f is None:
        return "—"
    whole = abs(f - round(f)) < 0.005
    s = f"{round(f):.0f}" if whole else f"{f:.2f}"
    int_part, _, dec = s.partition(".")
    return f"₹{_indian_group(int_part)}" + (f".{dec}" if dec else "")


def _trim(f: float, places: int = 3) -> str:
    s = f"{f:.{places}f}".rstrip("0").rstrip(".")
    return s if s not in ("-0", "") else "0"


def format_cell(value: Any, kind: str, unit: Optional[str] = None) -> str:
    if value is None:
        return "—"
    if kind == "money":
        return format_money(value)
    if kind == "qty":
        f = _num(value)
        if f is None:
            return str(value)
        txt = _indian_group(str(int(f))) if f == int(f) else _trim(f)
        return f"{txt} {unit}".strip() if unit else txt
    if kind == "percent":
        f = _num(value)
        return f"{_trim(f, 1)}%" if f is not None else str(value)
    if kind == "number":
        f = _num(value)
        if f is None:
            return str(value)
        return _indian_group(str(int(f))) if f == int(f) else _trim(f, 2)
    if kind == "bool":
        return "Yes" if value else "No"
    if kind == "date":
        try:
            if isinstance(value, (date, datetime)):
                d = value
            else:
                d = datetime.fromisoformat(str(value))
            if isinstance(d, datetime) and (d.hour or d.minute):
                return d.strftime("%d %b %Y, %I:%M %p").lstrip("0")
            return d.strftime("%d %b %Y").lstrip("0")
        except ValueError:
            return str(value)
    if isinstance(value, list):
        return ", ".join(map(str, value))
    return str(value)


def _pretty(name: str) -> str:
    label = name.replace("_rupees", "").replace("_pct", " %").replace("_qty", "").replace("_", " ").strip()
    label = label[:1].upper() + label[1:]
    if name.endswith("_rupees"):
        label += " (₹)"
    return label


def resolve_columns(columns: Sequence[str], specs: Sequence[ColumnSpec], can_see_money: bool) -> List[Dict[str, Any]]:
    by_name = {s.name: s for s in specs or []}
    out = []
    for c in columns:
        spec = by_name.get(c)
        kind = (spec.kind or "").lower() if spec else ""
        if kind not in VALID_KINDS:
            kind = get_column_kind(c)
        if c.endswith("_rupees"):
            kind = "money"
        elif c.endswith("_pct"):
            kind = "percent"
        if kind == "money" and not can_see_money:
            continue
        label = (spec.label.strip() if spec and spec.label else "") or _pretty(c)
        out.append({"name": c, "label": label, "kind": kind})
    return out


def _row_unit(row: Dict[str, Any]) -> Optional[str]:
    u = row.get("unit_label") or row.get("unit")
    return str(u) if u else None


# --------------------------------------------------------------------------- number guard

_NUM_RE = re.compile(r"(?<![A-Za-z])-?\d[\d,]*(?:\.\d+)?")


def _numbers_in(text: str) -> List[float]:
    out = []
    for tok in _NUM_RE.findall(text or ""):
        try:
            out.append(float(tok.replace(",", "")))
        except ValueError:
            pass
    return out


def _allowed_numbers(rows: List[Dict[str, Any]], formatted: List[Dict[str, str]], extra_texts: Sequence[str]) -> Set[float]:
    nums: Set[float] = {float(len(rows))}
    for r in rows:
        for v in r.values():
            f = _num(v) if not isinstance(v, str) else None
            if f is not None:
                nums.update({f, round(f, 2), round(f, 1), float(round(f)), abs(f)})
            elif isinstance(v, str):
                nums.update(_numbers_in(v))
    for fr in formatted:
        for v in fr.values():
            nums.update(_numbers_in(v))
    for t in extra_texts:
        nums.update(_numbers_in(t))
    return nums


def unsupported_numbers(text: str, allowed: Set[float]) -> List[str]:
    bad = []
    for n in _numbers_in(text):
        if any(abs(n - a) <= max(0.011, abs(a) * 0.0005) for a in allowed):
            continue
        bad.append(_trim(n, 2))
    return bad


# --------------------------------------------------------------------------- answer

def _fallback_text(
    rows: List[Dict[str, str]],
    cols: List[Dict[str, Any]],
    question: str,
    plan: str,
    language: str,
    total: int,
) -> str:
    hi = language in ("hi-latn", "hi")
    if not rows:
        q_lower = (question or "").lower()
        if any(w in q_lower for w in ("unsold", "haven't sold", "haven't been sold", "not sold", "bika nahi", "nahi bika")):
            return (
                "Aapke sabhi active items pichle samay mein bike hain — koi unsold item nahi mila."
                if hi
                else "All active items have recorded sales in this period — no unsold items were found."
            )
        if any(w in q_lower for w in ("low stock", "running low", "kam stock", "khatam", "reorder")):
            return (
                "Filhal koi bhi item low stock ya khatam nahi hai."
                if hi
                else "No items are currently running low or out of stock."
            )
        if any(w in q_lower for w in ("expir", "purana")):
            return (
                "Is samay mein koi bhi item expire nahi ho raha hai."
                if hi
                else "No items are expiring within this period."
            )
        if any(w in q_lower for w in ("due", "baki", "udhaar", "owe")):
            return "Koi pending dues nahi hain." if hi else "No pending supplier dues found."
        return (
            "Is sawaal ke liye aapki shop ke data mein koi record nahi mila."
            if hi
            else "No matching records found in your shop data for this request."
        )
    if total == 1:
        parts = [f"{c['label']}: {rows[0][c['name']]}" for c in cols if rows[0].get(c["name"]) not in (None, "—")][:5]
        return "; ".join(parts) + "."
    first = rows[0]
    lead = ", ".join(first[c["name"]] for c in cols[:3] if first.get(c["name"]) not in (None, "—"))
    return (f"{total} results mile. Sabse upar: {lead}." if hi else f"Found {total} results. First: {lead}.")


def build_follow_up_suggestions(views_used: List[str]) -> List[str]:
    v = " ".join(views_used).lower()
    if "suppliers" in v and "items" in v:
        return [
            "Order 25 packets of Amul Taaza 1L and 20 of Mother Dairy Cow Milk",
            "Order 30 packets of Amul Taaza 1L",
            "Check supplier dues",
        ]
    if "daily_sales" in v or "counter_bills" in v:
        return ["Sales by hour today", "Top 10 items this week", "Compare with last week"]
    if "items" in v or "bill_lines" in v or "order_lines" in v:
        return ["Items running low on stock", "Which items haven't sold in 30 days?", "Profit by category this month"]
    if "suppliers" in v or "goods_received" in v:
        return ["How much do I owe suppliers?", "Goods received this week", "Expenses this month"]
    if "expenses" in v or "cash_closings" in v:
        return ["Expenses this month by category", "Cash differences this month"]
    return ["Sales today", "Top selling items this week", "Items running low on stock"]


def build_answer(
    question: str,
    plan: str,
    rows: List[Dict[str, Any]],
    columns: List[str],
    views_used: List[str],
    chart_hint: Optional[ChartHint] = None,
    language: str = "en",
    can_see_money: bool = True,
    column_specs: Optional[Sequence[ColumnSpec]] = None,
    follow_ups: Optional[Sequence[str]] = None,
    truncated: bool = False,
) -> Dict[str, Any]:
    cols = resolve_columns(columns, column_specs or [], can_see_money)
    # the unit is shown inside each quantity ("12.5 kg"), so it doesn't need its own column
    if any(c["kind"] == "qty" for c in cols):
        cols = [c for c in cols if c["name"] not in ("unit_label", "unit")] or cols
    keep = {c["name"] for c in cols} | {"unit_label", "unit"}
    rows = [{k: v for k, v in r.items() if k in keep} for r in rows]

    formatted = [
        {c["name"]: format_cell(r.get(c["name"]), c["kind"], _row_unit(r) if c["kind"] == "qty" else None) for c in cols}
        for r in rows
    ]

    # ---- answer text from the model, checked against the data
    sample = formatted[:MAX_ROWS_FOR_ANSWER]
    data_lines = (
        "\n".join("- " + " | ".join(f"{c['label']}: {fr[c['name']]}" for c in cols) for fr in sample)
        if sample else "(no rows matching query)"
    )
    prompt = (
        f"QUESTION: {question}\nPLAN: {plan}\nLANGUAGE: {language}\n"
        f"ROW COUNT: {len(rows)}{' (more rows exist, list was cut at 200)' if truncated else ''}\n"
        f"DATA{' (first ' + str(len(sample)) + ' rows)' if len(rows) > len(sample) else ''}:\n{data_lines}\n"
        f"COLUMNS: {', '.join(c['name'] for c in cols)}"
    )
    allowed = _allowed_numbers(rows, formatted, [question, plan])
    summary_rejected = False
    text: Optional[str] = None
    headline_col: Optional[str] = None

    for attempt in range(2):
        try:
            out: AnswerOutput = generate_structured(prompt=prompt, schema=AnswerOutput, system_prompt=ANSWER_SYSTEM_PROMPT)
        except Exception:
            break
        bad = unsupported_numbers(out.text or "", allowed)
        if out.text and not bad:
            text, headline_col = out.text.strip(), out.headline_column
            break
        summary_rejected = True
        prompt += (
            f"\n\nYour last answer used numbers that are not in DATA: {', '.join(bad)}. "
            "Rewrite it using only numbers exactly as they appear in DATA."
        )
    if not text:
        text = _fallback_text(formatted, cols, question, plan, language, len(rows))

    # ---- headline value for single-row answers
    big_value = None
    if len(rows) == 1 and cols:
        names = [c["name"] for c in cols]
        col_by_name = {c["name"]: c for c in cols}
        # Headline KPI should prioritize money, qty, number, percent over arbitrary date or text
        if not headline_col or headline_col not in names or col_by_name.get(headline_col, {}).get("kind") in ("date", "text"):
            headline_col = next((c["name"] for c in cols if c["kind"] == "money"), None) or next(
                (c["name"] for c in cols if c["kind"] in ("qty", "number", "percent")), None
            ) or headline_col
        if headline_col and formatted[0].get(headline_col) not in (None, "—"):
            big_value = formatted[0][headline_col]

    # ---- chart
    chart = None
    if chart_hint and chart_hint.type in ("bar", "line") and chart_hint.x and chart_hint.y and 2 <= len(rows) <= 60:
        kinds = {c["name"]: c["kind"] for c in cols}
        if chart_hint.x in kinds and kinds.get(chart_hint.y) in ("money", "qty", "number", "percent"):
            chart = {"type": chart_hint.type, "x": chart_hint.x, "y": chart_hint.y}

    suggestions = [s.strip() for s in (follow_ups or []) if isinstance(s, str) and 0 < len(s.strip()) <= 80][:3]
    if not suggestions:
        suggestions = build_follow_up_suggestions(views_used)

    table = None
    if rows:
        table = {
            "columns": [
                {**c, "unit": "INR" if c["kind"] == "money" else (_row_unit(rows[0]) if c["kind"] == "qty" else None)}
                for c in cols
            ],
            "rows": rows,
        }

    return {
        "answer": {"text": text, "big_value": big_value, "language": language},
        "table": table,
        "chart": chart,
        "suggestions": suggestions,
        "summary_rejected": summary_rejected,
    }
