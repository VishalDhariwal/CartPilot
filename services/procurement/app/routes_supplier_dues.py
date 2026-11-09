"""
services.procurement.app.routes_supplier_dues
Procurement Microservice Supplier Dues & Payments Endpoints (Spec 17 §2.1, §5, Track C3)

Prefix: /api/stores/{store_id}/money
Supplier dues computation and recording/listing supplier payments.
"""

from datetime import date, datetime, timedelta, timezone
import logging
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo
from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel, Field

from cartpilot_common.activity import emit as log_activity
from cartpilot_common.db import transaction
from cartpilot_common.errors import ForbiddenError, NotFoundError
from cartpilot_common.auth import StoreContext, require_store_access
from services.procurement.app.config import OUTBOX_SCHEMA
from services.procurement.app.service import record_supplier_payment

logger = logging.getLogger("cartpilot.procurement.supplier_dues")

router = APIRouter(prefix="/api/stores/{store_id}/money", tags=["Store Supplier Dues"])


class SupplierPaymentRequest(BaseModel):
    supplier_id: str
    amount_paise: int = Field(..., gt=0)
    paid_from: str = Field(..., description="e.g. cash_drawer, bank, upi, owner_pocket")
    paid_on: date
    reference: Optional[str] = None
    note: Optional[str] = None


def _check_money_permission(store_ctx: StoreContext) -> None:
    if store_ctx.role == "staff":
        settings = store_ctx.store.get("settings") or {}
        if not settings.get("staff_can_view_money", False):
            raise ForbiddenError("Staff are not allowed to view financial data for this store")


@router.get("/supplier-dues")
def get_supplier_dues(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Computes outstanding dues per supplier (Spec 11 §8.5, Spec 17 §2.1, §5).
    """
    _check_money_permission(store_ctx)
    tz_name = store_ctx.store.get("timezone") or "Asia/Kolkata"
    try:
        tz = ZoneInfo(tz_name)
    except Exception:
        tz_name, tz = "Asia/Kolkata", ZoneInfo("Asia/Kolkata")
    today_date = datetime.now(timezone.utc).astimezone(tz).date()

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    s.id AS supplier_id,
                    s.name,
                    s.phone,
                    s.payment_terms_days,
                    s.address AS note,
                    NULL::int AS delivery_lead_days,
                    COALESCE(
                        SUM(ROUND((gi.received_qty::numeric * gi.unit_cost_paise::numeric) / COALESCE(NULLIF(gi.cost_unit_qty, 0), 1))),
                        0
                    )::bigint AS total_received_paise,
                    COALESCE(
                        (SELECT SUM(sp.amount_paise) FROM procurement.supplier_payments sp WHERE sp.store_id = %s AND sp.supplier_id = s.id AND sp.deleted_at IS NULL),
                        0
                    )::bigint AS total_paid_paise,
                    MIN(gr.received_at) FILTER (WHERE gi.id IS NOT NULL) AS oldest_grn_date
                FROM procurement.suppliers s
                LEFT JOIN procurement.purchase_orders po ON po.supplier_id = s.id AND po.store_id = %s
                LEFT JOIN procurement.goods_receipts gr ON gr.po_id = po.id AND gr.store_id = %s
                LEFT JOIN procurement.grn_items gi ON gi.grn_id = gr.id
                WHERE s.active = true
                GROUP BY s.id, s.name, s.phone, s.payment_terms_days, s.address;
                """,
                (store_id, store_id, store_id),
            )
            rows = cur.fetchall()

    results = []
    total_due_all = 0
    for r in rows:
        received = int(r["total_received_paise"] or 0)
        paid = int(r["total_paid_paise"] or 0)
        due = received - paid
        total_due_all += max(0, due)

        terms = int(r["payment_terms_days"] or 7)
        oldest = r.get("oldest_grn_date")
        if oldest:
            due_date = oldest.date() + timedelta(days=terms)
        else:
            due_date = today_date + timedelta(days=terms)

        days_until_due = (due_date - today_date).days
        is_overdue = due > 0 and days_until_due < 0
        is_due_soon = due > 0 and 0 <= days_until_due <= 3

        status_tag = "clear"
        if is_overdue:
            status_tag = "overdue"
        elif is_due_soon:
            status_tag = "due_soon"
        elif due > 0:
            status_tag = "upcoming"

        results.append({
            "supplier_id": r["supplier_id"],
            "name": r["name"],
            "phone": r["phone"],
            "payment_terms_days": terms,
            "delivery_lead_days": r["delivery_lead_days"],
            "note": r["note"],
            "total_received_paise": received,
            "total_paid_paise": paid,
            "due_paise": due,
            "due_date": due_date.isoformat(),
            "days_until_due": days_until_due,
            "status": status_tag,
        })

    # Sort: overdue (red) -> due <= 3 days (amber) -> rest
    priority = {"overdue": 0, "due_soon": 1, "upcoming": 2, "clear": 3}
    results.sort(key=lambda x: (priority.get(x["status"], 3), x["days_until_due"]))

    return {"suppliers": results, "total_due_paise": total_due_all}


@router.post("/supplier-payments")
def create_payment_to_supplier(
    req: SupplierPaymentRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """Records a payment made to a supplier."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        created = record_supplier_payment(
            conn,
            tenant_id=store_ctx.tenant_id,
            store_id=store_id,
            supplier_id=req.supplier_id,
            amount_paise=req.amount_paise,
            paid_from=req.paid_from,
            paid_on=req.paid_on,
            reference=req.reference,
            note=req.note,
            created_by_user_id=store_ctx.user_id,
        )

        sup_name = created.get("supplier_name", "Supplier")

        log_activity(
            conn,
            store_ctx,
            action="supplier_paid",
            summary=f"Paid ₹{req.amount_paise // 100:,} to {sup_name} ({req.paid_from})",
            amount_paise=req.amount_paise,
            entity_type="supplier_payment",
            entity_id=created["id"],
            schema=OUTBOX_SCHEMA,
        )

    return {"message": "Payment recorded", "payment": created}


@router.get("/supplier-payments")
def list_payments_to_suppliers(
    store_id: str = Path(...),
    supplier_id: Optional[str] = Query(None),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Lists payments made to suppliers."""
    _check_money_permission(store_ctx)
    conditions = ["sp.store_id = %s", "sp.deleted_at IS NULL"]
    params: List[Any] = [store_id]
    if supplier_id:
        conditions.append("sp.supplier_id = %s")
        params.append(supplier_id)

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT sp.*, s.name AS supplier_name
                FROM procurement.supplier_payments sp
                JOIN procurement.suppliers s ON s.id = sp.supplier_id
                WHERE {' AND '.join(conditions)}
                ORDER BY sp.paid_on DESC, sp.created_at DESC;
                """,
                tuple(params),
            )
            rows = [dict(r) for r in cur.fetchall()]
            for r in rows:
                if r.get("created_at"):
                    r["created_at"] = r["created_at"].isoformat()

    return {"payments": rows}
