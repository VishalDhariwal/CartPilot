from typing import List, Optional, Tuple


def line_total(qty: int, price_paise: int, price_unit_qty: int = 1) -> int:
    """
    Computes line total in paise using ROUND_HALF_UP integer arithmetic (Spec 08/09).
    For packs: price_unit_qty = 1 (formula simplifies to qty * price_paise).
    For loose goods: price_unit_qty = 1000 (price per kg/litre; qty in grams/ml).
    
    Formula:
        round_half_up(qty * price_paise / price_unit_qty)
        = (qty * price_paise * 2 + price_unit_qty) // (2 * price_unit_qty)
    """
    if price_unit_qty <= 0:
        raise ValueError(f"price_unit_qty must be > 0, got {price_unit_qty}")
    if qty <= 0 or price_paise <= 0:
        return 0
    return (qty * price_paise * 2 + price_unit_qty) // (2 * price_unit_qty)


def qty_from_amount(amount_paise: int, price_paise: int, price_unit_qty: int = 1) -> int:
    """
    Computes quantity in base units (grams / ml) for amount-based counter sales ('₹50 ka atta').
    Uses floor division so the customer is never short-changed or overcharged.
    
    Formula:
        floor(amount_paise * price_unit_qty / price_paise)
    """
    if price_paise <= 0:
        raise ValueError(f"price_paise must be > 0, got {price_paise}")
    if amount_paise <= 0:
        return 0
    return (amount_paise * price_unit_qty) // price_paise


def handling_loss_allowance(throughput_g: int, handling_loss_bps: int) -> int:
    """
    Computes expected natural handling shrinkage (moisture loss, spillage, scale tolerance)
    over a period's throughput in grams.
    handling_loss_bps is in basis points (e.g. 50 = 0.5%, 100 = 1.0%).
    """
    if throughput_g <= 0 or handling_loss_bps <= 0:
        return 0
    # 1 bps = 1 / 10,000
    return (throughput_g * handling_loss_bps * 2 + 10000) // 20000


def calculate_tax_breakdown(line_total_paise: int, tax_rate_bps: int) -> Tuple[int, int, int, int]:
    """
    Computes GST breakdown for GST-inclusive retail pricing:
    Returns (taxable_amount_paise, tax_paise, cgst_paise, sgst_paise).
    """
    if line_total_paise <= 0 or tax_rate_bps <= 0:
        return (max(line_total_paise, 0), 0, 0, 0)
    
    # Base = round(line_total * 10000 / (10000 + tax_rate_bps))
    numerator = line_total_paise * 10000
    denominator = 10000 + tax_rate_bps
    taxable_paise = (numerator * 2 + denominator) // (2 * denominator)
    tax_paise = line_total_paise - taxable_paise
    
    cgst_paise = tax_paise // 2
    sgst_paise = tax_paise - cgst_paise
    return (taxable_paise, tax_paise, cgst_paise, sgst_paise)


def billing_coverage(billed_sales: int, unrecorded_sales: int) -> Optional[float]:
    """
    Billing coverage (Spec 09 §4.2): billed_sales / (billed_sales + unrecorded_sales).
    Returns None when nothing has been measured yet. Callers must treat None as "unknown" and use
    the cautious setting (e.g. a larger online buffer), never as 100%.
    """
    total = billed_sales + unrecorded_sales
    if total <= 0:
        return None
    return max(0.0, min(1.0, billed_sales / total))


def round_to_rupee(paise: int) -> int:
    """Bill total rounded to the nearest rupee, half up (₹49.50 -> ₹50, ₹49.49 -> ₹49)."""
    if paise >= 0:
        return ((paise + 50) // 100) * 100
    return -(((-paise) + 49) // 100) * 100


def allocate_discount(line_totals: List[int], discount_paise: int) -> List[int]:
    """
    Splits a bill-level discount across lines in proportion to each line's total, in whole paise,
    using the largest-remainder method so the shares always add up to exactly discount_paise.
    (Needed so GST is worked out on what was actually charged per line.)
    """
    n = len(line_totals)
    total = sum(line_totals)
    if discount_paise <= 0 or total <= 0 or n == 0:
        return [0] * n
    raw = [discount_paise * lt for lt in line_totals]
    shares = [r // total for r in raw]
    remainders = sorted(range(n), key=lambda i: (raw[i] % total), reverse=True)
    for i in remainders[: discount_paise - sum(shares)]:
        shares[i] += 1
    return shares
