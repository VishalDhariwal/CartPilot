"""
backend/core/pricing.py
Re-exports from cartpilot_common.pricing (Track 0 migration).
Single source of truth for pricing calculations (Spec 16 §0.4).
"""

from cartpilot_common.pricing import (
    line_total,
    qty_from_amount,
    handling_loss_allowance,
    calculate_tax_breakdown,
    billing_coverage,
    round_to_rupee,
    allocate_discount,
)

__all__ = [
    "line_total",
    "qty_from_amount",
    "handling_loss_allowance",
    "calculate_tax_breakdown",
    "billing_coverage",
    "round_to_rupee",
    "allocate_discount",
]
