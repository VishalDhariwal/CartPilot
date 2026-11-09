from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel, Field

from cartpilot_common.activity import emit as log_activity
from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction
from cartpilot_common.errors import NotFoundError
from services.orders.app.config import OUTBOX_SCHEMA

router = APIRouter(prefix="/api/stores/{store_id}/issues", tags=["Store Issues"])


class UpdateIssueRequest(BaseModel):
    status: str = Field(..., pattern=r"^(open|in_progress|resolved|closed)$")
    resolution: Optional[str] = Field(None, pattern=r"^(replaced|delivered_missing|apology|not_valid|other)$")
    store_note: Optional[str] = Field(None, max_length=1000)


@router.get("")
def list_store_issues(
    store_id: str = Path(...),
    status: Optional[str] = Query(None, description="open, in_progress, resolved, closed"),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Returns problem reports filed by customers on orders (Spec 13 §4).
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            status_clause = "AND oi.status = %s" if status else "AND oi.status IN ('open', 'in_progress')"
            params: List[Any] = [store_id]
            if status:
                params.append(status)

            cur.execute(
                f"""
                SELECT oi.*, c.name AS customer_name, c.phone AS customer_phone,
                       o.id AS order_full_id, s.slug AS store_slug, s.name AS store_name
                FROM orders.order_issues oi
                JOIN orders.orders o ON o.id = oi.order_id
                JOIN identity.customers c ON c.id = oi.customer_id
                LEFT JOIN identity.stores s ON s.id = oi.store_id
                WHERE oi.store_id = %s {status_clause}
                ORDER BY oi.created_at DESC;
                """,
                tuple(params),
            )
            rows = [dict(r) for r in cur.fetchall()]

            from services.orders.app.service import compute_order_display_id
            for r in rows:
                store_info = r.get("store_name") or r.get("store_slug")
                r["short_code"] = compute_order_display_id(store_info, r["order_full_id"], r.get("created_at"))
                if r.get("created_at"):
                    r["created_at"] = r["created_at"].isoformat()
                if r.get("updated_at"):
                    r["updated_at"] = r["updated_at"].isoformat()
                if r.get("resolved_at"):
                    r["resolved_at"] = r["resolved_at"].isoformat()

                if r.get("item_ids"):
                    cur.execute(
                        """
                        SELECT oi.id, p.name AS product_name, oi.qty, oi.pack_label, oi.unit_price_paise
                        FROM orders.order_items oi
                        LEFT JOIN catalog.v_items p ON p.id = oi.product_id
                        WHERE oi.id = ANY(%s);
                        """,
                        (r["item_ids"],),
                    )
                    r["affected_items"] = [dict(it) for it in cur.fetchall()]
                else:
                    r["affected_items"] = []

            cur.execute("SELECT COUNT(*) AS count FROM orders.order_issues WHERE store_id = %s AND status = 'open';", (store_id,))
            cnt_row = cur.fetchone()
            open_count = (cnt_row["count"] if cnt_row else 0) or 0

    return {"issues": rows, "open_count": open_count}


@router.post("/{issue_id}")
@router.patch("/{issue_id}")
def update_store_issue(
    req: UpdateIssueRequest,
    store_id: str = Path(...),
    issue_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Updates or resolves an order problem report (Spec 13 §4).
    Staff may only set 'in_progress'; owner/manager can resolve/close.
    """
    if store_ctx.role == "staff" and req.status not in ("in_progress", "open"):
        raise HTTPException(status_code=403, detail="Staff can only mark issues as In Progress. Resolution requires owner or manager.")

    now = datetime.now(timezone.utc)
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT oi.*, c.name AS customer_name
                FROM orders.order_issues oi
                JOIN identity.customers c ON c.id = oi.customer_id
                WHERE oi.id = %s AND oi.store_id = %s;
                """,
                (issue_id, store_id),
            )
            issue = cur.fetchone()
            if not issue:
                raise NotFoundError("Issue not found")

            is_resolving = req.status in ("resolved", "closed")
            resolved_at = now if is_resolving else None
            resolved_by = store_ctx.user_id if is_resolving else None

            cur.execute(
                """
                UPDATE orders.order_issues
                SET status = %s, resolution = %s, store_note = %s,
                    resolved_at = COALESCE(resolved_at, %s),
                    resolved_by = COALESCE(resolved_by, %s),
                    updated_at = now()
                WHERE id = %s RETURNING *;
                """,
                (
                    req.status,
                    req.resolution if is_resolving else None,
                    req.store_note.strip() if req.store_note else None,
                    resolved_at,
                    resolved_by,
                    issue_id,
                ),
            )
            updated = dict(cur.fetchone())

            actor = store_ctx.user_name or "Store"
            log_activity(
                conn,
                store_ctx,
                action="issue_update",
                summary=f"{actor} updated issue #{issue_id[-4:].upper()} to {req.status}" + (f" ({req.resolution})" if req.resolution else ""),
                entity_type="order_issue",
                entity_id=issue_id,
                schema=OUTBOX_SCHEMA,
            )

    return {"message": "Issue updated", "issue": updated}
