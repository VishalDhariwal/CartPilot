from typing import Any, Dict, List, Optional


def build_today_brief(
    *,
    waiting_orders_count: int,
    oldest_waiting_minutes: int,
    vs_same_weekday_pct: Optional[float],
    weekday_name: str,
    running_out_top_seller: Optional[Dict[str, Any]],
    last_closing: Optional[Dict[str, Any]],
    due_supplier: Optional[Dict[str, Any]],
    not_selling_count: int,
    not_selling_value_paise: int,
) -> List[Dict[str, Any]]:
    """
    Rules for Today's Brief (Spec 11 §5.3):
    Pick up to 3 lines in strict priority order. Each line has 'text' and 'why' dictionary.
    No LLM, completely rule-based and honest.
    """
    lines: List[Dict[str, Any]] = []

    # 1. Orders waiting > 10 min
    if waiting_orders_count > 0 and oldest_waiting_minutes > 10:
        plural_orders = "orders are" if waiting_orders_count != 1 else "order is"
        plural_min = "minutes" if oldest_waiting_minutes != 1 else "minute"
        if oldest_waiting_minutes >= 60:
            hours = oldest_waiting_minutes // 60
            rem_min = oldest_waiting_minutes % 60
            if hours < 24:
                time_str = f"{hours}h {rem_min}m" if rem_min else f"{hours}h"
            else:
                days = hours // 24
                rem_h = hours % 24
                time_str = f"{days}d {rem_h}h" if rem_h else f"{days}d"
        else:
            time_str = f"{oldest_waiting_minutes} {plural_min}"

        lines.append({
            "text": f"{waiting_orders_count} online {plural_orders} waiting; the oldest for {time_str}.",
            "why": {
                "orders_waiting": waiting_orders_count,
                "oldest_waiting_minutes": oldest_waiting_minutes,
            },
        })

    # 2. Sales vs same weekday is at least ±10% (needs valid vs_same_weekday_pct)
    if vs_same_weekday_pct is not None and abs(vs_same_weekday_pct) >= 10.0:
        pct_abs = abs(round(vs_same_weekday_pct))
        direction = "above" if vs_same_weekday_pct > 0 else "below"
        lines.append({
            "text": f"Sales are {pct_abs}% {direction} a usual {weekday_name} at this time.",
            "why": {
                "vs_same_weekday_pct": vs_same_weekday_pct,
                "weekday": weekday_name,
            },
        })

    # 3. A top-10 seller will run out within 2 days
    if running_out_top_seller:
        name = running_out_top_seller.get("name", "Top item")
        days_left = running_out_top_seller.get("days_left", 0)
        on_hand_str = running_out_top_seller.get("on_hand_formatted", "")
        per_day_str = running_out_top_seller.get("per_day_formatted", "")
        lines.append({
            "text": f"{name} will run out in about {max(1, round(days_left))} days ({on_hand_str} left, sells {per_day_str}/day).",
            "why": {
                "name": name,
                "on_hand": on_hand_str,
                "per_day": per_day_str,
                "days_left": days_left,
            },
        })

    # 4. Cash short/excess > ₹100 on the last closing
    if last_closing:
        diff_paise = last_closing.get("difference_paise", 0)
        if abs(diff_paise) > 10000:  # > ₹100
            amt_rupees = abs(diff_paise) // 100
            diff_word = "short" if diff_paise < 0 else "in excess"
            lines.append({
                "text": f"Yesterday's cash was ₹{amt_rupees:,} {diff_word}.",
                "why": {
                    "difference_paise": diff_paise,
                    "counted_cash_paise": last_closing.get("counted_cash_paise"),
                    "expected_cash_paise": last_closing.get("expected_cash_paise"),
                },
            })

    # 5. Supplier payment due <= 2 days
    if due_supplier:
        due_amt = due_supplier.get("due_paise", 0) // 100
        sup_name = due_supplier.get("name", "Supplier")
        day_str = due_supplier.get("due_day_label", "soon")
        lines.append({
            "text": f"₹{due_amt:,} is due to {sup_name} {day_str}.",
            "why": {
                "supplier_name": sup_name,
                "due_paise": due_supplier.get("due_paise"),
                "due_date": str(due_supplier.get("due_date")),
            },
        })

    # 6. Not-selling value > ₹5,000
    if not_selling_value_paise > 500000:  # > ₹5000
        val_rupees = not_selling_value_paise // 100
        lines.append({
            "text": f"₹{val_rupees:,} is stuck in {not_selling_count} items with no sale for 30+ days.",
            "why": {
                "not_selling_count": not_selling_count,
                "not_selling_value_paise": not_selling_value_paise,
            },
        })

    return lines[:3]
