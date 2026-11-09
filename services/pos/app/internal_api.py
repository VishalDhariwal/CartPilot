from datetime import datetime, timezone
import json
import logging
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Path, Query, status
from pydantic import BaseModel, Field

from cartpilot_common.db import system_transaction, transaction
from cartpilot_common.errors import ConflictError, NotFoundError
from services.pos.app.config import OUTBOX_SCHEMA

logger = logging.getLogger("cartpilot.pos.internal_api")

router = APIRouter(prefix="/internal/approvals", tags=["Internal POS Approvals"])


class InternalDecideApprovalRequest(BaseModel):
    decision: str = Field(..., pattern=r"^(approved|rejected)$")
    decided_by: str
    decided_by_name: Optional[str] = None
    note: Optional[str] = None


@router.get("/pending")
def list_pending_approvals(store_id: str = Query(...)):
    """
    Returns pending counter approval requests for a store (Spec 17 §4.6).
    Called by Store Ops to populate the unified Approvals bell aggregator.
    """
    with system_transaction() as conn:
        with conn.cursor() as cur:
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
            rows = [dict(r) for r in cur.fetchall()]
            for r in rows:
                if isinstance(r.get("created_at"), datetime):
                    r["created_at"] = r["created_at"].isoformat()
                if isinstance(r.get("expires_at"), datetime):
                    r["expires_at"] = r["expires_at"].isoformat()

    return {"approvals": rows, "count": len(rows)}


@router.post("/{approval_id}/decide")
def internal_decide_approval(
    approval_id: str = Path(...),
    req: InternalDecideApprovalRequest = ...,
):
    """
    Decides a counter approval request forwarded by Store Ops Approvals bell.
    """
    now = datetime.now(timezone.utc)
    with system_transaction() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT * FROM pos.approval_requests WHERE id = %s FOR UPDATE;",
                (approval_id,),
            )
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Approval request not found")
            if row["status"] != "pending":
                raise HTTPException(status_code=409, detail=f"Request is already {row['status']}")
            if row["expires_at"] <= now:
                raise HTTPException(status_code=409, detail="This request has expired")

            cur.execute(
                """
                UPDATE pos.approval_requests
                SET status = %s, decided_by = %s, decided_at = now(), decision_note = %s
                WHERE id = %s RETURNING *;
                """,
                (req.decision, req.decided_by, req.note, approval_id),
            )
            updated = dict(cur.fetchone())

    return {"message": f"Request {req.decision}", "approval": updated}
