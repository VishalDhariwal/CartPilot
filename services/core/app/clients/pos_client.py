"""
services.core.app.clients.pos_client (Spec 17 §4.6, Track C0)
Branch-by-abstraction client for POS service operations:
- get_pending_approvals: Fetch pending counter discount / price override approval requests
- decide_approval: Approve or reject counter request
Modes:
- "local": Direct SQL or in-process execution
- "remote": HTTP call to POS microservice (Port 8007, Track C5)
"""

import os
import logging
from typing import Any, Dict, List, Optional

logger = logging.getLogger("cartpilot.clients.pos")


class POSClient:
    def __init__(self):
        self.mode = os.getenv("POS_CLIENT_MODE", "local").lower().strip()
        self.base_url = os.getenv("POS_SERVICE_URL", "http://pos:8007").rstrip("/")

    def get_pending_approvals(
        self,
        conn,
        *,
        store_id: str,
    ) -> List[Dict[str, Any]]:
        """Fetch pending counter approvals."""
        if self.mode == "local":
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT id, store_id, cashier_id, type, amount_paise, status, created_at, metadata
                    FROM approval_requests
                    WHERE store_id = %s AND status = 'pending'
                    ORDER BY created_at DESC;
                    """,
                    (store_id,),
                )
                return [dict(r) for r in cur.fetchall()]
        else:
            import httpx
            from cartpilot_common.context import get_current_request_id
            headers = {"X-Request-Id": get_current_request_id() or "req_client"}
            res = httpx.get(f"{self.base_url}/internal/approvals/pending?store_id={store_id}", headers=headers, timeout=2.0)
            res.raise_for_status()
            return res.json().get("approvals", [])


# Global singleton instance
pos_client = POSClient()
