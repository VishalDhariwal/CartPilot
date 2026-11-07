"""
Copilot API Routes: Re-exports from services.copilot.app.routes.
FastAPI router mounted under /api/stores/{store_id}/ask
"""

import sys
from pathlib import Path

COPILOT_SVC_DIR = Path(__file__).resolve().parent.parent.parent / "services" / "copilot"
if str(COPILOT_SVC_DIR) not in sys.path:
    sys.path.insert(0, str(COPILOT_SVC_DIR))

from services.copilot.app.routes import (
    router,
    AskQuestionRequest,
    FeedbackRequest,
    ConsentRequest,
)

__all__ = [
    "router",
    "AskQuestionRequest",
    "FeedbackRequest",
    "ConsentRequest",
]
