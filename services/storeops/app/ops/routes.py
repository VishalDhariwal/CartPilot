from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel, Field

from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction
from services.storeops.app.ops.service import (
    approve_action,
    get_or_create_policy,
    get_store_ops_health,
    reject_action,
    revert_expired_markdowns,
    scan_and_generate_actions,
    update_policy,
)

router = APIRouter(prefix="/api/stores/{store_id}/ops", tags=["Store Ops Agent"])


class RejectActionRequest(BaseModel):
    reason: str = Field(..., min_length=1)


class UpdatePolicyRequest(BaseModel):
    auto_draft_po: Optional[bool] = None
    auto_approve_po: Optional[bool] = None
    max_po_amount_paise: Optional[int] = None
    auto_markdown_enabled: Optional[bool] = None
    max_markdown_pct: Optional[int] = None
    slow_stock_days: Optional[int] = None
    dead_stock_days: Optional[int] = None
    near_expiry_days: Optional[int] = None
    action_cooldown_days: Optional[int] = None
    markdown_duration_days: Optional[int] = None
    min_margin_pct: Optional[int] = None
    service_level_z: Optional[float] = None
    review_period_days: Optional[int] = None
    dead_stock_min_units: Optional[int] = None
    dead_stock_min_value_paise: Optional[int] = None
    slow_markdown_pct: Optional[int] = None
    dead_markdown_pct: Optional[int] = None
    expiry_markdown_min_share: Optional[float] = None
    scan_interval_minutes: Optional[int] = None


@router.get("/health")
def get_health(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        health = get_store_ops_health(conn, store_id=store_id)
    return health


@router.post("/detect")
def trigger_detection(
    store_id: str = Path(...),
    auto_execute: bool = Query(False, description="Whether to auto-execute compliant actions. Defaults to False for manual triggers (C22)."),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Runs full operational scan (stockout risk, dead stock, near expiry, negative balances)
    and posts proposals to the Approval Inbox. Defaults to auto_execute=False per Calculation Audit C22.
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        res = scan_and_generate_actions(
            conn,
            store_id=store_id,
            tenant_id=store_ctx.tenant_id,
            auto_execute=auto_execute,
        )
    return res


@router.get("/actions")
def list_actions(
    store_id: str = Path(...),
    status: Optional[str] = Query(None, description="Filter by status (pending, executed, approved, rejected)"),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    conditions = ["store_id = %s"]
    params = [store_id]
    if status:
        conditions.append("status = %s")
        params.append(status.strip().lower())

    where_sql = " AND ".join(conditions)

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT *
                FROM ops_actions
                WHERE {where_sql}
                ORDER BY
                    CASE status
                        WHEN 'pending' THEN 1
                        WHEN 'executed' THEN 2
                        WHEN 'approved' THEN 3
                        ELSE 4
                    END,
                    confidence DESC,
                    created_at DESC
                LIMIT 100;
                """,
                tuple(params),
            )
            rows = [dict(r) for r in cur.fetchall()]
    return {"actions": rows, "count": len(rows)}


@router.post("/actions/{action_id}/approve")
def approve_ops_action(
    store_id: str = Path(...),
    action_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        res = approve_action(
            conn,
            store_id=store_id,
            action_id=action_id,
            user_id=store_ctx.user_id,
        )
    return {"message": "Action approved and executed", "action": res}


@router.post("/actions/{action_id}/reject")
def reject_ops_action(
    req: RejectActionRequest,
    store_id: str = Path(...),
    action_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        res = reject_action(
            conn,
            store_id=store_id,
            action_id=action_id,
            user_id=store_ctx.user_id,
            feedback_note=req.reason,
        )
    return {"message": "Action rejected with feedback", "action": res}


@router.post("/revert-markdowns")
def revert_markdowns_endpoint(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        reverted = revert_expired_markdowns(conn, store_id=store_id)
    return {"message": f"Reverted {len(reverted)} expired markdowns", "reverted": reverted}


@router.get("/policy")
def get_policy(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        policy = get_or_create_policy(conn, store_id, store_ctx.tenant_id)
    return policy


@router.patch("/policy")
def update_store_policy(
    req: UpdatePolicyRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        updated = update_policy(conn, store_id, req.dict(exclude_unset=True))
    return {"message": "Store policy updated", "policy": updated}
