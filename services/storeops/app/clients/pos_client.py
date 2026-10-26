"""
services.storeops.app.clients.pos_client (Spec 17 §4.6, Track C6)
Communicates with POS microservice (port 8007) for approvals and sales queries.
"""

import os
import logging
from typing import Any, Dict, List, Optional

logger = logging.getLogger("cartpilot.storeops.clients.pos")


class POSClient:
    def __init__(self):
        self.mode = os.getenv("POS_CLIENT_MODE", "remote").lower().strip()
        self.base_url = os.getenv("POS_SERVICE_URL", "http://pos:8007").rstrip("/")

    def get_pending_approvals(
        self,
        conn,
        *,
        store_id: str,
    ) -> List[Dict[str, Any]]:
        """Fetch pending counter approvals."""
        if self.mode == "remote":
            try:
                import httpx
                from cartpilot_common.context import get_current_request_id
                headers = {"X-Request-Id": get_current_request_id() or "req_client"}
                res = httpx.get(f"{self.base_url}/internal/approvals/pending?store_id={store_id}", headers=headers, timeout=2.0)
                if res.status_code == 200:
                    return res.json().get("approvals", [])
            except Exception as e:
                logger.warning("Remote POS get_pending_approvals failed, falling back to database: %s", e)

        # Database fallback via system_transaction or passed conn if available
        try:
            from cartpilot_common.db import system_transaction
            with system_transaction() as sys_conn:
                with sys_conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT id, store_id, tenant_id, kind, requested_by, requested_by_name,
                               amount_paise, payload, status, created_at, expires_at
                        FROM pos.approval_requests
                        WHERE store_id = %s AND status = 'pending' AND expires_at > now()
                        ORDER BY created_at DESC;
                        """,
                        (store_id,),
                    )
                    return [dict(r) for r in cur.fetchall()]
        except Exception as db_err:
            logger.error("Database fallback get_pending_approvals failed: %s", db_err)
            return []

    def decide_approval(
        self,
        conn,
        *,
        approval_id: str,
        decision: str,
        decided_by: str,
        decided_by_name: Optional[str] = None,
        note: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Decide a counter approval request."""
        if self.mode == "remote":
            try:
                import httpx
                from cartpilot_common.context import get_current_request_id
                headers = {"X-Request-Id": get_current_request_id() or "req_client"}
                payload = {
                    "decision": decision,
                    "decided_by": decided_by,
                    "decided_by_name": decided_by_name,
                    "note": note,
                }
                res = httpx.post(f"{self.base_url}/internal/approvals/{approval_id}/decide", json=payload, headers=headers, timeout=3.0)
                if res.status_code == 200:
                    return res.json()
            except Exception as e:
                logger.warning("Remote POS decide_approval failed, falling back to database: %s", e)

        from cartpilot_common.db import system_transaction
        with system_transaction() as sys_conn:
            with sys_conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE pos.approval_requests
                    SET status = %s, decided_by = %s, decided_at = now(), decision_note = %s
                    WHERE id = %s AND status = 'pending'
                    RETURNING *;
                    """,
                    (decision, decided_by, note, approval_id),
                )
                row = cur.fetchone()
                return dict(row) if row else {}


pos_client = POSClient()
