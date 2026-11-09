from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel, Field

from cartpilot_common.activity import log_activity
from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction
from cartpilot_common.errors import ConflictError, NotFoundError, PlatformError

router = APIRouter(prefix="/api/stores/{store_id}", tags=["Store Issues & Ratings"])


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class ReplyRatingRequest(BaseModel):
    reply: str = Field(..., min_length=1, max_length=300)


class UpdateIssueRequest(BaseModel):
    status: str = Field(..., pattern=r"^(open|in_progress|resolved|closed)$")
    resolution: Optional[str] = Field(None, pattern=r"^(replaced|delivered_missing|apology|not_valid|other)$")
    store_note: Optional[str] = Field(None, max_length=1000)


# ---------------------------------------------------------------------------
# Ratings
# ---------------------------------------------------------------------------

@router.get("/ratings")
def list_store_ratings(
    store_id: str = Path(...),
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=100),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Returns store ratings and reviews with order codes and customer contact (Spec 13 §3).
    """
    offset = (page - 1) * limit
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT r.order_id, r.stars, r.tags, r.comment, r.store_reply, r.store_replied_at,
                       r.hidden, r.created_at, r.updated_at,
                       c.name AS customer_name, c.phone AS customer_phone,
                       o.id AS order_full_id
                FROM order_ratings r
                JOIN orders o ON o.id = r.order_id
                JOIN customers c ON c.id = r.customer_id
                WHERE r.store_id = %s
                ORDER BY r.created_at DESC
                LIMIT %s OFFSET %s;
                """,
                (store_id, limit, offset),
            )
            rows = [dict(row) for row in cur.fetchall()]

            cur.execute("SELECT COUNT(*) AS count FROM order_ratings WHERE store_id = %s;", (store_id,))
            cnt_row = cur.fetchone()
            total = (cnt_row["count"] if cnt_row else 0) or 0

            import re, zlib
            raw_prefix = (store_ctx.store or {}).get("name") or (store_ctx.store or {}).get("slug") or "ord"
            words = re.sub(r'[^a-zA-Z0-9]', ' ', str(raw_prefix)).split()
            store_prefix = "".join(w[0] for w in words).lower()[:4] if len(words) >= 2 else (words[0][:3].lower() if words else "ord")

            for r in rows:
                num = (zlib.crc32(r['order_full_id'].encode()) % 900000000) + 100000000
                r["short_code"] = f"{store_prefix}_{num}"
                if r.get("created_at"):
                    r["created_at"] = r["created_at"].isoformat()
                if r.get("updated_at"):
                    r["updated_at"] = r["updated_at"].isoformat()
                if r.get("store_replied_at"):
                    r["store_replied_at"] = r["store_replied_at"].isoformat()

    return {"ratings": rows, "total": total, "page": page, "limit": limit}


@router.post("/ratings/{order_id}/reply")
def reply_to_rating(
    req: ReplyRatingRequest,
    store_id: str = Path(...),
    order_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Store owner/manager replies to a customer review (Spec 13 §3).
    """
    now = datetime.now(timezone.utc)
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT r.order_id, r.stars, c.name AS customer_name
                FROM order_ratings r
                JOIN customers c ON c.id = r.customer_id
                WHERE r.order_id = %s AND r.store_id = %s;
                """,
                (order_id, store_id),
            )
            rating = cur.fetchone()
            if not rating:
                raise NotFoundError("Rating not found")

            cur.execute(
                """
                UPDATE order_ratings
                SET store_reply = %s, store_replied_at = %s, updated_at = now()
                WHERE order_id = %s;
                """,
                (req.reply.strip(), now, order_id),
            )

            actor = store_ctx.user_name or "Store"
            log_activity(
                conn,
                store_ctx,
                action="rating_reply",
                summary=f"{actor} replied to review on order #{order_id[-4:].upper()}",
                entity_type="order_rating",
                entity_id=order_id,
            )

    return {"message": "Reply saved", "store_reply": req.reply.strip(), "store_replied_at": now.isoformat()}


# ---------------------------------------------------------------------------
# Issues
# ---------------------------------------------------------------------------

@router.get("/issues")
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
                       o.id AS order_full_id
                FROM order_issues oi
                JOIN orders o ON o.id = oi.order_id
                JOIN customers c ON c.id = oi.customer_id
                WHERE oi.store_id = %s {status_clause}
                ORDER BY oi.created_at DESC;
                """,
                tuple(params),
            )
            rows = [dict(r) for r in cur.fetchall()]

            # Also fetch order items for each issue
            import re, zlib
            raw_prefix = (store_ctx.store or {}).get("name") or (store_ctx.store or {}).get("slug") or "ord"
            words = re.sub(r'[^a-zA-Z0-9]', ' ', str(raw_prefix)).split()
            store_prefix = "".join(w[0] for w in words).lower()[:4] if len(words) >= 2 else (words[0][:3].lower() if words else "ord")

            for r in rows:
                num = (zlib.crc32(r['order_full_id'].encode()) % 900000000) + 100000000
                r["short_code"] = f"{store_prefix}_{num}"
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
                        FROM order_items oi
                        JOIN products p ON p.id = oi.product_id
                        WHERE oi.id = ANY(%s);
                        """,
                        (r["item_ids"],),
                    )
                    r["affected_items"] = [dict(it) for it in cur.fetchall()]
                else:
                    r["affected_items"] = []

            # Count open issues
            cur.execute("SELECT COUNT(*) AS count FROM order_issues WHERE store_id = %s AND status = 'open';", (store_id,))
            cnt_row = cur.fetchone()
            open_count = (cnt_row["count"] if cnt_row else 0) or 0

    return {"issues": rows, "open_count": open_count}


@router.post("/issues/{issue_id}")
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
                FROM order_issues oi
                JOIN customers c ON c.id = oi.customer_id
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
                UPDATE order_issues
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
            )

    return {"message": "Issue updated", "issue": updated}
