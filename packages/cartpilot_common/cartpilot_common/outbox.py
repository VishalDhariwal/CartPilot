from typing import Any, Dict, Optional
from psycopg2.extras import Json


def emit(
    conn,
    aggregate_type: str,
    aggregate_id: str,
    event_type: str,
    payload: Dict[str, Any],
    schema: Optional[str] = None,
    event_version: int = 1,
) -> int:
    """
    Append an event to the outbox table within the caller's active database transaction (Spec 16 §5.1).
    Supports per-schema outbox tables (core.outbox, identity.outbox, market.outbox).
    Returns the generated outbox row id.
    """
    table_name = f"{schema}.outbox" if schema else "outbox"
    
    # Enrich payload with event_version if missing
    if "event_version" not in payload:
        payload = dict(payload)
        payload["event_version"] = event_version
    if "event_type" not in payload:
        payload["event_type"] = event_type

    with conn.cursor() as cur:
        cur.execute(
            f"""
            INSERT INTO {table_name} (aggregate_type, aggregate_id, event_type, payload)
            VALUES (%s, %s, %s, %s)
            RETURNING id;
            """,
            (aggregate_type, str(aggregate_id), event_type, Json(payload)),
        )
        row = cur.fetchone()
        return row["id"] if isinstance(row, dict) else row[0]
