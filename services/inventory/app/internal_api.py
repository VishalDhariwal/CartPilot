"""
Internal Synchronous Reservation & Availability API (Spec 17 §4.1)
Fast synchronous endpoints for online order checkout and store screen checks.
"""

from datetime import datetime, timezone
import logging
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from cartpilot_common.db import transaction, system_transaction
from cartpilot_common.errors import InsufficientStockError
from services.inventory.app.service import (
    reserve_items,
    release_reservations,
    extend_reservations,
)

logger = logging.getLogger("cartpilot.inventory.internal_api")

router = APIRouter(prefix="/internal", tags=["Internal Inventory"])


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class ReservationItem(BaseModel):
    product_id: str
    qty: int = Field(..., gt=0)


class CreateReservationRequest(BaseModel):
    order_id: str
    store_id: str
    tenant_id: Optional[str] = None
    items: List[ReservationItem]
    hold_until: Optional[str] = None  # ISO format string or None


class HoldReservationRequest(BaseModel):
    hold_until: Optional[str] = None  # None indicates open-ended hold (confirmed orders)
    extend_by_minutes: Optional[int] = None


class ReleaseReservationRequest(BaseModel):
    reason: Optional[str] = None
    to_status: str = Field("released", pattern=r"^(released|expired|cancelled)$")


# ---------------------------------------------------------------------------
# Internal Endpoints
# ---------------------------------------------------------------------------

@router.post("/reservations")
def create_reservation(req: CreateReservationRequest):
    """
    Atomic all-or-nothing stock reservation for checkout (Spec 17 §4.1).
    - Checks inventory.sellable_rules and stock_levels.
    - Idempotent by order_id: returns existing active reservations without double-locking.
    - If unavailable, returns 409 Conflict with list of unavailable product IDs.
    """
    hold_dt = None
    if req.hold_until:
        try:
            hold_dt = datetime.fromisoformat(req.hold_until)
        except Exception:
            hold_dt = None

    items_list = [{"product_id": it.product_id, "qty": it.qty} for it in req.items]

    try:
        with transaction(tenant_id=req.tenant_id, store_id=req.store_id) as conn:
            results = reserve_items(
                conn,
                tenant_id=req.tenant_id,
                store_id=req.store_id,
                order_id=req.order_id,
                items=items_list,
                hold_until=hold_dt,
            )
            return {"status": "reserved", "order_id": req.order_id, "reservations": results}
    except InsufficientStockError as e:
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={
                "error": "insufficient_stock",
                "message": e.message,
                "unavailable": e.unavailable,
            },
        )
    except Exception as e:
        logger.error(f"Error creating reservation for order {req.order_id}: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to reserve stock: {str(e)}",
        )


@router.post("/reservations/{order_id}/hold")
def hold_reservation(order_id: str, req: HoldReservationRequest):
    """
    Extends or makes open-ended active reservations (Spec 17 §4.1).
    Called on order CONFIRMED to prevent hold from expiring during fulfillment.
    """
    hold_dt = None
    if req.hold_until:
        try:
            hold_dt = datetime.fromisoformat(req.hold_until)
        except Exception:
            hold_dt = None

    with system_transaction() as conn:
        count = extend_reservations(
            conn,
            order_id=order_id,
            new_expires_at=hold_dt,
            extend_by_minutes=req.extend_by_minutes,
        )
        return {"status": "ok", "order_id": order_id, "updated": count}


@router.post("/reservations/{order_id}/release")
def release_reservation(order_id: str, req: ReleaseReservationRequest):
    """
    Releases active reservations for an order, restoring stock availability (Spec 17 §4.1).
    Idempotent.
    """
    with system_transaction() as conn:
        count = release_reservations(
            conn,
            order_id=order_id,
            to_status=req.to_status,
            reason=req.reason,
        )
        return {"status": "ok", "order_id": order_id, "released": count}


@router.get("/availability")
def get_availability(
    store_id: Optional[str] = Query(None),
    product_ids: Optional[str] = Query(None, description="Comma-separated product IDs"),
):
    """
    Returns computed stock availability and state from published views (Spec 17 §4.1).
    """
    with system_transaction(store_id=store_id) as conn:
        with conn.cursor() as cur:
            query = """
                SELECT store_id, product_id, on_hand, reserved, available_qty, availability_state, updated_at
                FROM v_stock_levels
                WHERE 1=1
            """
            params: List[Any] = []
            if store_id:
                query += " AND store_id = %s"
                params.append(store_id)
            if product_ids:
                pids = [p.strip() for p in product_ids.split(",") if p.strip()]
                query += " AND product_id = ANY(%s)"
                params.append(pids)

            cur.execute(query, tuple(params))
            rows = cur.fetchall()

            res: Dict[str, Any] = {}
            for r in rows:
                key = f"{r['store_id']}:{r['product_id']}" if not store_id else r["product_id"]
                res[key] = {
                    "on_hand": r["on_hand"],
                    "reserved": r["reserved"],
                    "available_qty": r["available_qty"],
                    "state": r["availability_state"],
                    "updated_at": r["updated_at"].isoformat() if r["updated_at"] else None,
                }
            return res
