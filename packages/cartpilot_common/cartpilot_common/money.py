"""
cartpilot_common.money
Precision money conversion and formatting helpers (ROUND_HALF_UP).
Never alter money, stock, or pricing formulas.
"""

from decimal import Decimal, ROUND_HALF_UP
from typing import Union


def rupees_to_paise(amount_rupees: Union[Decimal, str, int, float]) -> int:
    """
    Convert an amount in Rupees to integer Paise using Decimal ROUND_HALF_UP.
    Never uses raw float multiplication to avoid binary floating point issues.
    """
    if isinstance(amount_rupees, float):
        d = Decimal(str(amount_rupees))
    else:
        d = Decimal(amount_rupees)
    
    paise_decimal = (d * Decimal("100")).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
    return int(paise_decimal)


def paise_to_rupees(paise: int) -> Decimal:
    """
    Convert integer Paise back to Decimal Rupees.
    """
    return (Decimal(paise) / Decimal("100")).quantize(Decimal("0.01"))


def format_inr(paise: int) -> str:
    """
    Format paise into Indian Rupee string: e.g. 150050 -> '₹1,500.50'
    """
    rupees = paise_to_rupees(paise)
    return f"₹{rupees:,.2f}"
