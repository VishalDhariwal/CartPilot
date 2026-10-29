"""
Ask CartPilot pipeline.

1. Normalize the question, short in-process cache.
2. Consent + setup checks (no keyword rules: every question goes to the model).
3. Context: shop calendar, the last few turns (question, plan, answer, SQL) and the shop's real names
   that match the question (grounding.py).
4. The model thinks, then writes one SELECT (prompt.py).
5. Up to 3 attempts: AST validation errors, database errors, and "no rows while filtering on names"
   go back to the model with the full context and what went wrong.
6. Loosely typed names that still find nothing are matched to real names (fuzzy.py) or asked back.
7. The answer is written from the rows in the user's language and checked against the data (answer.py).
8. Every turn is logged per store (rows are never stored).
"""

import os
import re
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

from backend.engine.llm import generate_structured
from cartpilot_common.db import transaction

from .actions import try_match_action_intent
from .answer import build_answer
from .executor import execute_copilot_query, run_copilot_self_test
from .fuzzy import rewrite_names
from .grounding import ground_question, mentions_names
from .intents import try_match_fast_path
from .metadata import get_view_friendly_names
from .prompt import CopilotLLMOutput, render_copilot_system_prompt, render_user_prompt
from .validator import CopilotValidationError, ValidatedQuery, validate_query

CACHE_TTL_SECONDS = 60.0
MAX_ATTEMPTS = 2
_copilot_cache: Dict[str, Tuple[float, Dict[str, Any]]] = {}


def _clean_expired_cache() -> None:
    now = time.monotonic()
    for k in [k for k, (ts, _) in _copilot_cache.items() if now - ts > CACHE_TTL_SECONDS]:
        _copilot_cache.pop(k, None)


def _load_conversation_memory(conversation_id: str, store_id: str, tenant_id: str) -> List[Dict[str, Any]]:
    """Last 4 answered turns of this conversation, oldest first."""
    with transaction(tenant_id=tenant_id, store_id=store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT question, sql_executed, row_count, answer_text
                FROM copilot_messages
                WHERE conversation_id = %s AND store_id = %s AND status IN ('ok', 'clarify')
                ORDER BY created_at DESC
                LIMIT 4;
                """,
                (conversation_id, store_id),
            )
            rows = cur.fetchall()
    return list(reversed(rows))


def _memory_block(turns: List[Dict[str, Any]]) -> str:
    if not turns:
        return ""
    lines = ["=== EARLIER IN THIS CHAT (oldest first) ==="]
    for t in turns:
        lines.append(f"Owner asked: {t['question']}")
        if t.get("answer_text"):
            lines.append(f"  Answer shown: {str(t['answer_text'])[:300]}")
        if t.get("sql_executed"):
            lines.append(f"  SQL used: {t['sql_executed']}")
    return "\n".join(lines) + "\n"


def _calendar_block(timezone_name: str, role: str, can_see_money: bool) -> str:
    try:
        tz = ZoneInfo(timezone_name)
    except Exception:
        tz = ZoneInfo("Asia/Kolkata")
    now = datetime.now(timezone.utc).astimezone(tz)
    today = now.date()
    week_start = today - timedelta(days=today.weekday())
    month_start = today.replace(day=1)
    last_month_end = month_start - timedelta(days=1)
    return (
        "=== SHOP CALENDAR ===\n"
        f"Now: {now.strftime('%A %d %B %Y, %H:%M')} ({timezone_name}). current_date in SQL = {today.isoformat()}.\n"
        f"Yesterday: {(today - timedelta(days=1)).isoformat()}. This week: {week_start.isoformat()} to today. "
        f"Last week: {(week_start - timedelta(days=7)).isoformat()} to {(week_start - timedelta(days=1)).isoformat()}.\n"
        f"This month: {month_start.isoformat()} to today. Last month: {last_month_end.replace(day=1).isoformat()} "
        f"to {last_month_end.isoformat()}.\n"
        f"The shop is open about 07:00-22:30, so today's numbers are only up to now.\n"
        f"Viewer role: {role}; can see money: {'yes' if can_see_money else 'no'}.\n"
    )


def _save_message_log(
    message_id: str, conversation_id: str, tenant_id: str, store_id: str, user_id: str, question: str,
    language: str, source: str, sql_generated: Optional[str], sql_executed: Optional[str], views_used: List[str],
    row_count: int, truncated: bool, duration_ms: int, llm_ms: int, status: str, error: Optional[str],
    repaired: bool, summary_rejected: bool, provider: Optional[str] = None, model: Optional[str] = None,
) -> None:
    """Persists the turn to copilot_messages (never storing result rows)."""
    try:
        with transaction(tenant_id=tenant_id, store_id=store_id) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO copilot_messages (
                        id, conversation_id, tenant_id, store_id, user_id,
                        question, language, source, sql_generated, sql_executed,
                        views_used, row_count, truncated, duration_ms, llm_ms,
                        status, error, repaired, summary_rejected, provider, model, created_at
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
                              %s, %s, %s, %s, %s, %s, now());
                    """,
                    (
                        message_id, conversation_id, tenant_id, store_id, user_id,
                        question, language, source, sql_generated, sql_executed,
                        views_used, row_count, truncated, duration_ms, llm_ms,
                        status, (error or "")[:500] or None, repaired, summary_rejected, provider, model,
                    ),
                )
                cur.execute(
                    "UPDATE copilot_conversations SET last_at = now() WHERE id = %s AND store_id = %s;",
                    (conversation_id, store_id),
                )
    except Exception as e:  # logging must never break an answer
        print(f"[copilot] could not save message log: {e}")


def _simple_reply(conversation_id: str, message_id: str, text: str, plan: str, language: str = "en",
                  suggestions: Optional[List[str]] = None, duration_ms: int = 0, sql: Optional[str] = None,
                  error: Optional[str] = None, **extra: Any) -> Dict[str, Any]:
    how: Dict[str, Any] = {"plan": plan, "views_used": [], "row_count": 0, "truncated": False,
                           "duration_ms": duration_ms, "source": "ai"}
    if sql:
        how["sql"] = sql
    if error:
        how["error"] = error
    return {
        "conversation_id": conversation_id,
        "message_id": message_id,
        "answer": {"text": text, "big_value": None, "language": language},
        "table": None,
        "chart": None,
        "clarify": None,
        "how": how,
        "suggestions": suggestions or ["Sales today", "Top 10 items this week", "Items running low on stock"],
        **extra,
    }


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
    started = time.monotonic()
    clean_q = " ".join(question.split())[:500]
    settings = store_settings or {}
    staff_can_see_money = bool(settings.get("staff_can_see_money", False))
    can_see_money = role in ("owner", "manager") or staff_can_see_money
    can_see_sql = role in ("owner", "manager")

    is_new_conv = not conversation_id
    conversation_id = conversation_id or f"conv_{uuid.uuid4().hex[:16]}"

    _clean_expired_cache()
    cache_key = f"{store_id}:{role}:{clean_q.lower()}:{conversation_id}"
    hit = _copilot_cache.get(cache_key)
    if hit and time.monotonic() - hit[0] < CACHE_TTL_SECONDS:
        return hit[1]

    message_id = f"msg_{uuid.uuid4().hex[:16]}"

    # 0a. Action Intent Check: Price change proposals and owner approval execution (strictly RBAC enforced)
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
        if is_new_conv:
            title = clean_q[:40] + ("..." if len(clean_q) > 40 else "")
            with transaction(tenant_id=tenant_id, store_id=store_id) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        INSERT INTO copilot_conversations (id, tenant_id, store_id, user_id, title, created_at, last_at)
                        VALUES (%s, %s, %s, %s, %s, now(), now()) ON CONFLICT (id) DO NOTHING;
                        """,
                        (conversation_id, tenant_id, store_id, user_id, title),
                    )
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
            duration_ms=action_match.get("how", {}).get("duration_ms", int((time.monotonic() - started) * 1000)),
            llm_ms=0,
            status="ok",
            error=None,
            repaired=False,
            summary_rejected=False,
            provider="copilot_action",
            model="rbac_owner_action",
        )
        return action_match

    # 0b. Instant Fast-Path & Chitchat Check (< 2ms, zero external AI calls, zero SQL for greetings)
    fast_match = try_match_fast_path(
        question=clean_q,
        store_id=store_id,
        tenant_id=tenant_id,
        role=role,
        staff_can_see_money=staff_can_see_money,
        timezone_name=timezone_name,
    )
    if fast_match:
        fast_match["conversation_id"] = conversation_id
        fast_match["message_id"] = message_id
        if is_new_conv:
            title = clean_q[:40] + ("..." if len(clean_q) > 40 else "")
            with transaction(tenant_id=tenant_id, store_id=store_id) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        INSERT INTO copilot_conversations (id, tenant_id, store_id, user_id, title, created_at, last_at)
                        VALUES (%s, %s, %s, %s, %s, now(), now()) ON CONFLICT (id) DO NOTHING;
                        """,
                        (conversation_id, tenant_id, store_id, user_id, title),
                    )
        _save_message_log(
            message_id=message_id,
            conversation_id=conversation_id,
            tenant_id=tenant_id,
            store_id=store_id,
            user_id=user_id,
            question=clean_q,
            language=fast_match["answer"].get("language", "en"),
            source=fast_match.get("how", {}).get("source", "rules"),
            sql_generated=fast_match.get("how", {}).get("sql"),
            sql_executed=fast_match.get("how", {}).get("sql"),
            views_used=fast_match.get("how", {}).get("views_used", []),
            row_count=fast_match.get("how", {}).get("row_count", 0),
            truncated=False,
            duration_ms=fast_match.get("how", {}).get("duration_ms", int((time.monotonic() - started) * 1000)),
            llm_ms=0,
            status="ok",
            error=None,
            repaired=False,
            summary_rejected=False,
            provider="fast_path",
            model="rules",
        )
        _copilot_cache[cache_key] = (time.monotonic(), fast_match)
        return fast_match

    if not settings.get("ask_ai_enabled", False):
        return _simple_reply(
            conversation_id, message_id,
            "Ask CartPilot is switched off for this shop. The owner can switch it on from the card below.",
            "AI answers need the owner's consent before questions are sent to the AI provider.",
            ai_consent_required=True,
        )

    self_test = run_copilot_self_test()
    if self_test["status"] != "healthy":
        return _simple_reply(
            conversation_id, message_id,
            "Ask CartPilot is paused because its safety check failed. Please tell the shop admin.",
            "Database safety check failed.",
            error=self_test.get("reason") if can_see_sql else None,
        )

    if is_new_conv:
        title = clean_q[:40] + ("..." if len(clean_q) > 40 else "")
        with transaction(tenant_id=tenant_id, store_id=store_id) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO copilot_conversations (id, tenant_id, store_id, user_id, title, created_at, last_at)
                    VALUES (%s, %s, %s, %s, %s, now(), now()) ON CONFLICT (id) DO NOTHING;
                    """,
                    (conversation_id, tenant_id, store_id, user_id, title),
                )

    # ---- context
    memory = [] if is_new_conv else _load_conversation_memory(conversation_id, store_id, tenant_id)
    grounding_q = clean_q + " " + " ".join(t["question"] for t in memory[-2:])  # follow-ups keep earlier names
    try:
        grounding = ground_question(grounding_q, store_id, tenant_id, timezone_name)
        grounding_block = grounding["prompt"]
    except Exception as e:
        print(f"[copilot] grounding failed: {e}")
        grounding_block = ""
    system_prompt = render_copilot_system_prompt(role=role, staff_can_see_money=staff_can_see_money)
    calendar_block = _calendar_block(timezone_name, role, can_see_money)
    memory_block = _memory_block(memory)

    def log(**kw: Any) -> None:
        base = dict(
            message_id=message_id, conversation_id=conversation_id, tenant_id=tenant_id, store_id=store_id,
            user_id=user_id, question=clean_q, language="en", source="ai", sql_generated=None, sql_executed=None,
            views_used=[], row_count=0, truncated=False, duration_ms=int((time.monotonic() - started) * 1000),
            llm_ms=llm_ms, status="ok", error=None, repaired=attempt > 1, summary_rejected=False,
            provider=os.getenv("LLM_PROVIDER", "ollama"),
            model=os.getenv("OLLAMA_MODEL", "gemma3") if os.getenv("LLM_PROVIDER", "ollama") == "ollama" else None,
        )
        base.update(kw)
        _save_message_log(**base)

    # ---- generate, check, run (with feedback loop)
    feedback: Optional[str] = None
    llm_ms = 0
    attempt = 0
    out: Optional[CopilotLLMOutput] = None
    validated: Optional[ValidatedQuery] = None
    exec_result = None
    last_error: Optional[str] = None
    fuzzy_tried = False
    empty_retry_done = False
    name_note: Optional[str] = None

    while attempt < MAX_ATTEMPTS:
        attempt += 1
        prompt = render_user_prompt(clean_q, calendar_block, grounding_block, memory_block, feedback)
        t0 = time.monotonic()
        try:
            out = generate_structured(prompt=prompt, schema=CopilotLLMOutput, system_prompt=system_prompt)
        except Exception as e:
            llm_ms += int((time.monotonic() - t0) * 1000)
            log(status="llm_error", error=str(e))
            return _simple_reply(
                conversation_id, message_id,
                "The AI service did not respond. Please ask again in a moment.",
                "AI provider error.", duration_ms=llm_ms, error=str(e)[:200] if can_see_sql else None,
            )
        llm_ms += int((time.monotonic() - t0) * 1000)

        chat_reply = getattr(out, "chat_reply", None)
        if chat_reply and (not out.sql or not out.sql.strip()):
            log(status="chat", language=out.language, source="ai_chat")
            reply = _simple_reply(
                conversation_id, message_id,
                chat_reply, out.plan, out.language,
                suggestions=out.follow_ups or [
                    "Kitna becha aaj?", "Konsa item kam hai?", "Supplier ka kitna baki hai?"
                ],
                duration_ms=llm_ms,
            )
            return reply

        if out.clarify and not out.sql:
            log(status="clarify", language=out.language)
            options = [o for o in (out.clarify_options or []) if isinstance(o, str) and o.strip()][:4]
            reply = _simple_reply(conversation_id, message_id, out.clarify, out.plan, out.language,
                                  suggestions=options, duration_ms=llm_ms)
            reply["clarify"] = {"question": out.clarify, "options": options}
            return reply

        # Rescue if model placed SQL into plan
        if (not out.sql or not out.sql.strip()) and out.plan and "SELECT" in out.plan.upper():
            out.sql = out.plan.strip()
            out.plan = f"Looked up information for '{clean_q}'."

        try:
            validated = validate_query(out.sql or "", role=role, staff_can_see_money=staff_can_see_money)
        except CopilotValidationError as ve:
            last_error = f"validation: {ve.message}"
            feedback = f"SQL:\n{out.sql}\nProblem: it was rejected by the safety checker: {ve.message}"
            continue

        # Intercept dummy literal queries with no views (e.g. SELECT 'hii' AS response_text)
        if not validated.views_used:
            chat_text = out.plan
            match = re.search(r"SELECT\s+['\"](.*?)['\"]", out.sql or "", re.IGNORECASE)
            if match:
                val = match.group(1).strip()
                if len(val) > 1 and val.lower() != "select":
                    chat_text = val
            if not chat_text or "SELECT" in chat_text.upper():
                chat_text = "Namaste! Main aapka CartPilot Assistant hoon. Dukan ki sales, stock ya orders ke baare mein poochiye."
            log(status="chat", language=out.language, source="ai_chat")
            return _simple_reply(
                conversation_id, message_id,
                chat_text, "Conversational chat.", out.language,
                suggestions=out.follow_ups or [
                    "Kitna becha aaj?", "Konsa item kam hai?", "Supplier ka kitna baki hai?"
                ],
                duration_ms=llm_ms,
            )

        exec_result = execute_copilot_query(sql=validated.sql, store_id=store_id, tenant_id=tenant_id, tz_name=timezone_name)
        if exec_result.error:
            last_error = f"{exec_result.error_code}: {exec_result.error}"
            if exec_result.error_code == "TIMEOUT":
                feedback = f"SQL:\n{validated.sql}\nProblem: it took longer than 3 seconds. Make it simpler (fewer joins/subqueries, narrower dates)."
            else:
                feedback = f"SQL:\n{validated.sql}\nProblem: the database returned an error: {exec_result.error}"
            continue

        if exec_result.row_count == 0 and mentions_names(validated.sql):
            if not fuzzy_tried:
                fuzzy_tried = True
                fz = rewrite_names(validated.sql, store_id, tenant_id, timezone_name)
                if fz["action"] == "rewrite":
                    try:
                        fz_valid = validate_query(fz["sql"], role=role, staff_can_see_money=staff_can_see_money)
                        fz_res = execute_copilot_query(sql=fz_valid.sql, store_id=store_id, tenant_id=tenant_id, tz_name=timezone_name)
                        if not fz_res.error and fz_res.row_count > 0:
                            validated, exec_result = fz_valid, fz_res
                            name_note = "Showing " + "; ".join(f"'{real}' for '{typed}'" for typed, real in fz["replacements"])
                            break
                    except CopilotValidationError:
                        pass
                elif fz["action"] == "clarify":
                    options = list(fz["options"])
                    hi = out.language in ("hi-latn", "hi")
                    q_text = f"Kaunsa '{fz['typed']}'?" if hi else f"Which one did you mean by '{fz['typed']}'?"
                    log(status="clarify", language=out.language, sql_generated=out.sql, sql_executed=validated.sql,
                        views_used=validated.views_used)
                    reply = _simple_reply(conversation_id, message_id, q_text, out.plan, out.language,
                                          suggestions=[], duration_ms=llm_ms)
                    reply["clarify"] = {
                        "question": q_text,
                        "options": options,
                        "rephrase": [
                            clean_q.replace(fz["typed"], o) if fz["typed"] in clean_q else f"{clean_q} ({o})"
                            for o in options
                        ],
                    }
                    return reply
        break

    if not out or not validated or exec_result is None or exec_result.error:
        log(status="rejected" if last_error and last_error.startswith("validation") else "exec_error",
            language=out.language if out else "en", sql_generated=out.sql if out else None,
            sql_executed=validated.sql if validated else None, error=last_error)
        hi = bool(out and out.language in ("hi-latn", "hi"))
        return _simple_reply(
            conversation_id, message_id,
            ("Ye sawaal main shop ke data se nahi nikaal paaya. Thoda alag tareeke se poochh ke dekhiye."
             if hi else "I couldn't work that out from your shop's data. Try asking it a little differently."),
            out.plan if out else "Could not build a query.",
            out.language if out else "en",
            suggestions=(out.follow_ups[:3] if out and out.follow_ups else None),
            duration_ms=int((time.monotonic() - started) * 1000),
            sql=(validated.sql if validated else (out.sql if out else None)) if can_see_sql else None,
            error=last_error if can_see_sql else None,
        )

    built = build_answer(
        question=clean_q,
        plan=out.plan,
        rows=exec_result.rows,
        columns=exec_result.columns,
        views_used=validated.views_used,
        chart_hint=out.chart,
        language=out.language,
        can_see_money=can_see_money,
        column_specs=out.columns,
        follow_ups=out.follow_ups,
        truncated=exec_result.truncated,
    )

    log(language=out.language, sql_generated=out.sql, sql_executed=validated.sql, views_used=validated.views_used,
        row_count=exec_result.row_count, truncated=exec_result.truncated,
        summary_rejected=built.get("summary_rejected", False))

    answer_obj = dict(built["answer"])
    if name_note:
        answer_obj["note"] = name_note
    elif exec_result.truncated:
        answer_obj["note"] = "Showing the first 200 rows."

    friendly = get_view_friendly_names()
    resp = {
        "conversation_id": conversation_id,
        "message_id": message_id,
        "answer": answer_obj,
        "table": built.get("table"),
        "chart": built.get("chart"),
        "clarify": None,
        "how": {
            "plan": out.plan,
            "views_used": [friendly.get(v, v) for v in validated.views_used],
            "row_count": exec_result.row_count,
            "truncated": exec_result.truncated,
            "duration_ms": int((time.monotonic() - started) * 1000),
            "source": "ai",
            "sql": validated.sql if can_see_sql else None,
        },
        "suggestions": built.get("suggestions", []),
    }
    _copilot_cache[cache_key] = (time.monotonic(), resp)
    return resp
