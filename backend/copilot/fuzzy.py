"""
Fuzzy Name Rewriter: Re-exports from services.copilot.app.fuzzy.
Fuzzy matches typed product/supplier names against store catalog.
"""

import sys
from pathlib import Path

COPILOT_SVC_DIR = Path(__file__).resolve().parent.parent.parent / "services" / "copilot"
if str(COPILOT_SVC_DIR) not in sys.path:
    sys.path.insert(0, str(COPILOT_SVC_DIR))

from services.copilot.app.fuzzy import (
    rewrite_names,
    normalize,
    score,
)

__all__ = [
    "rewrite_names",
    "normalize",
    "score",
]
