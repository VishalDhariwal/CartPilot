"""
Canonical Schema Metadata: Re-exports from services.copilot.app.metadata.
Single source of truth driving system prompt, validator allow-lists,
UI suggestions, and the /schema endpoint.
"""

import sys
from pathlib import Path

COPILOT_SVC_DIR = Path(__file__).resolve().parent.parent.parent / "services" / "copilot"
if str(COPILOT_SVC_DIR) not in sys.path:
    sys.path.insert(0, str(COPILOT_SVC_DIR))

from services.copilot.app.metadata import (
    COPILOT_SCHEMA,
    get_allowed_schema,
    get_view_friendly_names,
    get_schema_overview,
    get_column_kind,
)

__all__ = [
    "COPILOT_SCHEMA",
    "get_allowed_schema",
    "get_view_friendly_names",
    "get_schema_overview",
    "get_column_kind",
]
