"""
services.core.app.clients.inventory_client (Spec 17 §4.1, Track C0)
Branch-by-abstraction client for Inventory service operations:
- record_movement
- reserve / hold / release / convert
- availability checks
Modes:
- "local": Direct in-process execution via services.core.app.inventory.service
- "remote": HTTP / internal network calls to Inventory microservice (Port 8006, Track C1)
"""

import os
import logging
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional

logger = logging.getLogger("cartpilot.clients.inventory")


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
        # Backward-compatible parameter aliases
        delta: Optional[int] = None,
        movement_type: Optional[str] = None,
        notes: Optional[str] = None,
        **extra: Any,
    ) -> Dict[str, Any]:
        """Record an authoritative stock movement with alias normalization."""
        final_qty = qty_delta if qty_delta is not None else delta
        if final_qty is None:
            raise ValueError("qty_delta or delta must be provided")
        final_type = type or movement_type
        if final_type is None:
            raise ValueError("type or movement_type must be provided")
        final_reason = reason or notes

        if self.mode == "local":
            from services.core.app.inventory.service import record_movement as _local_record_movement
            return _local_record_movement(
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
        else:
            # Remote mode (Track C1): synchronous movements fallback or event-driven ingestion
            raise NotImplementedError("Remote inventory movement is event-driven via outbox (Track C1)")

    def _is_inventory_conn(self, conn) -> bool:
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT current_user, current_schemas(true);")
                row = cur.fetchone()
                if row:
                    schemas = row.get("current_schemas") or []
                    user = row.get("current_user")
                    return user == "svc_inventory" or "inventory" in schemas
        except Exception:
            pass
        return False

    def reserve(
        self,
        conn,
        *,
        store_id: str,
        order_id: str,
        items: List[Any],
        ttl: Optional[timedelta] = None,
        ttl_minutes: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        """Reserve items atomically."""
        if self.mode == "local":
            from services.core.app.inventory.service import reserve_items as _local_reserve_items
            if not self._is_inventory_conn(conn):
                from cartpilot_common.db import get_pool_for_role
                pool = get_pool_for_role("svc_inventory")
                inv_conn = pool.getconn()
                try:
                    res = _local_reserve_items(
                        inv_conn,
                        store_id=store_id,
                        order_id=order_id,
                        items=items,
                        ttl=ttl,
                        ttl_minutes=ttl_minutes,
                    )
                    inv_conn.commit()
                    return res
                except Exception:
                    inv_conn.rollback()
                    raise
                finally:
                    pool.putconn(inv_conn)

            return _local_reserve_items(
                conn,
                store_id=store_id,
                order_id=order_id,
                items=items,
                ttl=ttl,
                ttl_minutes=ttl_minutes,
            )
        else:
            # Remote mode (Track C1): POST /internal/reservations
            import httpx
            from cartpilot_common.context import get_current_request_id
            payload = {
                "order_id": order_id,
                "store_id": store_id,
                "items": [{"product_id": (it["product_id"] if isinstance(it, dict) else it[0]), "qty": (it["qty"] if isinstance(it, dict) else it[1])} for it in items],
                "hold_until": (datetime.now() + (ttl or timedelta(minutes=ttl_minutes or 15))).isoformat(),
            }
            headers = {"X-Request-Id": get_current_request_id() or "req_client"}
            res = httpx.post(f"{self.base_url}/internal/reservations", json=payload, headers=headers, timeout=2.0)
            if res.status_code == 409:
                from backend.core.errors import InsufficientStockError
                data = res.json()
                raise InsufficientStockError(message="Insufficient stock", unavailable=data.get("unavailable", []))
            res.raise_for_status()
            return res.json().get("reservations", [])

    def hold(
        self,
        conn,
        *,
        order_id: str,
        new_expires_at: Optional[datetime] = None,
        extend_by_minutes: Optional[int] = None,
    ) -> None:
        """Extend or make open-ended active reservations."""
        if self.mode == "local":
            from services.core.app.inventory.service import extend_reservations as _local_extend_reservations
            if not self._is_inventory_conn(conn):
                from cartpilot_common.db import get_pool_for_role
                pool = get_pool_for_role("svc_inventory")
                inv_conn = pool.getconn()
                try:
                    _local_extend_reservations(
                        inv_conn,
                        order_id=order_id,
                        new_expires_at=new_expires_at,
                        extend_by_minutes=extend_by_minutes,
                    )
                    inv_conn.commit()
                    return
                except Exception:
                    inv_conn.rollback()
                    raise
                finally:
                    pool.putconn(inv_conn)

            return _local_extend_reservations(
                conn,
                order_id=order_id,
                new_expires_at=new_expires_at,
                extend_by_minutes=extend_by_minutes,
            )
        else:
            import httpx
            from cartpilot_common.context import get_current_request_id
            payload = {"hold_until": new_expires_at.isoformat() if new_expires_at else None}
            headers = {"X-Request-Id": get_current_request_id() or "req_client"}
            res = httpx.post(f"{self.base_url}/internal/reservations/{order_id}/hold", json=payload, headers=headers, timeout=2.0)
            res.raise_for_status()

    def release(
        self,
        conn,
        *,
        order_id: str,
        to_status: str = "released",
        reason: Optional[str] = None,
    ) -> None:
        """Release active reservations."""
        if self.mode == "local":
            from services.core.app.inventory.service import release_reservations as _local_release_reservations
            if not self._is_inventory_conn(conn):
                from cartpilot_common.db import get_pool_for_role
                pool = get_pool_for_role("svc_inventory")
                inv_conn = pool.getconn()
                try:
                    _local_release_reservations(
                        inv_conn,
                        order_id=order_id,
                        to_status=to_status,
                        reason=reason,
                    )
                    inv_conn.commit()
                    return
                except Exception:
                    inv_conn.rollback()
                    raise
                finally:
                    pool.putconn(inv_conn)

            return _local_release_reservations(
                conn,
                order_id=order_id,
                to_status=to_status,
                reason=reason,
            )
        else:
            import httpx
            from cartpilot_common.context import get_current_request_id
            payload = {"reason": reason}
            headers = {"X-Request-Id": get_current_request_id() or "req_client"}
            res = httpx.post(f"{self.base_url}/internal/reservations/{order_id}/release", json=payload, headers=headers, timeout=2.0)
            res.raise_for_status()

    def convert(
        self,
        conn,
        *,
        order_id: str,
        actor_type: str = "system",
        actor_id: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """Convert reservations into SALE_ONLINE movements."""
        if self.mode == "local":
            from services.core.app.inventory.service import convert_reservations as _local_convert_reservations
            if not self._is_inventory_conn(conn):
                from cartpilot_common.db import get_pool_for_role
                pool = get_pool_for_role("svc_inventory")
                inv_conn = pool.getconn()
                try:
                    res = _local_convert_reservations(
                        inv_conn,
                        order_id=order_id,
                        actor_type=actor_type,
                        actor_id=actor_id,
                    )
                    inv_conn.commit()
                    return res
                except Exception:
                    inv_conn.rollback()
                    raise
                finally:
                    pool.putconn(inv_conn)

            return _local_convert_reservations(
                conn,
                order_id=order_id,
                actor_type=actor_type,
                actor_id=actor_id,
            )
        else:
            # In remote mode, conversion is triggered by orders.order_status_changed event (Track C1)
            logger.info("Order %s reservation conversion delegated to event pipeline", order_id)
            return []


# Global singleton instance
inventory_client = InventoryClient()
