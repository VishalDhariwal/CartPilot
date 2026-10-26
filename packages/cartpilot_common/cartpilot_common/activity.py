"""
cartpilot_common.activity: Uniform activity logging and outbox event emission (Spec 17 §4.6).
Emits 'activity.logged' outbox events and preserves local store_activity row writes.
"""

import json
import logging
import os
from typing import Any, Dict, Optional

from cartpilot_common.ids import new_id
from cartpilot_common.outbox import emit as emit_outbox

logger = logging.getLogger("cartpilot.activity")


def emit(
    conn,
    store_ctx,
    *,
    action: str,
    summary: str,
    entity_type: Optional[str] = None,
    entity_id: Optional[str] = None,
    amount_paise: Optional[int] = None,
    details: Optional[Dict[str, Any]] = None,
    schema: Optional[str] = None,
) -> None:
    """
    Uniform activity logging interface.
    1. Emits 'activity.logged' event to {schema}.outbox (or default core.outbox).
    2. Writes to store_activity table inside a savepoint so audit log is preserved
       and never raises into caller business logic.
    """
    try:
        tenant_id = getattr(store_ctx, "tenant_id", None)
        store_id = getattr(store_ctx, "store_id", None)
        user_id = getattr(store_ctx, "user_id", None)
        role = getattr(store_ctx, "role", "staff")
        name = getattr(store_ctx, "user_name", None)

        if not tenant_id or not store_id:
            logger.warning("cartpilot_common.activity.emit missing tenant_id or store_id: %s", store_ctx)
            return

        with conn.cursor() as cur:
            cur.execute("SAVEPOINT activity_emit_sp;")
            try:
                if not name and user_id:
                    try:
                        cur.execute("SAVEPOINT staff_lookup_sp;")
                        cur.execute("SELECT name FROM identity.v_staff_names WHERE id = %s;", (user_id,))
                        u_row = cur.fetchone()
                        if u_row:
                            name = u_row["name"] if isinstance(u_row, dict) else u_row[0]
                        cur.execute("RELEASE SAVEPOINT staff_lookup_sp;")
                    except Exception:
                        cur.execute("ROLLBACK TO SAVEPOINT staff_lookup_sp;")

                actor_name = name or ("Owner" if role == "owner" else "Staff")
                act_id = new_id("act")
                details_json = json.dumps(details) if details is not None else None

                # 1. Direct write to store_activity (maintained for Store Ops / C0)
                try:
                    cur.execute("SAVEPOINT store_act_sp;")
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
                    cur.execute("RELEASE SAVEPOINT store_act_sp;")
                except Exception as table_err:
                    cur.execute("ROLLBACK TO SAVEPOINT store_act_sp;")
                    logger.debug("store_activity insert skipped or failed: %s", table_err)

                # 2. Outbox event emission: activity.logged (Spec 17 §4.6)
                target_schema = schema or os.getenv("CP_SERVICE", "storeops")
                if target_schema not in ("storeops", "core", "catalog", "inventory", "market", "identity", "orders", "procurement", "pos"):
                    target_schema = "storeops"

                payload = {
                    "activity_id": act_id,
                    "tenant_id": tenant_id,
                    "store_id": store_id,
                    "actor_user_id": user_id,
                    "actor_name": actor_name,
                    "actor_role": role,
                    "action": action,
                    "entity_type": entity_type,
                    "entity_id": entity_id,
                    "summary": summary,
                    "amount_paise": amount_paise,
                    "details": details or {},
                }
                emit_outbox(
                    conn,
                    aggregate_type="activity",
                    aggregate_id=act_id,
                    event_type="activity.logged",
                    payload=payload,
                    schema=target_schema,
                    tenant_id=tenant_id,
                    store_id=store_id,
                )

                cur.execute("RELEASE SAVEPOINT activity_emit_sp;")
            except Exception as inner_e:
                cur.execute("ROLLBACK TO SAVEPOINT activity_emit_sp;")
                logger.exception("Failed in activity.emit: %s", inner_e)
    except Exception as e:
        logger.exception("activity.emit error: %s", e)


# Re-export alias for drop-in compatibility
log_activity = emit
