"""
Ask CartPilot pipeline.

Agentic Architecture:
1. Normalize the question, short in-process cache.
2. Consent + setup checks.
3. Interactive Action Check: Owner price changes and approval workflow.
4. Step 1 (Intent & Schema Discovery): System prompt + User question -> LLM decides if generic/chitchat
   or identifies needed database views.
   - If generic: LLM returns friendly chat_reply directly.
5. Step 2 (Schema Tool): Tool fetches exact column definitions, types, and descriptions for ONLY requested views.
6. Step 3 & 4 (SQL Generation & Verification with 3 Tries Retry Loop):
   - LLM generates SQL constrained to retrieved schema.
   - AST / Safety validation: If invalid, error fed back to LLM for retry.
   - PostgreSQL Execution: If database returns error (syntax, missing col), error fed back to LLM for retry.
7. Build structured answer with table, chart hints, and KPI summary.
8. Turn logged in copilot_messages.
"""

import json
import os
import re
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo
from pydantic import BaseModel, Field

from cartpilot_common.engine.llm import generate_structured, get_active_provider, get_active_model
from cartpilot_common.db import transaction

from .actions import try_match_action_intent
from .answer import build_answer
from .executor import execute_copilot_query, run_copilot_self_test
from .fuzzy import rewrite_names
from .grounding import ground_question, mentions_names
from .metadata import get_allowed_schema, get_schema_overview, get_view_friendly_names
from .prompt import ColumnSpec, ChartHint
from .validator import CopilotValidationError, ValidatedQuery, validate_query

MAX_ATTEMPTS = 3


class Step1IntentOrSchema(BaseModel):
    is_generic: bool = Field(
        description="True if user is greeting, thanking, asking who you are, or general conversational chat. False if asking about store sales, items, stock, bills, expenses, suppliers, orders, or any business data."
    )
    chat_reply: Optional[str] = Field(
        default=None,
        description="Friendly conversational response if is_generic is True. Must be None if asking for store data."
    )
    needed_views: List[str] = Field(
        default_factory=list,
        description="List of exact copilot views needed to answer the question, e.g. ['copilot.online_orders'] or ['copilot.daily_sales', 'copilot.expenses']."
    )
    language: str = Field(default="en", description="'en', 'hi-latn' (Hinglish), or 'hi' (Hindi)")


class Step2SQLOutput(BaseModel):
    reasoning: str = Field(default="", description="Brief calculation and date filter logic")
    sql: str = Field(description="PostgreSQL SELECT query using ONLY the columns from the retrieved schema")
    plan: str = Field(description="One short human sentence explaining what was queried in plain business language for the store owner (NEVER put SQL code, numbered query steps, or table names)")
    columns: List[ColumnSpec] = Field(default_factory=list, description="Output column specifications in SELECT order")
    chart: ChartHint = Field(default_factory=ChartHint)
    follow_ups: List[str] = Field(default_factory=list, description="2-3 short follow up questions")
    language: str = Field(default="en")


def _clean_human_plan(plan: Optional[str], question: str) -> str:
    """Ensure plan shown to merchants is human-friendly and free of developer/SQL pseudocode."""
    if not plan or not plan.strip():
        return f"Looked up records for: {question}."
    p = plan.strip()
    has_numbered_steps = bool(re.search(r"^\s*1[\.\)]\s+", p) or re.search(r"\n\s*2[\.\)]\s+", p))
    has_sql_leak = any(k in p.lower() for k in ("copilot.", "select ", "where ", "group by", "order by", "is_active", "limit ", "view to"))
    if has_numbered_steps or has_sql_leak:
        matches = list(re.finditer(r"\bto\s+(find|retrieve|look\s*up|identify|show)\s+([^,\.\(\)\n]+)", p, flags=re.IGNORECASE))
        if matches:
            best_match = matches[-1]
            q_words = set(re.findall(r"\w+", question.lower())) - {"what", "which", "who", "how", "many", "the", "is", "are", "in", "of", "for", "to"}
            for m in matches:
                target_words = set(re.findall(r"\w+", m.group(2).lower()))
                if len(q_words & target_words) >= 1:
                    best_match = m
                    break
            verb = best_match.group(1).lower()
            verb_map = {"find": "Found", "retrieve": "Retrieved", "look up": "Looked up", "identify": "Identified", "show": "Looked up"}
            past_verb = verb_map.get(verb, "Looked up")
            target = best_match.group(2).strip()
            target = re.sub(r"\s+(?:where|with)\s+[a-z_]+\s*=.*$", "", target, flags=re.IGNORECASE).strip()
            return f"{past_verb} {target}."
        return f"Looked up information to answer: \"{question}\"."
    return p


def tool_get_exact_schema(view_names: List[str], role: str = "owner", staff_can_see_money: bool = True) -> str:
    """Tool: Returns exact column names, types, descriptions, and formulas for the requested views."""
    allowed = get_allowed_schema(role, staff_can_see_money)

    if not view_names:
        view_names = ["copilot.daily_sales", "copilot.items"]

    schema_parts = []
    for vname in view_names:
        clean_vname = vname if vname.startswith("copilot.") else f"copilot.{vname}"
        if clean_vname in allowed:
            meta = allowed[clean_vname]
            col_lines = []
            for c in meta["columns"]:
                desc = c.get("description", "")
                unit_str = f" [{c['unit']}]" if c.get("unit") else ""
                col_lines.append(f"    - {c['name']} ({c['type']}{unit_str}): {desc}")
            schema_parts.append(
                f"• View `{clean_vname}` ({meta.get('friendly_name', '')}):\n"
                f"  Description: {meta.get('description', '')}\n"
                f"  Columns:\n" + "\n".join(col_lines)
            )

    if not schema_parts:
        return tool_get_exact_schema(["copilot.daily_sales", "copilot.items"], role, staff_can_see_money)
    return "\n\n".join(schema_parts)


def _load_conversation_memory(conversation_id: str, store_id: str, tenant_id: str) -> List[Dict[str, Any]]:
    """Last 4 answered turns of this conversation, oldest first."""
    with transaction(tenant_id=tenant_id, store_id=store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT question, sql_executed, row_count, answer_text
                FROM copilot.copilot_messages
                WHERE conversation_id = %s AND store_id = %s AND status IN ('ok', 'clarify')
                ORDER BY created_at DESC
                LIMIT 4;
                """,
                (conversation_id, store_id),
            )
            rows = cur.fetchall()
    return list(reversed(rows))


def _is_follow_up_query(clean_q: str, has_memory: bool) -> bool:
    if not has_memory:
        return False
    q_lower = clean_q.strip().lower()

    # 1. Direct follow-up prefixes
    follow_up_prefixes = (
        "and ", "aur ", "what about ", "how about ", "also ", "bhi ", "phir ",
        "uska ", "uski ", "uske ", "iska ", "iski ", "iske ", "unka ", "unki ",
    )
    if any(q_lower.startswith(p) for p in follow_up_prefixes):
        return True

    # 2. Strong follow-up pronouns standing in for an antecedent
    tokens = set(re.findall(r"\w+", q_lower))
    pronoun_tokens = {
        "it", "its", "them", "their", "theirs", "same",
        "iska", "iski", "iske", "uska", "uski", "uske", "unka", "unki",
        "wahi", "usme", "isme"
    }
    if bool(tokens & pronoun_tokens):
        # Exclude questions that define their own independent domain entity
        independent_subjects = {
            "cashier", "cashiers", "expense", "expenses", "supplier", "suppliers",
            "batch", "batches", "expiry", "expire", "ratings", "reviews",
            "closing", "closings"
        }
        if not bool(tokens & independent_subjects):
            return True

    return False


def _memory_block(turns: List[Dict[str, Any]], is_follow_up: bool) -> str:
    if not turns or not is_follow_up:
        return ""
    lines = ["=== PREVIOUS CONTEXT (The user is asking a follow-up question) ==="]
    for t in turns[-2:]:
        lines.append(f"Owner previously asked: {t['question']}")
        if t.get("answer_text"):
            lines.append(f"Previous answer summary: {str(t['answer_text'])[:200]}")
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
    answer_text: Optional[str] = None,
    table_data: Optional[dict] = None,
    chart_data: Optional[dict] = None,
    suggestions: Optional[list] = None,
) -> None:
    """Persists the turn to copilot.copilot_messages."""
    try:
        with transaction(tenant_id=tenant_id, store_id=store_id) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO copilot.copilot_messages (
                        id, conversation_id, tenant_id, store_id, user_id,
                        question, language, source, sql_generated, sql_executed,
                        views_used, row_count, truncated, duration_ms, llm_ms,
                        status, error, repaired, summary_rejected, provider, model, created_at, answer_text,
                        table_data, chart_data, suggestions
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
                              %s, %s, %s, %s, %s, %s, now(), %s, %s, %s, %s);
                    """,
                    (
                        message_id, conversation_id, tenant_id, store_id, user_id,
                        question, language, source, sql_generated, sql_executed,
                        views_used, row_count, truncated, duration_ms, llm_ms,
                        status, (error or "")[:500] or None, repaired, summary_rejected, provider, model,
                        (answer_text or "")[:1000] or None,
                        json.dumps(table_data) if table_data else None,
                        json.dumps(chart_data) if chart_data else None,
                        json.dumps(suggestions) if suggestions else None,
                    ),
                )
                cur.execute(
                    "UPDATE copilot.copilot_conversations SET last_at = now() WHERE id = %s AND store_id = %s;",
                    (conversation_id, store_id),
                )
    except Exception as e:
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

    message_id = f"msg_{uuid.uuid4().hex[:16]}"

    # 1. Action Intent Check: Price change proposals and owner approval execution (strictly RBAC enforced)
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
                        INSERT INTO copilot.copilot_conversations (id, tenant_id, store_id, user_id, title, created_at, last_at)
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
            answer_text=action_match["answer"].get("text"),
            table_data=action_match.get("table"),
            chart_data=action_match.get("chart"),
            suggestions=action_match.get("suggestions"),
        )
        return action_match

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
                    INSERT INTO copilot.copilot_conversations (id, tenant_id, store_id, user_id, title, created_at, last_at)
                    VALUES (%s, %s, %s, %s, %s, now(), now()) ON CONFLICT (id) DO NOTHING;
                    """,
                    (conversation_id, tenant_id, store_id, user_id, title),
                )

    # ---- context & shop grounding
    memory = [] if is_new_conv else _load_conversation_memory(conversation_id, store_id, tenant_id)
    is_follow_up = _is_follow_up_query(clean_q, bool(memory))
    if is_follow_up and memory:
        grounding_q = f"{memory[-1]['question']} {clean_q}"
        step1_user_query = f"Earlier context: Owner previously asked: '{memory[-1]['question']}'\nUser Question: {clean_q}"
    else:
        grounding_q = clean_q
        step1_user_query = clean_q

    try:
        grounding = ground_question(grounding_q, store_id, tenant_id, timezone_name)
        grounding_block = grounding["prompt"]
    except Exception as e:
        print(f"[copilot] grounding failed: {e}")
        grounding_block = ""
    calendar_block = _calendar_block(timezone_name, role, can_see_money)
    memory_block = _memory_block(memory, is_follow_up)

    llm_ms = 0

    def log(**kw: Any) -> None:
        base = dict(
            message_id=message_id, conversation_id=conversation_id, tenant_id=tenant_id, store_id=store_id,
            user_id=user_id, question=clean_q, language="en", source="ai", sql_generated=None, sql_executed=None,
            views_used=[], row_count=0, truncated=False, duration_ms=int((time.monotonic() - started) * 1000),
            llm_ms=llm_ms, status="ok", error=None, repaired=False, summary_rejected=False,
            provider=get_active_provider(),
            model=get_active_model(),
            answer_text=None,
        )
        base.update(kw)
        _save_message_log(**base)

    # ─── STEP 1: Intent & Schema Discovery (LLM) ─────────────────────────────
    views_overview = get_schema_overview(role, staff_can_see_money)
    views_catalog_lines = [f"- `{v['view_name']}` ({v['friendly_name']}): {v['description']}" for v in views_overview]
    views_catalog_text = "\n".join(views_catalog_lines)

    step1_system_prompt = f"""You are CartPilot Copilot, an AI assistant for a Kirana grocery store.
Available database views for store data:
{views_catalog_text}

CLASSIFICATION RULES:
- If the user query is a pure greeting, hello, thank you, or casual small-talk (e.g., 'hello', 'hi', 'how are you', 'who are you', 'thanks'):
  Set `is_generic = True`, provide a helpful conversational `chat_reply`, and set `needed_views = []`.
- If the user query asks about ANY store operations or data (orders, sales, revenue, profit, items, stock, milk, bills, expenses, suppliers, ratings, expiry):
  Set `is_generic = False`, `chat_reply = null`, and list the 1 to 3 exact views needed in `needed_views`.
  * For online customer orders, latest order, pending orders -> ['copilot.online_orders']
  * For counter bills, POS bills, cashier bills -> ['copilot.counter_bills']
  * For sales revenue, daily sales, business summary, profit & sales -> ['copilot.daily_sales'] (or combine with ['copilot.expenses'] if expenses mentioned)
  * For products, stock, dead stock, milk, atta, inventory, prices, cost, margins -> ['copilot.items']
  * For item-level bill details or product profit -> ['copilot.counter_bill_lines']
  * For expenses, rent, electricity, tea, staff pay -> ['copilot.expenses']
  * For supplier balances, dues, ledgers -> ['copilot.suppliers']
  * For purchase orders, buying stock, supplier items -> ['copilot.suppliers', 'copilot.items']
  * For stock received, GRN, inward -> ['copilot.goods_received']
  * For expiring items, batch expiry -> ['copilot.expiring_batches']
  * For cash register closings, cash short -> ['copilot.cash_closings']
  * For customer reviews, ratings -> ['copilot.ratings']
"""

    t_s1 = time.monotonic()
    try:
        step1_res: Step1IntentOrSchema = generate_structured(
            prompt=step1_user_query,
            schema=Step1IntentOrSchema,
            system_prompt=step1_system_prompt,
        )
    except Exception as e:
        llm_ms = int((time.monotonic() - t_s1) * 1000)
        log(status="llm_error", error=str(e), llm_ms=llm_ms)
        return _simple_reply(
            conversation_id, message_id,
            "The AI service did not respond. Please ask again in a moment.",
            "AI provider error.", duration_ms=llm_ms, error=str(e)[:200] if can_see_sql else None,
        )

    s1_ms = int((time.monotonic() - t_s1) * 1000)
    llm_ms = s1_ms

    # Guardrail: If query mentions core store entities or needed_views is populated, it is strictly NOT generic
    store_keywords = {
        "order", "orders", "sale", "sales", "bill", "bills", "item", "items", "stock",
        "price", "prices", "expense", "expenses", "profit", "supplier", "suppliers",
        "customer", "customers", "baki", "becha", "bikri", "maal", "dukan", "kharcha",
        "atta", "oil", "milk", "doodh", "chawal", "daal", "cost", "revenue", "mrp",
        "expiry", "expire", "expiring", "batch", "batches", "cashier", "cashiers",
        "compare", "comparison", "void", "voided", "cancelled", "cancel"
    }
    q_tokens = set(re.findall(r"\w+", clean_q.lower()))
    has_store_keywords = bool(q_tokens & store_keywords)

    if has_store_keywords or step1_res.needed_views:
        step1_res.is_generic = False

    # Handle Generic Chat
    if step1_res.is_generic and not has_store_keywords and not step1_res.needed_views and step1_res.chat_reply:
        log(status="ok", language=step1_res.language, source="ai", llm_ms=llm_ms, answer_text=step1_res.chat_reply)
        suggestions = [
            "Sales today",
            "Top 10 items this week",
            "Items running low on stock",
        ] if step1_res.language == "en" else [
            "Kitna becha aaj?",
            "Konsa item kam hai?",
            "Supplier ka kitna baki hai?",
        ]
        return _simple_reply(
            conversation_id, message_id,
            step1_res.chat_reply,
            "Conversational chat.",
            language=step1_res.language,
            suggestions=suggestions,
            duration_ms=llm_ms,
        )

    # ─── STEP 2: Schema Tool Execution ───────────────────────────────────────
    needed_views = list(step1_res.needed_views or [])
    if any(k in q_tokens for k in ("expiry", "expire", "expiring", "batch", "batches")) and "copilot.expiring_batches" not in needed_views:
        needed_views.append("copilot.expiring_batches")
    if any(k in q_tokens for k in ("compare", "vs", "versus")) and "copilot.daily_sales" not in needed_views:
        needed_views.append("copilot.daily_sales")
    if any(k in q_tokens for k in ("cashier", "cashiers")) and "copilot.counter_bills" not in needed_views:
        needed_views.append("copilot.counter_bills")
    if any(k in q_tokens for k in ("purchase", "po", "supplier", "suppliers", "distributor", "distributors")) and any(k in q_tokens for k in ("milk", "doodh", "atta", "oil", "item", "items", "stock", "order", "buy")):
        if "copilot.suppliers" not in needed_views:
            needed_views.append("copilot.suppliers")
        if "copilot.items" not in needed_views:
            needed_views.append("copilot.items")

    if not needed_views:
        if "order" in q_tokens or "orders" in q_tokens:
            needed_views = ["copilot.online_orders"]
        elif "bill" in q_tokens or "bills" in q_tokens:
            needed_views = ["copilot.counter_bills"]
        elif "expense" in q_tokens or "expenses" in q_tokens or "kharcha" in q_tokens:
            needed_views = ["copilot.expenses"]
        elif "supplier" in q_tokens or "suppliers" in q_tokens or "baki" in q_tokens:
            needed_views = ["copilot.suppliers"]
        elif any(k in q_tokens for k in ("expiry", "expire", "expiring", "batch", "batches")):
            needed_views = ["copilot.expiring_batches"]
        elif any(k in q_tokens for k in ("item", "items", "stock", "product", "products", "milk", "atta", "oil", "cost")):
            needed_views = ["copilot.items"]
        else:
            needed_views = ["copilot.daily_sales", "copilot.items"]

    exact_schema_doc = tool_get_exact_schema(needed_views, role, staff_can_see_money)

    # ─── STEP 3 & 4: 3-Tries SQL Generation, AST Validation & PostgreSQL Exec ─
    max_tries = 3
    attempt = 0
    feedback: Optional[str] = None
    sql_out: Optional[Step2SQLOutput] = None
    validated: Optional[ValidatedQuery] = None
    exec_result = None
    last_error: Optional[str] = None
    fuzzy_tried = False
    name_note: Optional[str] = None

    while attempt < max_tries:
        attempt += 1
        step2_system_prompt = f"""You are CartPilot Copilot. Generate a valid PostgreSQL SELECT query to answer the shopkeeper's question.
You MUST ONLY use the views and columns provided below by your schema tool:

{exact_schema_doc}

Strict Rules:
1. Valid PostgreSQL SELECT only:
   - Explicitly list column names (NEVER use SELECT *).
   - NEVER query tables or columns outside of the retrieved schema.
   - For text search on product/item names, use ILIKE '%term%'.

2. Date Handling:
   - Use current_date for today.
   - For 'yesterday' or 'kal', use `sale_date = current_date - 1`.
   - For 'this week' / 'is hafte', use `>= date_trunc('week', current_date)`.
   - For 'this month' / 'is mahine', use `>= date_trunc('month', current_date)`.
   - For 'pichle 30 din' or 'last 30 days', use `>= current_date - interval '30 days'`.

3. Period Comparisons (e.g. this week vs last week, today vs yesterday):
   - To compare two periods in a single row, you MUST use conditional aggregation with `FILTER (WHERE ...)`:
     `SELECT round(coalesce(sum(total_sales_rupees) FILTER (WHERE sale_date >= date_trunc('week', current_date)), 0), 2) AS this_week_sales, round(coalesce(sum(total_sales_rupees) FILTER (WHERE sale_date >= date_trunc('week', current_date) - interval '7 days' AND sale_date < date_trunc('week', current_date)), 0), 2) AS last_week_sales FROM copilot.daily_sales WHERE sale_date >= date_trunc('week', current_date) - interval '7 days';`
   - NEVER filter `WHERE sale_date BETWEEN ...` for one period without FILTER on both sum columns!

4. Expiring Batches:
   - When asked about batches expiring in the next N days (e.g. 15 days, 30 days, this week):
     You MUST filter on `days_to_expiry`: e.g. `WHERE days_to_expiry BETWEEN 0 AND 15 ORDER BY expiry_date ASC`
     NEVER select all batches without the days_to_expiry filter!

5. Online Orders & Status:
   - For open/pending orders, use: `WHERE status IN ('New', 'Packing', 'Ready')` (or check status in question).
   - DO NOT select auxiliary expressions (like `CURRENT_DATE - INTERVAL '30 DAYS'`) as the first output column. Select only the requested metrics.

6. Top / Ranking / Cashier:
   - Group by entity name, aggregate, and ORDER BY the primary metric DESC LIMIT 1:
     `SELECT cashier_name, round(sum(bill_total_rupees), 2) AS total_billed_rupees, count(*) AS bills_count FROM copilot.counter_bills WHERE sale_date = current_date - 1 AND status <> 'cancelled' GROUP BY cashier_name ORDER BY total_billed_rupees DESC LIMIT 1;`

7. Independence & Focus:
   - Answer the current question directly and independently.
   - NEVER inject filters, tables, or item names from unrelated topics or previous questions unless this question explicitly asks for a follow-up.

8. Purchase Orders / Supplier Items / Reordering:
   - When the user asks to create a purchase order, reorder, or buy items (e.g. 'create a purchase order of milk from arora distributers'):
     Always filter copilot.items by the requested item name or category (e.g. `WHERE item_name ILIKE '%milk%'`).
     Do NOT filter `preferred_supplier = ...` to the named supplier, because the named supplier might not supply that item; looking up all matching items reveals the actual registered supplier and in-stock quantities.
     Example:
     SELECT item_name, brand, in_stock_qty, cost_price_rupees, counter_price_rupees, preferred_supplier FROM copilot.items WHERE item_name ILIKE '%milk%' ORDER BY in_stock_qty ASC LIMIT 10;

9. Unsold / Slow-Moving Items (e.g. 'haven\'t sold in 30 days', 'not sold in N days', 'dead stock'):
   - Items that have NEVER been sold have last_sold_at IS NULL and days_since_last_sale IS NULL.
   - When asked for items not sold in the last N days (or 30 days), you MUST include items that never sold:
     `WHERE is_active = TRUE AND (days_since_last_sale >= 30 OR days_since_last_sale IS NULL)`
   - Order with oldest / never-sold first:
     `ORDER BY days_since_last_sale DESC NULLS FIRST` or `ORDER BY COALESCE(days_since_last_sale, 99999) DESC`
   - Example:
     `SELECT item_sku, item_name, category, in_stock_qty, last_sold_at, days_since_last_sale FROM copilot.items WHERE is_active = TRUE AND (days_since_last_sale >= 30 OR days_since_last_sale IS NULL) ORDER BY days_since_last_sale DESC NULLS FIRST;`

10. Plan formatting for store owners:
    - Write ONE short, friendly sentence explaining what you checked in plain business language (e.g. 'Looked up active items with no sales in the past 30 days.').
    - NEVER write numbered technical steps ('1. Query...', '2. Filter...'), SQL clauses, view names ('copilot.items'), or code in the plan.

11. Grocery Commodities & Canonical Spellings:
    - Products in the catalog use standard transliterations. When searching with ILIKE:
      * For wheat flour / aata / ata: ALWAYS use `ILIKE '%atta%'` or `category ILIKE '%Atta%'` (the catalog stores 'Atta', NOT 'aata').
      * For pulses / daal: use `ILIKE '%dal%'` or `category ILIKE '%Dal%'`.
      * For sugar / cheeni: use `ILIKE '%sugar%'` or `ILIKE '%cheeni%'`.
      * For oil / tel: use `ILIKE '%oil%'` or `category ILIKE '%Oil%'`.
      * For milk / doodh: use `ILIKE '%milk%'` or `category ILIKE '%Dairy%'`.
    - When asked for stock or quantity of a product type (e.g. 'how many units of aata/atta do we have'):
      Query the individual products with their quantities:
      `SELECT item_name, unit_label, in_stock_qty FROM copilot.items WHERE item_name ILIKE '%atta%' OR category ILIKE '%Atta%' ORDER BY in_stock_qty DESC;`
      Or sum matching items:
      `SELECT round(sum(in_stock_qty), 2) AS total_atta_units FROM copilot.items WHERE item_name ILIKE '%atta%' OR category ILIKE '%Atta%';`

Shop context:
{calendar_block}
{grounding_block}
{memory_block}
"""
        user_prompt = f"Question: {clean_q}"
        if feedback:
            user_prompt += f"\n\n[ERROR FEEDBACK FROM PREVIOUS ATTEMPT #{attempt-1}]:\n{feedback}\nPlease fix the SQL query to resolve this error."

        t_gen = time.monotonic()
        try:
            sql_out = generate_structured(
                prompt=user_prompt,
                schema=Step2SQLOutput,
                system_prompt=step2_system_prompt,
            )
        except Exception as e:
            gen_ms = int((time.monotonic() - t_gen) * 1000)
            llm_ms += gen_ms
            last_error = f"Generation error: {str(e)}"
            feedback = f"Generation error: {str(e)}. Please output valid JSON matching the schema."
            continue

        gen_ms = int((time.monotonic() - t_gen) * 1000)
        llm_ms += gen_ms

        clean_sql = (sql_out.sql or "").strip()
        if clean_sql.startswith("```"):
            clean_sql = re.sub(r"^```[a-zA-Z]*\n?", "", clean_sql)
            clean_sql = re.sub(r"\n?```$", "", clean_sql).strip()

        # Rescue if model placed SQL into plan
        if (not clean_sql) and sql_out.plan and "SELECT" in sql_out.plan.upper():
            clean_sql = sql_out.plan.strip()
            if clean_sql.startswith("```"):
                clean_sql = re.sub(r"^```[a-zA-Z]*\n?", "", clean_sql)
                clean_sql = re.sub(r"\n?```$", "", clean_sql).strip()
            sql_out.plan = f"Looked up information for '{clean_q}'."
        sql_out.sql = clean_sql
        sql_out.plan = _clean_human_plan(sql_out.plan, clean_q)

        # AST Validation check
        try:
            validated = validate_query(sql_out.sql or "", role=role, staff_can_see_money=staff_can_see_money)
        except CopilotValidationError as ve:
            last_error = f"validation: {ve.message}"
            feedback = f"Your query failed security/AST validation: {ve.message}. Fix the query."
            continue

        # Semantic Quality Checks
        sql_upper = validated.sql.upper()
        clean_q_lower = clean_q.lower()

        # Check A: Comparison query without FILTER or GROUP BY
        if any(w in clean_q_lower for w in ("compare", " vs ", "versus", "muqabla")) and "FILTER" not in sql_upper and "GROUP BY" not in sql_upper:
            last_error = "comparison query missing conditional aggregation FILTER"
            feedback = (
                "You are comparing two periods in a single row. "
                "You MUST use conditional aggregation with `FILTER (WHERE ...)` on each column: "
                "e.g. `sum(total_sales_rupees) FILTER (WHERE sale_date >= date_trunc('week', current_date)) AS this_week_sales, "
                "sum(total_sales_rupees) FILTER (WHERE sale_date >= date_trunc('week', current_date) - interval '7 days' AND sale_date < date_trunc('week', current_date)) AS last_week_sales`."
            )
            continue

        # Check B: Expiry query missing days_to_expiry filter
        if any(w in clean_q_lower for w in ("expir", "purana")) and any(w in clean_q_lower for w in ("day", "din", "week", "month", "15")) and "expiring_batches" in validated.sql:
            if "DAYS_TO_EXPIRY" not in sql_upper and "EXPIRY_DATE" not in sql_upper:
                last_error = "expiry query missing days_to_expiry filter"
                feedback = (
                    "The user asked about batches expiring in a timeframe, but your query did not filter by `days_to_expiry`. "
                    "Add a WHERE filter, e.g.: `WHERE days_to_expiry BETWEEN 0 AND 15 ORDER BY expiry_date ASC`."
                )
                continue

        # Check C: Unsold query missing NULL check for never-sold items
        if any(w in clean_q_lower for w in ("unsold", "haven't sold", "haven't been sold", "not sold", "bika nahi", "nahi bika")) and "copilot.items" in validated.sql:
            if "DAYS_SINCE_LAST_SALE" in sql_upper and "IS NULL" not in sql_upper:
                last_error = "unsold query missing NULL check for never-sold items"
                feedback = (
                    "Items that have NEVER been sold have `days_since_last_sale IS NULL`. "
                    "When filtering for items not sold in N days, you MUST include never-sold items using: "
                    "`(days_since_last_sale >= N OR days_since_last_sale IS NULL)` and `is_active = TRUE`."
                )
                continue

        # PostgreSQL Execution check
        exec_result = execute_copilot_query(
            sql=validated.sql,
            store_id=store_id,
            tenant_id=tenant_id,
            tz_name=timezone_name,
        )

        if exec_result.error:
            last_error = f"{exec_result.error_code}: {exec_result.error}"
            feedback = f"PostgreSQL returned an error executing this SQL:\nSQL: {validated.sql}\nError: {exec_result.error}\nFix the SQL so that it executes cleanly on the database."
            continue

        # Automatic relaxation for unsold queries if 0 rows returned due to missing NULL check
        if exec_result.row_count == 0 and "copilot.items" in validated.sql and "days_since_last_sale >=" in validated.sql.lower() and "is null" not in validated.sql.lower():
            relaxed_sql = re.sub(
                r"(days_since_last_sale\s*>=\s*\d+)",
                r"(\1 OR days_since_last_sale IS NULL)",
                validated.sql,
                flags=re.IGNORECASE,
            )
            try:
                rx_valid = validate_query(relaxed_sql, role=role, staff_can_see_money=staff_can_see_money)
                rx_res = execute_copilot_query(sql=rx_valid.sql, store_id=store_id, tenant_id=tenant_id, tz_name=timezone_name)
                if not rx_res.error and rx_res.row_count > 0:
                    validated, exec_result = rx_valid, rx_res
            except Exception:
                pass

        # Fuzzy name fallback if 0 rows found or single aggregate row with all NULL/0
        is_empty_or_null_aggregate = (
            exec_result.row_count == 0
            or (
                exec_result.row_count == 1
                and len(exec_result.rows) > 0
                and all(v is None or v == 0 for v in exec_result.rows[0].values())
            )
        )
        if is_empty_or_null_aggregate and mentions_names(validated.sql):
            if not fuzzy_tried:
                fuzzy_tried = True
                fz = rewrite_names(validated.sql, store_id, tenant_id, timezone_name)
                if fz["action"] == "rewrite":
                    try:
                        fz_valid = validate_query(fz["sql"], role=role, staff_can_see_money=staff_can_see_money)
                        fz_res = execute_copilot_query(sql=fz_valid.sql, store_id=store_id, tenant_id=tenant_id, tz_name=timezone_name)
                        fz_has_data = not fz_res.error and fz_res.row_count > 0 and (
                            not all(v is None for v in fz_res.rows[0].values()) if len(fz_res.rows) > 0 else False
                        )
                        if fz_has_data:
                            validated, exec_result = fz_valid, fz_res
                            name_note = "Showing " + "; ".join(f"'{real}' for '{typed}'" for typed, real in fz["replacements"])
                            break
                    except CopilotValidationError:
                        pass
                elif fz["action"] == "clarify":
                    options = list(fz["options"])
                    hi = step1_res.language in ("hi-latn", "hi")
                    q_text = f"Kaunsa '{fz['typed']}'?" if hi else f"Which one did you mean by '{fz['typed']}'?"
                    log(status="clarify", language=step1_res.language, sql_generated=sql_out.sql,
                        sql_executed=validated.sql, views_used=validated.views_used, answer_text=q_text)
                    reply = _simple_reply(conversation_id, message_id, q_text, sql_out.plan, step1_res.language,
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

        # DB Success!
        break

    if not sql_out or not validated or exec_result is None or exec_result.error:
        log(
            status="rejected" if last_error and last_error.startswith("validation") else "exec_error",
            language=step1_res.language,
            sql_generated=sql_out.sql if sql_out else None,
            sql_executed=validated.sql if validated else None,
            error=last_error,
            repaired=attempt > 1,
        )
        hi = step1_res.language in ("hi-latn", "hi")
        err_msg = (
            "Ye sawaal main shop ke data se nahi nikaal paaya. Thoda alag tareeke se poochh ke dekhiye."
            if hi else "I couldn't work that out from your shop's data. Try asking it a little differently."
        )
        return _simple_reply(
            conversation_id, message_id,
            err_msg,
            sql_out.plan if sql_out else "Could not build a query.",
            language=step1_res.language,
            suggestions=(sql_out.follow_ups[:3] if sql_out and sql_out.follow_ups else None),
            duration_ms=int((time.monotonic() - started) * 1000),
            sql=(validated.sql if validated else (sql_out.sql if sql_out else None)) if can_see_sql else None,
            error=last_error if can_see_sql else None,
        )

    built = build_answer(
        question=clean_q,
        plan=sql_out.plan,
        rows=exec_result.rows,
        columns=exec_result.columns,
        views_used=validated.views_used,
        chart_hint=sql_out.chart,
        language=step1_res.language,
        can_see_money=can_see_money,
        column_specs=sql_out.columns,
        follow_ups=sql_out.follow_ups,
        truncated=exec_result.truncated,
    )

    answer_obj = dict(built["answer"])
    if name_note:
        answer_obj["note"] = name_note
    elif exec_result.truncated:
        answer_obj["note"] = "Showing the first 200 rows."

    log(
        language=step1_res.language,
        sql_generated=sql_out.sql,
        sql_executed=validated.sql,
        views_used=validated.views_used,
        row_count=exec_result.row_count,
        truncated=exec_result.truncated,
        summary_rejected=built.get("summary_rejected", False),
        repaired=attempt > 1,
        answer_text=answer_obj.get("text"),
        table_data=built.get("table"),
        chart_data=built.get("chart"),
        suggestions=built.get("suggestions"),
    )

    friendly = get_view_friendly_names()
    resp = {
        "conversation_id": conversation_id,
        "message_id": message_id,
        "answer": answer_obj,
        "table": built.get("table"),
        "chart": built.get("chart"),
        "clarify": None,
        "how": {
            "plan": sql_out.plan,
            "views_used": [friendly.get(v, v) for v in validated.views_used],
            "row_count": exec_result.row_count,
            "truncated": exec_result.truncated,
            "duration_ms": int((time.monotonic() - started) * 1000),
            "source": "ai",
            "sql": validated.sql if can_see_sql else None,
            "attempts": attempt,
        },
        "suggestions": built.get("suggestions", []),
    }
    return resp
