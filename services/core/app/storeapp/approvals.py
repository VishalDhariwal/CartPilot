from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, Path
from pydantic import BaseModel, Field

from cartpilot_common.activity import log_activity
from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction
from cartpilot_common.errors import ConflictError, ForbiddenError, NotFoundError, PlatformError
from cartpilot_common.ids import new_id

router = APIRouter(prefix="/api/stores/{store_id}/approvals", tags=["Store Approvals"])


class CreateApprovalRequest(BaseModel):
    kind: str = Field(..., pattern=r"^(discount_over_limit|cancel_bill|return|price_override)$")
    amount_paise: Optional[int] = None
    payload: Dict[str, Any] = Field(default_factory=dict)


class DecideApprovalRequest(BaseModel):
    decision: str = Field(..., pattern=r"^(approved|rejected)$")
    note: Optional[str] = None


@router.get("")
def list_approvals(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Unified Approvals list merging pending approval_requests, ops_actions, and flagged bills (Spec 11 §11).
    For staff: lists their own recent requests.
    For owner/manager: lists all pending requests needing attention.
    """
    is_admin = store_ctx.role in ("owner", "manager")
    items = []

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            # 1. approval_requests (pending, not expired)
            where_req = ["store_id = %s", "expires_at > now()"]
            params_req: List[Any] = [store_id]
            if is_admin:
                where_req.append("status = 'pending'")
            else:
                where_req.append("requested_by = %s")
                params_req.append(store_ctx.user_id)

            cur.execute(
                f"""
                SELECT id, kind, requested_by, requested_by_name, amount_paise, payload, status, created_at, expires_at
                FROM pos.approval_requests
                WHERE {' AND '.join(where_req)}
                ORDER BY created_at DESC;
                """,
                tuple(params_req),
            )
            for r in cur.fetchall():
                k = r["kind"]
                amt = r.get("amount_paise")
                amt_str = f"₹{amt//100:,}" if amt else ""
                if k == "discount_over_limit":
                    title = f"Discount {amt_str}"
                    sub = f"{r['requested_by_name']} requested extra discount"
                elif k == "cancel_bill":
                    title = "Cancel bill"
                    sub = f"{r['requested_by_name']} requested to cancel bill"
                elif k == "return":
                    title = f"Return {amt_str}"
                    sub = f"{r['requested_by_name']} requested return"
                else:
                    title = "Price override"
                    sub = f"{r['requested_by_name']} requested price override"

                items.append({
                    "source": "approval_request",
                    "id": r["id"],
                    "kind": k,
                    "title": title,
                    "subtitle": sub,
                    "amount_paise": amt,
                    "requested_by": r["requested_by_name"],
                    "status": r["status"],
                    "created_at": r["created_at"].isoformat() if r["created_at"] else None,
                    "expires_at": r["expires_at"].isoformat() if r["expires_at"] else None,
                })

            if is_admin:
                # 2. Pending ops_actions (supplier orders, discounts)
                cur.execute(
                    """
                    SELECT id, action_type, detector_type, explanation, payload, created_at
                    FROM ops_actions
                    WHERE store_id = %s AND status = 'pending'
                    ORDER BY created_at DESC
                    LIMIT 10;
                    """,
                    (store_id,),
                )
                for oa in cur.fetchall():
                    action_label = (oa["action_type"] or "").replace("_", " ").title()
                    items.append({
                        "source": "ops_action",
                        "id": oa["id"],
                        "kind": oa["action_type"],
                        "title": f"Ops Suggestion: {action_label}",
                        "subtitle": oa["explanation"] or "",
                        "amount_paise": None,
                        "requested_by": "Assistant",
                        "status": "pending",
                        "created_at": oa["created_at"].isoformat() if oa["created_at"] else None,
                        "expires_at": None,
                    })

                # 3. Flagged bills needs_review
                cur.execute(
                    """
                    SELECT id, total_paise, review_reason, created_at, sold_at
                    FROM pos.pos_sales
                    WHERE store_id = %s AND needs_review = true
                    ORDER BY created_at DESC
                    LIMIT 10;
                    """,
                    (store_id,),
                )
                for fb in cur.fetchall():
                    short_code = fb["id"][-4:].upper()
                    items.append({
                        "source": "flagged_bill",
                        "id": fb["id"],
                        "kind": "flagged_bill",
                        "title": f"Flagged Bill #{short_code}",
                        "subtitle": fb["review_reason"] or "Bill flagged for review",
                        "amount_paise": fb["total_paise"],
                        "requested_by": "Counter",
                        "status": "pending",
                        "created_at": (fb.get("sold_at") or fb["created_at"]).isoformat(),
                        "expires_at": None,
                    })

    # Sort newest first
    items.sort(key=lambda x: x["created_at"] or "", reverse=True)
    pending_count = sum(1 for it in items if it.get("status") == "pending")

    return {"approvals": items, "pending_count": pending_count}


@router.post("/requests")
def create_approval_request(
    req: CreateApprovalRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Staff creates an approval request (Spec 11 §11)."""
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
                (appr_id, store_ctx.tenant_id, store_id, req.kind, store_ctx.user_id, name, req.amount_paise, json_dumps(req.payload), expires_at),
            )
            created = dict(cur.fetchone())

    return {"message": "Approval request created", "approval": created}


@router.get("/requests/{approval_id}")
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


@router.post("/requests/{approval_id}/decide")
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
        )

    return {"message": f"Request {req.decision}", "approval": updated}


def json_dumps(obj: Any) -> str:
    import json
    return json.dumps(obj)
