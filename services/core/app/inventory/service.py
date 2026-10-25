"""
services.core.app.inventory.service (Spec 17 Track C0 & C1)
Re-exports canonical inventory methods from sovereign services.inventory.app.service.
"""

from backend.core.errors import InsufficientStockError
from services.inventory.app.service import (
    record_movement,
    reserve_items,
    release_reservations,
    convert_reservations,
    extend_reservations,
    adjust_to_count,
    repack_stock,
)

__all__ = [
    "InsufficientStockError",
    "record_movement",
    "reserve_items",
    "release_reservations",
    "convert_reservations",
    "extend_reservations",
    "adjust_to_count",
    "repack_stock",
]
