"""
services.core.app.clients.procurement_client (Spec 17 §4.7, Track C3)
Branch-by-abstraction client for Procurement service operations:
- create_draft_po: Draft PO creation for Ops Agent / automated stockout remediation
Modes:
- "local": Direct SQL / in-process execution
- "remote": HTTP call to Procurement microservice (Port 8009, Track C3)
"""

import logging
import os
from typing import Any, Dict, List, Optional

logger = logging.getLogger("cartpilot.clients.procurement")


class ProcurementClient:
    def __init__(self):
        self.mode = os.getenv("PROCUREMENT_CLIENT_MODE", "remote").lower().strip()
        self.base_url = os.getenv("PROCUREMENT_SERVICE_URL", "http://procurement:8009").rstrip("/")

    def create_draft_po(
        self,
        conn,
        *,
        action_id: str,
        tenant_id: str,
        store_id: str,
        supplier_id: str,
        items: List[Dict[str, Any]],
        notes: Optional[str] = None,
        expected_delivery_date: Optional[str] = None,
        created_by_user_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Creates a draft purchase order idempotently by action_id."""
        if self.mode == "local":
            from services.procurement.app.service import create_purchase_order
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT id, po_number, status, total_cost_paise, created_at
                    FROM procurement.purchase_orders
                    WHERE store_id = %s AND notes LIKE %s;
                    """,
                    (store_id, f"%action_id:{action_id}%"),
                )
                existing = cur.fetchone()
                if existing:
                    return dict(existing)

            combined_notes = f"action_id:{action_id} | {notes or ''}".strip(" |")
            return create_purchase_order(
                conn,
                tenant_id=tenant_id,
                store_id=store_id,
                supplier_id=supplier_id,
                items=items,
                notes=combined_notes,
                created_by_user_id=created_by_user_id,
            )
        else:
            import httpx
            from cartpilot_common.context import get_current_request_id

            payload = {
                "action_id": action_id,
                "tenant_id": tenant_id,
                "store_id": store_id,
                "supplier_id": supplier_id,
                "items": items,
                "notes": notes,
                "expected_delivery_date": expected_delivery_date,
                "created_by_user_id": created_by_user_id,
            }
            headers = {"X-Request-Id": get_current_request_id() or "req_client"}
            res = httpx.post(f"{self.base_url}/internal/purchase-orders", json=payload, headers=headers, timeout=5.0)
            res.raise_for_status()
            data = res.json()
            return data.get("purchase_order", {})


# Global singleton instance
procurement_client = ProcurementClient()
