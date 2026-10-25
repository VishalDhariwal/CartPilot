import json
import logging
from typing import Any, Dict, Optional

from backend.core.ids import new_id

logger = logging.getLogger("cartpilot.activity")


def log_activity(
    conn,
    store_ctx,
    *,
    action: str,
    summary: str,
    entity_type: Optional[str] = None,
    entity_id: Optional[str] = None,
    amount_paise: Optional[int] = None,
    details: Optional[Dict[str, Any]] = None,
) -> None:
    """
    Records an entry in store_activity audit log.
    Must never raise into the caller: wrapped in a savepoint, errors logged.
    """
    try:
        tenant_id = getattr(store_ctx, "tenant_id", None)
        store_id = getattr(store_ctx, "store_id", None)
        user_id = getattr(store_ctx, "user_id", None)
        role = getattr(store_ctx, "role", "staff")
        name = getattr(store_ctx, "user_name", None)

        if not tenant_id or not store_id:
            logger.warning("log_activity missing tenant_id or store_id: %s", store_ctx)
            return

        with conn.cursor() as cur:
            cur.execute("SAVEPOINT log_activity_sp;")
            try:
                if not name and user_id:
                    cur.execute("SELECT name FROM identity.v_staff_names WHERE id = %s;", (user_id,))
                    u_row = cur.fetchone()
                    if u_row:
                        name = u_row["name"] if isinstance(u_row, dict) else u_row[0]

                actor_name = name or ("Owner" if role == "owner" else "Staff")
                act_id = new_id("act")
                details_json = json.dumps(details) if details is not None else None

                cur.execute(
                    """
                    INSERT INTO store_activity (
                        id, tenant_id, store_id, actor_user_id, actor_name, actor_role,
                        action, entity_type, entity_id, summary, amount_paise, details, created_at
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now());
                    """,
                    (
                        act_id,
                        tenant_id,
                        store_id,
                        user_id,
                        actor_name,
                        role,
                        action,
                        entity_type,
                        entity_id,
                        summary,
                        amount_paise,
                        details_json,
                    ),
                )
                cur.execute("RELEASE SAVEPOINT log_activity_sp;")
            except Exception as inner_e:
                cur.execute("ROLLBACK TO SAVEPOINT log_activity_sp;")
                logger.exception("Failed to insert store_activity: %s", inner_e)
    except Exception as e:
        logger.exception("log_activity error: %s", e)
