"""
Copilot Service Pipeline: Orchestration, Memory, Caching, Repair, and Logging.
Spec 14 §7:
1. Normalize question (cap 500 chars)
2. 60s in-process cache
3. Fast-path intent matching (rules)
4. AI Consent & Setup verification
5. Multi-turn conversation memory (last 4 turns)
6. LLM SQL Generation (generate_structured with 15s timeout)
7. AST Validation with 1-attempt repair loop
8. Isolated Execution with 1-attempt repair loop on EXEC_ERROR
9. Answer & Chart building with anti-hallucination number checking
10. Store-scoped conversation and message logging
"""

import hashlib
import time
import uuid
from typing import Any, Dict, List, Optional, Tuple
from backend.copilot.actions import try_match_action_intent
from backend.copilot.answer import build_answer
from backend.copilot.executor import (
    execute_copilot_query,
    is_copilot_configured,
    run_copilot_self_test,
)
from backend.copilot.intents import try_match_fast_path
from backend.copilot.metadata import get_view_friendly_names
from backend.copilot.prompt import (
    CopilotLLMOutput,
    render_copilot_system_prompt,
)
from backend.copilot.validator import (
    CopilotValidationError,
    validate_query,
)
from backend.core.db import transaction
from backend.engine.llm import generate_structured

CACHE_TTL_SECONDS = 60.0
_copilot_cache: Dict[str, Tuple[float, Dict[str, Any]]] = {}


def _clean_expired_cache():
    now = time.monotonic()
    expired = [k for k, (ts, _) in _copilot_cache.items() if now - ts > CACHE_TTL_SECONDS]
    for k in expired:
        _copilot_cache.pop(k, None)


def _load_conversation_memory(
    conversation_id: str,
    store_id: str,
    tenant_id: str,
) -> List[Dict[str, str]]:
    """Loads the last 4 turns from copilot_messages (user question + assistant SQL/cols)."""
    turns: List[Dict[str, str]] = []
    with transaction(tenant_id=tenant_id, store_id=store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT question, sql_executed, row_count, views_used
                FROM copilot_messages
                WHERE conversation_id = %s AND store_id = %s AND status = 'ok'
                ORDER BY created_at DESC
                LIMIT 4;
                """,
                (conversation_id, store_id),
            )
            rows = cur.fetchall()

    for r in reversed(rows):
        turns.append({"role": "user", "content": r["question"]})
        assistant_info = f"SQL: {r['sql_executed']} (Returned {r['row_count']} rows from {r['views_used']})"
        turns.append({"role": "assistant", "content": assistant_info})

    return turns


def _save_message_log(
    message_id: str,
    conversation_id: str,
    tenant_id: str,
    store_id: str,
    user_id: str,
    question: str,
    language: str,
    source: str,
    sql_generated: Optional[str],
    sql_executed: Optional[str],
    views_used: List[str],
    row_count: int,
    truncated: bool,
    duration_ms: int,
    llm_ms: int,
    status: str,
    error: Optional[str],
    repaired: bool,
    summary_rejected: bool,
    provider: Optional[str] = None,
    model: Optional[str] = None,
):
    """Persists conversation turn to copilot_messages (never storing raw result rows)."""
    with transaction(tenant_id=tenant_id, store_id=store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO copilot_messages (
                    id, conversation_id, tenant_id, store_id, user_id,
                    question, language, source, sql_generated, sql_executed,
                    views_used, row_count, truncated, duration_ms, llm_ms,
                    status, error, repaired, summary_rejected, provider, model,
                    created_at
                ) VALUES (
                    %s, %s, %s, %s, %s,
                    %s, %s, %s, %s, %s,
                    %s, %s, %s, %s, %s,
                    %s, %s, %s, %s, %s, %s,
                    now()
                );
                """,
                (
                    message_id, conversation_id, tenant_id, store_id, user_id,
                    question, language, source, sql_generated, sql_executed,
                    views_used, row_count, truncated, duration_ms, llm_ms,
                    status, error, repaired, summary_rejected, provider, model,
                ),
            )
            cur.execute(
                """
                UPDATE copilot_conversations
                SET last_at = now()
                WHERE id = %s AND store_id = %s;
                """,
                (conversation_id, store_id),
            )


def process_ask_question(
    question: str,
    store_id: str,
    tenant_id: str,
    user_id: str,
    role: str = "owner",
    conversation_id: Optional[str] = None,
    store_settings: Optional[Dict[str, Any]] = None,
    timezone_name: str = "Asia/Kolkata",
) -> Dict[str, Any]:
    """
    Main entry point for processing Ask CartPilot queries.
    """
    # 1. Normalize question
    clean_q = question.strip()[:500]
    settings = store_settings or {}
    staff_can_see_money = bool(settings.get("staff_can_see_money", False))
    can_see_money = role in ("owner", "manager") or staff_can_see_money

    # Ensure conversation exists
    is_new_conv = False
    if not conversation_id:
        conversation_id = f"conv_{uuid.uuid4().hex[:16]}"
        is_new_conv = True

    # 2. Check in-process cache
    _clean_expired_cache()
    cache_key = f"{store_id}:{role}:{clean_q.lower()}:{conversation_id}"
    if cache_key in _copilot_cache:
        ts, cached_resp = _copilot_cache[cache_key]
        if time.monotonic() - ts < CACHE_TTL_SECONDS:
            return cached_resp

    # Create conversation if new
    if is_new_conv:
        title = clean_q[:40] + ("..." if len(clean_q) > 40 else "")
        with transaction(tenant_id=tenant_id, store_id=store_id) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO copilot_conversations (id, tenant_id, store_id, user_id, title, created_at, last_at)
                    VALUES (%s, %s, %s, %s, %s, now(), now())
                    ON CONFLICT (id) DO NOTHING;
                    """,
                    (conversation_id, tenant_id, store_id, user_id, title),
                )

    message_id = f"msg_{uuid.uuid4().hex[:16]}"

    # 2.5 Action Intent Check (Price change proposal / approval with strict Owner RBAC)
    action_match = try_match_action_intent(
        question=clean_q,
        store_id=store_id,
        tenant_id=tenant_id,
        role=role,
        conversation_id=conversation_id,
        user_id=user_id,
    )
    if action_match:
        action_match["conversation_id"] = conversation_id
        action_match["message_id"] = message_id
        _save_message_log(
            message_id=message_id,
            conversation_id=conversation_id,
            tenant_id=tenant_id,
            store_id=store_id,
            user_id=user_id,
            question=clean_q,
            language=action_match["answer"].get("language", "en"),
            source="rules",
            sql_generated=action_match.get("how", {}).get("sql"),
            sql_executed=action_match.get("how", {}).get("sql"),
            views_used=action_match.get("how", {}).get("views_used", []),
            row_count=action_match.get("how", {}).get("row_count", 0),
            truncated=False,
            duration_ms=action_match.get("how", {}).get("duration_ms", 5),
            llm_ms=0,
            status="ok",
            error=None,
            repaired=False,
            summary_rejected=False,
        )
        return action_match

    # 3. Fast-path intent matching
    fast_path_result = try_match_fast_path(
        question=clean_q,
        store_id=store_id,
        tenant_id=tenant_id,
        role=role,
        staff_can_see_money=staff_can_see_money,
        timezone_name=timezone_name,
    )

    if fast_path_result:
        res_payload = {
            "conversation_id": conversation_id,
            "message_id": message_id,
            "answer": fast_path_result["answer"],
            "table": fast_path_result.get("table"),
            "chart": fast_path_result.get("chart"),
            "clarify": None,
            "how": fast_path_result["how"],
            "suggestions": fast_path_result.get("suggestions", []),
        }
        _save_message_log(
            message_id=message_id,
            conversation_id=conversation_id,
            tenant_id=tenant_id,
            store_id=store_id,
            user_id=user_id,
            question=clean_q,
            language=fast_path_result["answer"].get("language", "en"),
            source="rules",
            sql_generated=fast_path_result["how"].get("sql"),
            sql_executed=fast_path_result["how"].get("sql"),
            views_used=fast_path_result["how"].get("views_used", []),
            row_count=fast_path_result["how"].get("row_count", 0),
            truncated=False,
            duration_ms=fast_path_result["how"].get("duration_ms", 0),
            llm_ms=0,
            status="ok",
            error=None,
            repaired=False,
            summary_rejected=False,
        )
        _copilot_cache[cache_key] = (time.monotonic(), res_payload)
        return res_payload

    # 4. Check AI Enabled / Consent status
    ask_ai_enabled = bool(settings.get("ask_ai_enabled", False))
    if not ask_ai_enabled:
        return {
            "conversation_id": conversation_id,
            "message_id": message_id,
            "answer": {
                "text": "AI answers are not enabled for this shop yet. The store owner can enable them anytime from the prompt card below.",
                "big_value": None,
                "language": "en",
            },
            "clarify": None,
            "how": {
                "plan": "AI answers require owner consent to transmit queries to the AI provider.",
                "views_used": [],
                "row_count": 0,
                "truncated": False,
                "duration_ms": 0,
                "source": "rules",
            },
            "suggestions": ["Top selling items this week", "Who cancelled bills today?"],
            "ai_consent_required": True,
        }

    # Verify self-test status
    self_test = run_copilot_self_test()
    if self_test["status"] != "healthy":
        return {
            "conversation_id": conversation_id,
            "message_id": message_id,
            "answer": {
                "text": f"AI answers are currently switched off: setup check failed ({self_test.get('reason')}). Quick rule answers remain active.",
                "big_value": None,
                "language": "en",
            },
            "clarify": None,
            "how": {
                "plan": "System safety check failed.",
                "views_used": [],
                "row_count": 0,
                "truncated": False,
                "duration_ms": 0,
                "source": "rules",
            },
            "suggestions": ["Top selling items this week", "Sales today"],
        }

    # 5. Load memory turns
    memory_turns = _load_conversation_memory(conversation_id, store_id, tenant_id)

    # 6. Build prompt & Call LLM
    system_prompt = render_copilot_system_prompt(role=role, staff_can_see_money=staff_can_see_money)
    memory_context = ""
    if memory_turns:
        memory_lines = [f"{t['role'].capitalize()}: {t['content']}" for t in memory_turns]
        memory_context = "=== CONVERSATION HISTORY (LAST 4 TURNS) ===\n" + "\n".join(memory_lines) + "\n\n"

    user_query_prompt = f"{memory_context}Question from shop owner: {clean_q}\nGenerate the structured SQL response."

    llm_start = time.monotonic()
    try:
        llm_output: CopilotLLMOutput = generate_structured(
            prompt=user_query_prompt,
            schema=CopilotLLMOutput,
            system_prompt=system_prompt,
        )
    except Exception as e:
        llm_ms = int((time.monotonic() - llm_start) * 1000)
        _save_message_log(
            message_id=message_id,
            conversation_id=conversation_id,
            tenant_id=tenant_id,
            store_id=store_id,
            user_id=user_id,
            question=clean_q,
            language="en",
            source="ai",
            sql_generated=None,
            sql_executed=None,
            views_used=[],
            row_count=0,
            truncated=False,
            duration_ms=llm_ms,
            llm_ms=llm_ms,
            status="llm_error",
            error=str(e)[:200],
            repaired=False,
            summary_rejected=False,
        )
        return {
            "conversation_id": conversation_id,
            "message_id": message_id,
            "answer": {
                "text": "The AI service is temporarily unavailable. Please try asking again in a moment.",
                "language": "en",
            },
            "how": {"plan": "AI provider error.", "views_used": [], "row_count": 0, "truncated": False, "duration_ms": llm_ms, "source": "ai"},
            "suggestions": ["Sales today", "Top 10 items this week"],
        }

    llm_ms = int((time.monotonic() - llm_start) * 1000)

    # Check clarify
    if llm_output.clarify:
        _save_message_log(
            message_id=message_id,
            conversation_id=conversation_id,
            tenant_id=tenant_id,
            store_id=store_id,
            user_id=user_id,
            question=clean_q,
            language=llm_output.language,
            source="ai",
            sql_generated=None,
            sql_executed=None,
            views_used=[],
            row_count=0,
            truncated=False,
            duration_ms=llm_ms,
            llm_ms=llm_ms,
            status="clarify",
            error=None,
            repaired=False,
            summary_rejected=False,
        )
        return {
            "conversation_id": conversation_id,
            "message_id": message_id,
            "answer": {"text": llm_output.clarify, "language": llm_output.language},
            "clarify": {
                "question": llm_output.clarify,
                "options": llm_output.clarify_options or ["Top 10 items this week", "Sales today", "Supplier dues"],
            },
            "how": {"plan": llm_output.plan, "views_used": [], "row_count": 0, "truncated": False, "duration_ms": llm_ms, "source": "ai"},
            "suggestions": llm_output.clarify_options or ["Sales today", "Top 10 items this week"],
        }

    raw_sql = llm_output.sql or ""
    repaired = False

    # 7. Validation & 1-attempt repair
    validated = None
    validation_error = None
    try:
        validated = validate_query(raw_sql, role=role, staff_can_see_money=staff_can_see_money)
    except CopilotValidationError as ve:
        validation_error = ve.message

    if validation_error:
        # One repair attempt
        repair_prompt = (
            f"The SQL query you generated failed safety validation:\nError: {validation_error}\n"
            f"Original SQL:\n{raw_sql}\n\n"
            f"Fix the query to adhere strictly to the rules and output the corrected CopilotLLMOutput."
        )
        try:
            repaired_output: CopilotLLMOutput = generate_structured(
                prompt=repair_prompt,
                schema=CopilotLLMOutput,
                system_prompt=system_prompt,
            )
            raw_sql = repaired_output.sql or ""
            validated = validate_query(raw_sql, role=role, staff_can_see_money=staff_can_see_money)
            llm_output = repaired_output
            repaired = True
            validation_error = None
        except Exception:
            _save_message_log(
                message_id=message_id,
                conversation_id=conversation_id,
                tenant_id=tenant_id,
                store_id=store_id,
                user_id=user_id,
                question=clean_q,
                language=llm_output.language,
                source="ai",
                sql_generated=raw_sql,
                sql_executed=None,
                views_used=[],
                row_count=0,
                truncated=False,
                duration_ms=llm_ms,
                llm_ms=llm_ms,
                status="rejected",
                error=validation_error,
                repaired=True,
                summary_rejected=False,
            )
            friendly_err = "I couldn't build a safe query for that from your shop's data. Try asking about sales, items, stock, staff, or suppliers."
            return {
                "conversation_id": conversation_id,
                "message_id": message_id,
                "answer": {"text": friendly_err, "language": llm_output.language},
                "how": {
                    "plan": "Query rejected by AST validator.",
                    "views_used": [],
                    "row_count": 0,
                    "truncated": False,
                    "duration_ms": llm_ms,
                    "source": "ai",
                    "sql": raw_sql if role in ("owner", "manager") else None,
                },
                "suggestions": ["Sales today", "Top 10 items this week", "Items running low on stock"],
            }

    # 8. Execution & 1-attempt repair on EXEC_ERROR
    exec_result = execute_copilot_query(
        sql=validated.sql,
        store_id=store_id,
        tenant_id=tenant_id,
        tz_name=timezone_name,
    )

    if exec_result.error_code == "EXEC_ERROR":
        # One repair attempt with the trimmed DB error
        db_repair_prompt = (
            f"The SQL query resulted in a database error during execution:\nError: {exec_result.error}\n"
            f"Original SQL:\n{validated.sql}\n\n"
            f"Fix the query and return the corrected CopilotLLMOutput."
        )
        try:
            repaired_output: CopilotLLMOutput = generate_structured(
                prompt=db_repair_prompt,
                schema=CopilotLLMOutput,
                system_prompt=system_prompt,
            )
            raw_sql = repaired_output.sql or ""
            validated = validate_query(raw_sql, role=role, staff_can_see_money=staff_can_see_money)
            exec_result = execute_copilot_query(
                sql=validated.sql,
                store_id=store_id,
                tenant_id=tenant_id,
                tz_name=timezone_name,
            )
            llm_output = repaired_output
            repaired = True
        except Exception:
            pass

    if exec_result.error:
        _save_message_log(
            message_id=message_id,
            conversation_id=conversation_id,
            tenant_id=tenant_id,
            store_id=store_id,
            user_id=user_id,
            question=clean_q,
            language=llm_output.language,
            source="ai",
            sql_generated=raw_sql,
            sql_executed=validated.sql,
            views_used=validated.views_used,
            row_count=0,
            truncated=False,
            duration_ms=exec_result.duration_ms,
            llm_ms=llm_ms,
            status="exec_error" if exec_result.error_code == "EXEC_ERROR" else "timeout",
            error=exec_result.error,
            repaired=repaired,
            summary_rejected=False,
        )
        return {
            "conversation_id": conversation_id,
            "message_id": message_id,
            "answer": {
                "text": f"Error running query: {exec_result.error}",
                "language": llm_output.language,
            },
            "how": {
                "plan": llm_output.plan,
                "views_used": validated.views_used,
                "row_count": 0,
                "truncated": False,
                "duration_ms": exec_result.duration_ms,
                "source": "ai",
                "sql": validated.sql,
            },
            "suggestions": ["Sales today", "Top 10 items this week"],
        }

    # 8b. Names typed loosely ("desi tor daal") that found nothing: match them to the shop's real names
    name_note = None
    if not exec_result.error and exec_result.row_count == 0:
        from backend.copilot.fuzzy import rewrite_names
        fz = rewrite_names(validated.sql, store_id, tenant_id, timezone_name)
        if fz["action"] == "rewrite":
            try:
                fz_validated = validate_query(fz["sql"], role=role, staff_can_see_money=staff_can_see_money)
                fz_result = execute_copilot_query(
                    sql=fz_validated.sql, store_id=store_id, tenant_id=tenant_id, tz_name=timezone_name,
                )
                if not fz_result.error:
                    validated, exec_result = fz_validated, fz_result
                    name_note = "; ".join(f"'{real}' for '{typed}'" for typed, real in fz["replacements"])
            except CopilotValidationError:
                pass
        elif fz["action"] == "clarify":
            options = list(fz["options"])
            q_text = (
                f"Kaunsa '{fz['typed']}'?" if llm_output.language == "hi-latn"
                else f"Which one did you mean by '{fz['typed']}'?"
            )
            _save_message_log(
                message_id=message_id, conversation_id=conversation_id, tenant_id=tenant_id,
                store_id=store_id, user_id=user_id, question=clean_q, language=llm_output.language,
                source="ai", sql_generated=raw_sql, sql_executed=validated.sql,
                views_used=validated.views_used, row_count=0, truncated=False,
                duration_ms=exec_result.duration_ms, llm_ms=llm_ms, status="clarify", error=None,
                repaired=repaired, summary_rejected=False,
            )
            return {
                "conversation_id": conversation_id,
                "message_id": message_id,
                "answer": {"text": q_text, "language": llm_output.language},
                "table": None,
                "chart": None,
                # tapping an option re-asks the question with the real name
                "clarify": {
                    "question": q_text,
                    "options": options,
                    "rephrase": [clean_q.replace(fz["typed"], o) if fz["typed"] in clean_q else f"{clean_q} ({o})" for o in options],
                },
                "how": {"plan": llm_output.plan, "views_used": [], "row_count": 0, "truncated": False,
                        "duration_ms": exec_result.duration_ms + llm_ms, "source": "ai"},
                "suggestions": [],
            }

    # 9. Build Answer
    friendly_name_map = get_view_friendly_names()
    friendly_views = [friendly_name_map.get(v, v) for v in validated.views_used]

    built_ans = build_answer(
        question=clean_q,
        plan=llm_output.plan,
        rows=exec_result.rows,
        columns=exec_result.columns,
        views_used=validated.views_used,
        chart_hint=llm_output.chart,
        language=llm_output.language,
        can_see_money=can_see_money,
    )

    # 10. Log turn & Return
    _save_message_log(
        message_id=message_id,
        conversation_id=conversation_id,
        tenant_id=tenant_id,
        store_id=store_id,
        user_id=user_id,
        question=clean_q,
        language=llm_output.language,
        source="ai",
        sql_generated=raw_sql,
        sql_executed=validated.sql,
        views_used=validated.views_used,
        row_count=exec_result.row_count,
        truncated=exec_result.truncated,
        duration_ms=exec_result.duration_ms,
        llm_ms=llm_ms,
        status="ok",
        error=None,
        repaired=repaired,
        summary_rejected=built_ans.get("summary_rejected", False),
    )

    answer_obj = dict(built_ans["answer"])
    if name_note:
        answer_obj["note"] = f"Showing {name_note}"

    resp_payload = {
        "conversation_id": conversation_id,
        "message_id": message_id,
        "answer": answer_obj,
        "table": built_ans.get("table"),
        "chart": built_ans.get("chart"),
        "clarify": None,
        "how": {
            "plan": llm_output.plan,
            "views_used": friendly_views,
            "row_count": exec_result.row_count,
            "truncated": exec_result.truncated,
            "duration_ms": exec_result.duration_ms + llm_ms,
            "source": "ai",
            "sql": validated.sql,
        },
        "suggestions": built_ans.get("suggestions", []),
    }

    _copilot_cache[cache_key] = (time.monotonic(), resp_payload)
    return resp_payload
