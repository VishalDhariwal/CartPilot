"""
backend/core/errors.py
Re-exports from cartpilot_common.errors (Track 0 migration).
"""

from cartpilot_common.errors import (
    PlatformError,
    NotFoundError,
    UnauthorizedError,
    ForbiddenError,
    ConflictError,
    InsufficientStockError,
    platform_error_handler,
)

__all__ = [
    "PlatformError",
    "NotFoundError",
    "UnauthorizedError",
    "ForbiddenError",
    "ConflictError",
    "InsufficientStockError",
    "platform_error_handler",
]
