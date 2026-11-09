"""
Copilot API Routes: Ask CartPilot Endpoints.
Spec 14 §8:
Mounted under /api/stores/{store_id}/ask
Endpoints:
- POST   /                            Ask a question
- GET    /conversations               List last 20 conversations
- GET    /conversations/{id}          Fetch messages of a conversation
- DELETE /conversations/{id}          Soft delete a conversation
- POST   /messages/{id}/feedback      User feedback (thumbs up/down)
- GET    /schema                      Role-filtered schema overview for "What can I ask?"
- GET    /status                      AI enablement status and self-test health
- POST   /consent                     Toggle owner AI consent (owner only)
"""

from collections import defaultdict
import time
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Path, Query, status
from pydantic import BaseModel, Field

from .auth import StoreContext, require_store_access
from .executor import is_copilot_configured, run_copilot_self_test
from .metadata import get_schema_overview
from .service import process_ask_question
from cartpilot_common.engine.llm import (
    is_ollama_available,
    get_active_provider,
    get_active_model,
    get_available_providers,
)
import os
from cartpilot_common.db import transaction
from cartpilot_common.errors import ForbiddenError, NotFoundError

router = APIRouter(prefix="/api/stores/{store_id}/ask", tags=["Ask CartPilot"])


class SlidingWindowLimiter:
    def __init__(self):
        self._history = defaultdict(list)

    def check_and_record(self, key: str, limit: int, window_seconds: int) -> tuple[bool, int]:
        now = time.time()
        cutoff = now - window_seconds
        valid = [t for t in self._history[key] if t > cutoff]
        self._history[key] = valid
        if len(valid) >= limit:
            retry_after = int(valid[0] - cutoff)
            return False, max(1, retry_after)
        self._history[key].append(now)
        return True, 0


_ask_limiter = SlidingWindowLimiter()


class AskQuestionRequest(BaseModel):
    question: Optional[str] = None
    q: Optional[str] = None
    conversation_id: Optional[str] = None

    def get_query(self) -> str:
        text = (self.question or self.q or "").strip()
        if not text:
            raise ValueError("question or q must be provided")
        return text


class FeedbackRequest(BaseModel):
    helpful: bool
    note: Optional[str] = None


class ConsentRequest(BaseModel):
    enabled: bool


class ApprovePriceChangeRequest(BaseModel):
    product_id: str
    new_price_paise: int
    conversation_id: Optional[str] = None


class ApprovePurchaseOrderRequest(BaseModel):
    supplier_id: str
    items: List[Dict[str, Any]]
    notes: Optional[str] = None
    conversation_id: Optional[str] = None


@router.post("", summary="Ask a question about the store")
def ask_question_endpoint(
    req: AskQuestionRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Submits a natural language or Hinglish question to Ask CartPilot.
    Enforces per-user (30/hr) and per-store (300/day) rate limits.
    """
    try:
        query_text = req.get_query()
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))

    # Rate limits: 30 per user per hour, 300 per store per day
    user_key = f"copilot:user:{store_ctx.user_id}"
    ok_user, retry_user = _ask_limiter.check_and_record(user_key, limit=30, window_seconds=3600)
    if not ok_user:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"You've asked a lot today; try again in {retry_user // 60 + 1} minutes.",
        )

    store_key = f"copilot:store:{store_id}"
    ok_store, retry_store = _ask_limiter.check_and_record(store_key, limit=300, window_seconds=86400)
    if not ok_store:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Store question limit reached for today. Try again tomorrow.",
        )

    settings = store_ctx.store.get("settings") or {}
    timezone_name = store_ctx.store.get("timezone") or "Asia/Kolkata"

    result = process_ask_question(
        question=query_text,
        store_id=store_id,
        tenant_id=store_ctx.tenant_id,
        user_id=store_ctx.user_id,
        role=store_ctx.role,
        conversation_id=req.conversation_id,
        store_settings=settings,
        timezone_name=timezone_name,
    )
    # Save the answer, table, chart and suggestions so the chat history preserves them when reopened
    try:
        ans = (result or {}).get("answer") or {}
        text = ans.get("text") or ans.get("big_value")
        table = (result or {}).get("table")
        chart = (result or {}).get("chart")
        suggs = (result or {}).get("suggestions")
        if result.get("message_id"):
            with transaction(tenant_id=store_ctx.tenant_id, store_id=store_id) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        UPDATE copilot_messages
                        SET answer_text = COALESCE(%s, answer_text),
                            table_data = COALESCE(%s, table_data),
                            chart_data = COALESCE(%s, chart_data),
                            suggestions = COALESCE(%s, suggestions)
                        WHERE id = %s AND store_id = %s;
                        """,
                        (
                            str(text)[:1000] if text else None,
                            json.dumps(table) if table else None,
                            json.dumps(chart) if chart else None,
                            json.dumps(suggs) if suggs else None,
                            result["message_id"],
                            store_id,
                        ),
                    )
    except Exception as e:
        print(f"[copilot] error updating message log: {e}")
    return result


@router.get("/conversations", summary="List recent conversations")
def list_conversations(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Returns the last 20 non-deleted conversations that have messages for the current user and store."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT c.id, c.title, c.created_at, c.last_at
                FROM copilot_conversations c
                WHERE c.store_id = %s AND c.user_id = %s AND c.deleted_at IS NULL
                  AND EXISTS (SELECT 1 FROM copilot_messages m WHERE m.conversation_id = c.id)
                ORDER BY c.last_at DESC
                LIMIT 20;
                """,
                (store_id, store_ctx.user_id),
            )
            rows = cur.fetchall()

    return [
        {
            "id": r["id"],
            "title": r["title"],
            "created_at": r["created_at"].isoformat() if r["created_at"] else None,
            "last_at": r["last_at"].isoformat() if r["last_at"] else None,
        }
        for r in rows
    ]


@router.delete("/conversations", summary="Clear all conversations")
def clear_all_conversations(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Soft deletes all conversations for the current user and store."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE copilot_conversations
                SET deleted_at = now()
                WHERE store_id = %s AND user_id = %s AND deleted_at IS NULL;
                """,
                (store_id, store_ctx.user_id),
            )
    return {"ok": True}


@router.get("/conversations/{conversation_id}", summary="Get conversation messages")
def get_conversation_messages(
    conversation_id: str = Path(...),
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Fetches the message history for a specific conversation."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, question, language, source, row_count, truncated,
                       duration_ms, status, error, helpful, feedback_note,
                       sql_executed, answer_text, table_data, chart_data, suggestions, created_at
                FROM copilot_messages
                WHERE conversation_id = %s AND store_id = %s
                ORDER BY created_at ASC;
                """,
                (conversation_id, store_id),
            )
            rows = cur.fetchall()

    can_see_sql = store_ctx.role in ("owner", "manager")

    return [
        {
            "id": r["id"],
            "question": r["question"],
            "language": r["language"],
            "source": r["source"],
            "row_count": r["row_count"],
            "answer_text": r.get("answer_text"),
            "table": r.get("table_data"),
            "chart": r.get("chart_data"),
            "suggestions": r.get("suggestions") or [],
            "duration_ms": r["duration_ms"],
            "status": r["status"],
            "error": r["error"],
            "helpful": r["helpful"],
            "feedback_note": r["feedback_note"],
            "sql": r["sql_executed"] if can_see_sql else None,
            "created_at": r["created_at"].isoformat() if r["created_at"] else None,
        }
        for r in rows
    ]


@router.delete("/conversations/{conversation_id}", summary="Delete conversation")
def delete_conversation(
    conversation_id: str = Path(...),
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Soft deletes a conversation owned by the current user."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE copilot_conversations
                SET deleted_at = now()
                WHERE id = %s AND store_id = %s AND user_id = %s;
                """,
                (conversation_id, store_id, store_ctx.user_id),
            )
    return {"ok": True}


@router.post("/messages/{message_id}/feedback", summary="Submit answer feedback")
def submit_message_feedback(
    req: FeedbackRequest,
    message_id: str = Path(...),
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Records helpful / unhelpful feedback and optional note for a response."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE copilot_messages
                SET helpful = %s, feedback_note = %s
                WHERE id = %s AND store_id = %s;
                """,
                (req.helpful, req.note, message_id, store_id),
            )
    return {"ok": True}


@router.get("/schema", summary="Get role-filtered schema overview")
def get_schema_for_ui(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Returns role-filtered schema overview powering 'What can I ask?' side panel.
    """
    settings = store_ctx.store.get("settings") or {}
    staff_can_see_money = bool(settings.get("staff_can_see_money", False))
    return get_schema_overview(role=store_ctx.role, staff_can_see_money=staff_can_see_money)


@router.get("/status", summary="Get Copilot AI status and consent")
def get_copilot_status(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Returns AI status, self-test health, and whether the owner has enabled AI answers."""
    settings = store_ctx.store.get("settings") or {}
    owner_consent = bool(settings.get("ask_ai_enabled", False))
    staff_can_see_money = bool(settings.get("staff_can_see_money", False))
    can_see_money = store_ctx.role in ("owner", "manager") or staff_can_see_money

    self_test = run_copilot_self_test()
    configured = is_copilot_configured()

    return {
        "configured": configured,
        "ai_enabled": owner_consent and self_test["ai_enabled"],
        "owner_consent": owner_consent,
        "self_test_status": self_test["status"],
        "reason": self_test.get("reason"),
        "role": store_ctx.role,
        "can_see_money": can_see_money,
        "is_owner": store_ctx.role == "owner",
        "provider": get_active_provider(),
        "model": get_active_model(),
        "available_providers": get_available_providers(),
        "ollama_available": is_ollama_available(),
    }


@router.post("/consent", summary="Toggle owner AI consent")
def toggle_copilot_consent(
    req: ConsentRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner"})),
):
    """Allows the store owner to enable or disable AI Text-to-SQL for their store."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_id) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT auth.set_store_ai_consent(%s, %s);", (store_id, req.enabled))
    return {"ok": True, "ask_ai_enabled": req.enabled}


@router.post("/actions/approve-price-change", summary="Approve and execute product price change (Owner only)")
def approve_price_change_endpoint(
    req: ApprovePriceChangeRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner"})),
):
    """
    Applies an owner-approved price update for a stock item.
    Enforces strict RBAC: only users with role='owner' can execute this.
    """
    from .actions import execute_price_update, _pending_actions
    try:
        res = execute_price_update(
            store_id=store_id,
            tenant_id=store_ctx.tenant_id,
            product_id=req.product_id,
            new_price_paise=req.new_price_paise,
            actor_user_id=store_ctx.user_id,
            actor_name=getattr(store_ctx, "user_name", None) or "Store Owner",
            role=store_ctx.role,
        )
        if req.conversation_id:
            _pending_actions.pop(req.conversation_id, None)
        return res
    except (ForbiddenError, NotFoundError) as fe:
        raise HTTPException(status_code=403 if isinstance(fe, ForbiddenError) else 404, detail=str(fe))
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to update price: {str(e)}")


@router.post("/actions/approve-purchase-order", summary="Approve and execute purchase order creation (Owner/Manager only)")
def approve_purchase_order_endpoint(
    req: ApprovePurchaseOrderRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Applies an owner- or manager-approved purchase order creation.
    Enforces strict RBAC: only users with role='owner' or 'manager' can execute this.
    """
    from .actions import execute_po_creation, _pending_actions
    try:
        res = execute_po_creation(
            store_id=store_id,
            tenant_id=store_ctx.tenant_id,
            supplier_id=req.supplier_id,
            items=req.items,
            notes=req.notes,
            actor_user_id=store_ctx.user_id,
            actor_name=getattr(store_ctx, "user_name", None) or "Store Admin",
            role=store_ctx.role,
        )
        if req.conversation_id:
            _pending_actions.pop(req.conversation_id, None)
        return res
    except ForbiddenError as fe:
        raise HTTPException(status_code=403, detail=str(fe))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to create purchase order: {str(e)}")

