"""
PostgreSQL Query Executor: Re-exports from services.copilot.app.executor.
Executes read-only SQL queries with strict tenant isolation, timeouts, and row caps.
"""

import sys
from pathlib import Path

COPILOT_SVC_DIR = Path(__file__).resolve().parent.parent.parent / "services" / "copilot"
if str(COPILOT_SVC_DIR) not in sys.path:
    sys.path.insert(0, str(COPILOT_SVC_DIR))

from services.copilot.app.executor import (
    QueryResult,
    execute_copilot_query,
    is_copilot_configured,
    run_copilot_self_test,
    get_copilot_db_url,
)

__all__ = [
    "QueryResult",
    "execute_copilot_query",
    "is_copilot_configured",
    "run_copilot_self_test",
    "get_copilot_db_url",
]
