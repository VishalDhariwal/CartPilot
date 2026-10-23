import json
from typing import Any, Dict
from psycopg2.extras import Json


def emit(
    conn,
    aggregate_type: str,
    aggregate_id: str,
    event_type: str,
    payload: Dict[str, Any],
) -> int:
    """
    Append an event to the outbox table within the caller's active database transaction.
    Returns the generated outbox row id.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload)
            VALUES (%s, %s, %s, %s)
            RETURNING id;
            """,
            (aggregate_type, str(aggregate_id), event_type, Json(payload)),
        )
        row = cur.fetchone()
        return row["id"] if isinstance(row, dict) else row[0]
