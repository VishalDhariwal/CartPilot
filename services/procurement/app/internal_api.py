"""
services.procurement.app.internal_api
Internal Procurement API (Spec 17 §4.7, Track C3)

Endpoints for Ops Agent and background remediation engines to create draft purchase orders.
All calls carry service context and are idempotent by action_id.
"""

from datetime import date
import logging
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from cartpilot_common.db import transaction
from services.procurement.app.service import create_purchase_order

logger = logging.getLogger("cartpilot.procurement.internal_api")

router = APIRouter(prefix="/internal", tags=["Internal Procurement"])


class InternalPOLine(BaseModel):
    product_id: str
    order_qty: Optional[int] = Field(None, gt=0)
    purchase_units: Optional[int] = Field(None, gt=0)
    unit_cost_paise: int = Field(..., gt=0)


class InternalDraftPORequest(BaseModel):
    action_id: str
    tenant_id: str
    store_id: str
    supplier_id: str
    items: List[InternalPOLine] = Field(..., min_items=1)
    notes: Optional[str] = None
    expected_delivery_date: Optional[date] = None
    created_by_user_id: Optional[str] = None


@router.post("/purchase-orders")
def create_internal_draft_po(req: InternalDraftPORequest):
    """
    Creates a draft purchase order for Ops Agent or remediation workflows.
    Idempotent by action_id.
    """
    with transaction(tenant_id=req.tenant_id, store_id=req.store_id) as conn:
        with conn.cursor() as cur:
            # Check if PO already created for this action_id
            search_tag = f"action_id:{req.action_id}"
            cur.execute(
                """
                SELECT id, po_number, status, total_cost_paise, created_at
                FROM procurement.purchase_orders
                WHERE store_id = %s AND notes LIKE %s;
                """,
                (req.store_id, f"%{search_tag}%"),
            )
            existing = cur.fetchone()
            if existing:
                return {
                    "status": "already_exists",
                    "purchase_order": dict(existing),
                    "action_id": req.action_id,
                }

        combined_notes = f"action_id:{req.action_id} | {req.notes or ''}".strip(" |")
        po = create_purchase_order(
            conn,
            tenant_id=req.tenant_id,
            store_id=req.store_id,
            supplier_id=req.supplier_id,
            items=[it.dict() for it in req.items],
            expected_delivery_date=req.expected_delivery_date,
            created_by_user_id=req.created_by_user_id,
            notes=combined_notes,
        )

    return {
        "status": "created",
        "purchase_order": po,
        "action_id": req.action_id,
    }
