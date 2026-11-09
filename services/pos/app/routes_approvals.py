import json
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, Path
from pydantic import BaseModel, Field

from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction
from cartpilot_common.errors import ConflictError, ForbiddenError, NotFoundError, PlatformError
from cartpilot_common.ids import new_id
from cartpilot_common.activity import emit as log_activity
from services.pos.app.config import OUTBOX_SCHEMA

router = APIRouter(prefix="/api/stores/{store_id}/approvals/requests", tags=["Counter Approvals"])


class CreateApprovalRequest(BaseModel):
    kind: str = Field(..., pattern=r"^(discount_over_limit|cancel_bill|return|price_override)$")
    amount_paise: Optional[int] = None
    payload: Dict[str, Any] = Field(default_factory=dict)


class DecideApprovalRequest(BaseModel):
    decision: str = Field(..., pattern=r"^(approved|rejected)$")
    note: Optional[str] = None


@router.post("")
def create_approval_request(
    req: CreateApprovalRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Staff creates a counter approval request (Spec 11 §11, Spec 17 §4.6).
    Expires in 10 minutes.
    """
    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(minutes=10)
    appr_id = new_id("appr")
    name = store_ctx.user_name or "Staff"

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO pos.approval_requests (
                    id, tenant_id, store_id, kind, requested_by, requested_by_name,
                    amount_paise, payload, status, expires_at, created_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'pending', %s, now())
                RETURNING *;
                """,
                (
                    appr_id,
                    store_ctx.tenant_id,
                    store_id,
                    req.kind,
                    store_ctx.user_id,
                    name,
                    req.amount_paise,
                    json.dumps(req.payload),
                    expires_at,
                ),
            )
            created = dict(cur.fetchone())

    return {"message": "Approval request created", "approval": created}


@router.get("/{approval_id}")
def get_approval_request(
    approval_id: str = Path(...),
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Staff polls this endpoint for status updates."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT * FROM pos.approval_requests WHERE id = %s AND store_id = %s;",
                (approval_id, store_id),
            )
            row = cur.fetchone()
            if not row:
                raise NotFoundError("Approval request not found")
            out = dict(row)
            if out.get("expires_at") and out["expires_at"] < datetime.now(timezone.utc) and out["status"] == "pending":
                out["status"] = "expired"

    return out


@router.post("/{approval_id}/decide")
def decide_approval_request(
    req: DecideApprovalRequest,
    approval_id: str = Path(...),
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """Owner or manager approves or rejects a request."""
    now = datetime.now(timezone.utc)
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT * FROM pos.approval_requests WHERE id = %s AND store_id = %s FOR UPDATE;",
                (approval_id, store_id),
            )
            row = cur.fetchone()
            if not row:
                raise NotFoundError("Approval request not found")
            if row["status"] != "pending":
                raise ConflictError(f"Request is already {row['status']}", code="ALREADY_DECIDED")
            if row["expires_at"] <= now:
                raise ConflictError("This request has expired", code="REQUEST_EXPIRED")

            cur.execute(
                """
                UPDATE pos.approval_requests
                SET status = %s, decided_by = %s, decided_at = now(), decision_note = %s
                WHERE id = %s RETURNING *;
                """,
                (req.decision, store_ctx.user_id, req.note, approval_id),
            )
            updated = dict(cur.fetchone())

        actor = store_ctx.user_name or ("Owner" if store_ctx.role == "owner" else "Manager")
        action_name = "approval_approved" if req.decision == "approved" else "approval_rejected"
        log_activity(
            conn,
            store_ctx,
            action=action_name,
            summary=f"{actor} {req.decision} {row['kind']} request by {row['requested_by_name']}",
            amount_paise=row.get("amount_paise"),
            entity_type="approval_request",
            entity_id=approval_id,
            schema=OUTBOX_SCHEMA,
        )

    return {"message": f"Request {req.decision}", "approval": updated}
