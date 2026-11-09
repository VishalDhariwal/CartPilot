"""
services.storeops.app.clients.inventory_client (Spec 17 §4.1, Track C6)
Branch-by-abstraction client for Inventory service operations.
"""

import os
import logging
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional

logger = logging.getLogger("cartpilot.storeops.clients.inventory")


class InventoryClient:
    def __init__(self):
        self.mode = os.getenv("INVENTORY_CLIENT_MODE", "local").lower().strip()
        self.base_url = os.getenv("INVENTORY_SERVICE_URL", "http://inventory:8006").rstrip("/")

    def record_movement(
        self,
        conn,
        *,
        tenant_id: str,
        store_id: str,
        product_id: str,
        qty_delta: Optional[int] = None,
        type: Optional[str] = None,
        idempotency_key: str,
        actor_type: str = "system",
        actor_id: Optional[str] = None,
        ref_type: Optional[str] = None,
        ref_id: Optional[str] = None,
        reason: Optional[str] = None,
        unit_cost_paise: Optional[int] = None,
        batch_id: Optional[str] = None,
        allow_negative: bool = False,
        created_at: Optional[datetime] = None,
        occurred_at: Optional[datetime] = None,
        cost_unit_qty: int = 1,
        delta: Optional[int] = None,
        movement_type: Optional[str] = None,
        notes: Optional[str] = None,
        **extra: Any,
    ) -> Dict[str, Any]:
        """Record an authoritative stock movement via services.inventory.app.service."""
        final_qty = qty_delta if qty_delta is not None else delta
        if final_qty is None:
            raise ValueError("qty_delta or delta must be provided")
        final_type = type or movement_type
        if final_type is None:
            raise ValueError("type or movement_type must be provided")
        final_reason = reason or notes

        from services.inventory.app.service import record_movement as _inv_record_movement
        return _inv_record_movement(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            product_id=product_id,
            qty_delta=final_qty,
            type=final_type,
            idempotency_key=idempotency_key,
            actor_type=actor_type,
            actor_id=actor_id,
            ref_type=ref_type,
            ref_id=ref_id,
            reason=final_reason,
            unit_cost_paise=unit_cost_paise,
            batch_id=batch_id,
            allow_negative=allow_negative,
            created_at=created_at,
            occurred_at=occurred_at,
            cost_unit_qty=cost_unit_qty,
        )


inventory_client = InventoryClient()
