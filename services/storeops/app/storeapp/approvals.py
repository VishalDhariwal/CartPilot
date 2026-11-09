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

    # 1. Fetch pending counter approvals from POS service
    from services.storeops.app.clients.pos_client import pos_client
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        pos_approvals = pos_client.get_pending_approvals(conn, store_id=store_id)
        for r in pos_approvals:
            if not is_admin and r.get("requested_by") != store_ctx.user_id:
                continue
            k = r["kind"]
            amt = r.get("amount_paise")
            amt_str = f"₹{amt//100:,}" if amt else ""
            if k == "discount_over_limit":
                title = f"Discount {amt_str}"
                sub = f"{r.get('requested_by_name') or 'Staff'} requested extra discount"
            elif k == "cancel_bill":
                title = "Cancel bill"
                sub = f"{r.get('requested_by_name') or 'Staff'} requested to cancel bill"
            elif k == "return":
                title = f"Return {amt_str}"
                sub = f"{r.get('requested_by_name') or 'Staff'} requested return"
            else:
                title = "Price override"
                sub = f"{r.get('requested_by_name') or 'Staff'} requested price override"

            created_val = r.get("created_at")
            if hasattr(created_val, "isoformat"):
                created_val = created_val.isoformat()
            expires_val = r.get("expires_at")
            if hasattr(expires_val, "isoformat"):
                expires_val = expires_val.isoformat()

            items.append({
                "source": "approval_request",
                "id": r["id"],
                "kind": k,
                "title": title,
                "subtitle": sub,
                "amount_paise": amt,
                "requested_by": r.get("requested_by_name"),
                "status": r.get("status"),
                "created_at": created_val,
                "expires_at": expires_val,
            })

        with conn.cursor() as cur:
            if is_admin:
                # 2. Pending ops_actions (supplier orders, discounts)
                cur.execute(
                    """
                    SELECT id, action_type, detector_type, explanation, payload, created_at
                    FROM storeops.ops_actions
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

                # 3. Flagged bills needs_review from pos.v_sales
                cur.execute(
                    """
                    SELECT id, total_paise, review_reason, created_at, sold_at
                    FROM pos.v_sales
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

                # 4. Low ratings (< 3 stars) requiring owner attention
                try:
                    cur.execute(
                        """
                        SELECT r.order_id, r.stars, r.tags, r.comment, r.created_at,
                               c.name as customer_name, o.created_at as order_created_at
                        FROM market.order_ratings r
                        LEFT JOIN identity.customers c ON c.id = r.customer_id
                        LEFT JOIN orders.orders o ON o.id = r.order_id
                        WHERE r.store_id = %s AND r.stars < 3 AND r.hidden = false
                        ORDER BY r.created_at DESC
                        LIMIT 5;
                        """,
                        (store_id,),
                    )
                    from cartpilot_common.ids import compute_order_display_id
                    for nr in cur.fetchall():
                        sc = compute_order_display_id(None, nr["order_id"], nr.get("order_created_at") or nr.get("created_at"))
                        cust = nr.get("customer_name") or "Customer"
                        stars_num = nr["stars"]
                        comment_text = nr.get("comment") or "Low rating submitted"
                        items.append({
                            "source": "negative_review",
                            "id": f"rev_{nr['order_id']}",
                            "kind": "negative_review",
                            "title": f"⚠️ {stars_num}★ Review · {sc}",
                            "subtitle": f"{cust}: \"{comment_text}\"",
                            "amount_paise": None,
                            "requested_by": cust,
                            "status": "pending",
                            "created_at": nr["created_at"].isoformat() if hasattr(nr["created_at"], "isoformat") else str(nr["created_at"]),
                            "meta": {
                                "order_id": nr["order_id"],
                                "stars": stars_num,
                                "tags": nr.get("tags") or [],
                            },
                        })
                except Exception as e:
                    print(f"Error fetching low ratings: {e}")

                # 5. Counter Returns & Refunds
                try:
                    cur.execute(
                        """
                        SELECT r.id, r.pos_sale_id, r.kind, r.reason, r.refund_paise, r.refund_mode, r.created_at
                        FROM pos.v_returns r
                        WHERE r.store_id = %s
                        ORDER BY r.created_at DESC
                        LIMIT 5;
                        """,
                        (store_id,),
                    )
                    for cr in cur.fetchall():
                        short_code = (cr.get("pos_sale_id") or cr["id"])[-4:].upper()
                        refund_mode_str = (cr.get("refund_mode") or "cash").upper()
                        items.append({
                            "source": "counter_refund",
                            "id": f"ref_{cr['id']}",
                            "kind": "refund",
                            "title": f"Refund #{short_code} ({refund_mode_str})",
                            "subtitle": cr.get("reason") or "Counter return refund",
                            "amount_paise": cr["refund_paise"],
                            "requested_by": "Counter",
                            "status": "pending",
                            "created_at": cr["created_at"].isoformat() if hasattr(cr["created_at"], "isoformat") else str(cr["created_at"]),
                            "meta": {
                                "return_id": cr["id"],
                                "pos_sale_id": cr.get("pos_sale_id"),
                                "refund_mode": cr.get("refund_mode"),
                            },
                        })
                except Exception as e:
                    print(f"Error fetching counter refunds: {e}")

                # 6. Online Cancelled / Refunded Orders
                try:
                    cur.execute(
                        """
                        SELECT o.id, o.total_paise, o.cancellation_reason, o.payment_status, o.updated_at, o.created_at,
                               c.name as customer_name
                        FROM orders.orders o
                        LEFT JOIN identity.customers c ON c.id = o.customer_id
                        WHERE o.store_id = %s AND (o.payment_status IN ('refund_pending', 'refunded') OR (o.status = 'CANCELLED' AND o.payment_status = 'paid'))
                        ORDER BY o.updated_at DESC
                        LIMIT 5;
                        """,
                        (store_id,),
                    )
                    from cartpilot_common.ids import compute_order_display_id
                    for oref in cur.fetchall():
                        sc = compute_order_display_id(None, oref["id"], oref.get("created_at"))
                        p_stat = "Refunded" if oref["payment_status"] == "refunded" else "Refund Pending"
                        items.append({
                            "source": "online_refund",
                            "id": f"oref_{oref['id']}",
                            "kind": "refund",
                            "title": f"Online {p_stat} · {sc}",
                            "subtitle": oref.get("cancellation_reason") or f"Order {sc} cancelled with online refund",
                            "amount_paise": oref["total_paise"],
                            "requested_by": oref.get("customer_name") or "Online Customer",
                            "status": "pending",
                            "created_at": oref["updated_at"].isoformat() if hasattr(oref["updated_at"], "isoformat") else str(oref["updated_at"]),
                            "meta": {
                                "order_id": oref["id"],
                                "payment_status": oref["payment_status"],
                            },
                        })
                except Exception:
                    pass

    # Sort newest first
    items.sort(key=lambda x: x["created_at"] or "", reverse=True)
    pending_count = sum(1 for it in items if it.get("status") == "pending")

    return {"items": items, "approvals": items, "pending_count": pending_count}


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
    from services.storeops.app.clients.pos_client import pos_client
    updated = pos_client.decide_approval(
        None,
        approval_id=approval_id,
        decision=req.decision,
        decided_by=store_ctx.user_id,
        decided_by_name=store_ctx.user_name,
        note=req.note,
    )
    if not updated:
        raise NotFoundError("Approval request not found or not in pending status")

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        actor = store_ctx.user_name or ("Owner" if store_ctx.role == "owner" else "Manager")
        action_name = "approval_approved" if req.decision == "approved" else "approval_rejected"
        log_activity(
            conn,
            store_ctx,
            action=action_name,
            summary=f"{actor} {req.decision} {updated.get('kind', 'approval')} request by {updated.get('requested_by_name', 'Staff')}",
            amount_paise=updated.get("amount_paise"),
            entity_type="approval_request",
            entity_id=approval_id,
        )

    return {"message": f"Request {req.decision}", "approval": updated}


def json_dumps(obj: Any) -> str:
    import json
    return json.dumps(obj)
