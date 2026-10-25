"""
Availability & Visibility Computation (Spec 16 Track 0).
Re-exported from cartpilot_common.availability for backward compatibility.
"""

from cartpilot_common.availability import (
    LOOSE_UNITS,
    DEFAULT_LOOSE_BUFFER_G,
    DEFAULT_FEW_LEFT_LOOSE_G,
    AvailabilityResult,
    _get_val,
    normalize_pack_options,
    pack_label,
    effective_buffer,
    compute_availability,
)

__all__ = [
    "LOOSE_UNITS",
    "DEFAULT_LOOSE_BUFFER_G",
    "DEFAULT_FEW_LEFT_LOOSE_G",
    "AvailabilityResult",
    "_get_val",
    "normalize_pack_options",
    "pack_label",
    "effective_buffer",
    "compute_availability",
]
