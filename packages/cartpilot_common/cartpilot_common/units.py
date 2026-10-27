"""
Quantity and currency formatting utilities (Spec 16 §6).
Mirrors frontend formatting in client/src/lib/pricing.ts.
"""

from typing import Union


def format_qty(qty: Union[int, float], unit: str) -> str:
    """
    Format quantity into human-readable string.
    Examples:
      format_qty(750, "g") -> "750 g"
      format_qty(1250, "g") -> "1.25 kg"
      format_qty(2000, "ml") -> "2 L"
      format_qty(12, "piece") -> "12 pcs"
      format_qty(1, "piece") -> "1 pc"
    """
    if unit == "piece":
        return f"{qty} pc{'s' if qty != 1 else ''}"

    big = "L" if unit == "ml" else "kg"
    small = "ml" if unit == "ml" else "g"

    if abs(qty) < 1000:
        return f"{qty} {small}"

    v = qty / 1000.0
    if v.is_integer():
        return f"{int(v)} {big}"
    
    # 1 or 2 decimals
    if round(qty % 100, 2) == 0:
        return f"{v:.1f} {big}"
    return f"{v:.2f} {big}"


def rupees(paise: int) -> str:
    """Format paise as ₹XX.YY string."""
    return f"₹{(paise / 100.0):.2f}"


def kg_to_g(kg: float) -> int:
    """Convert kilograms to grams."""
    return int(round(kg * 1000))


def g_to_kg(g: int) -> float:
    """Convert grams to kilograms."""
    return g / 1000.0


def l_to_ml(litres: float) -> int:
    """Convert litres to millilitres."""
    return int(round(litres * 1000))


def ml_to_l(ml: int) -> float:
    """Convert millilitres to litres."""
    return ml / 1000.0
