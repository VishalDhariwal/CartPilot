"""
SQL Validator: Re-exports from services.copilot.app.validator.
Validates LLM-generated SQL queries using AST analysis.
"""

import sys
from pathlib import Path

COPILOT_SVC_DIR = Path(__file__).resolve().parent.parent.parent / "services" / "copilot"
if str(COPILOT_SVC_DIR) not in sys.path:
    sys.path.insert(0, str(COPILOT_SVC_DIR))

from services.copilot.app.validator import (
    CopilotValidationError,
    ValidatedQuery,
    validate_query,
)

__all__ = [
    "CopilotValidationError",
    "ValidatedQuery",
    "validate_query",
]
