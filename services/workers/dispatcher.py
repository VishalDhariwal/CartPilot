"""
Outbox Dispatcher Worker (Spec 16 §5.1, §5.2 & Track 4).
Polls identity.outbox, core.outbox, and market.outbox via FOR UPDATE SKIP LOCKED
and publishes events to Redis Streams (cp.events).
"""

import json
import logging
import time
from typing import Dict, List, Optional
import psycopg2
from psycopg2.extras import RealDictCursor

from .base import is_running, record_heartbeat, get_redis_client
from .config import get_worker_settings

logger = logging.getLogger("cartpilot.workers.dispatcher")


def get_outbox_lag(db_url: str) -> Dict[str, int]:
    """
    Computes pending unprocessed outbox events across all service schemas.
    """
    lag_by_schema = {"identity": 0, "storeops": 0, "core": 0, "market": 0, "inventory": 0, "catalog": 0, "procurement": 0, "orders": 0, "pos": 0}
    try:
        conn = psycopg2.connect(db_url, connect_timeout=3)
        try:
            with conn.cursor() as cur:
                for schema in lag_by_schema.keys():
                    try:
                        cur.execute(f"SELECT count(*) FROM {schema}.outbox WHERE processed_at IS NULL;")
                        row = cur.fetchone()
                        lag_by_schema[schema] = row[0] if row else 0
                    except Exception:
                        pass
        finally:
            conn.close()
    except Exception as e:
        logger.warning(f"Failed to query outbox lag: {e}")
    return lag_by_schema


def process_outbox_batch(
    conn: psycopg2.extensions.connection,
    redis_client,
    schema: str,
    stream_name: str,
    batch_size: int = 200,
) -> int:
    """
    Reads up to batch_size unprocessed events from {schema}.outbox,
    publishes them to the Redis stream, and marks them processed.
    """
    dispatched_count = 0

    with conn.cursor(cursor_factory=RealDictCursor) as cur:
        if schema in ("identity", "market"):
            cur.execute(
                f"""
                SELECT id, 'aggregate' AS aggregate_type, COALESCE(store_id, tenant_id) AS aggregate_id, event_type, payload, retry_count AS attempts
                FROM {schema}.outbox
                WHERE processed_at IS NULL AND retry_count < 10
                ORDER BY id ASC
                LIMIT %s
                FOR UPDATE SKIP LOCKED;
                """,
                (batch_size,),
            )
        else:
            cur.execute(
                f"""
                SELECT id, aggregate_type, aggregate_id, event_type, payload, attempts
                FROM {schema}.outbox
                WHERE processed_at IS NULL AND attempts < 10
                ORDER BY id ASC
                LIMIT %s
                FOR UPDATE SKIP LOCKED;
                """,
                (batch_size,),
            )
        events = cur.fetchall()

        if not events:
            return 0

        for event in events:
            event_id = f"{schema}_{event['id']}"
            aggregate_type = event["aggregate_type"] or ""
            aggregate_id = str(event["aggregate_id"] or "")
            event_type = event["event_type"]
            payload_data = event["payload"]

            payload_json = json.dumps(payload_data) if isinstance(payload_data, (dict, list)) else str(payload_data or "{}")

            stream_entry = {
                "event_id": event_id,
                "outbox_schema": schema,
                "outbox_id": str(event["id"]),
                "aggregate_type": aggregate_type,
                "aggregate_id": aggregate_id,
                "event_type": event_type,
                "payload": payload_json,
                "key": aggregate_id,
                "dispatched_at": str(time.time()),
            }

            try:
                # 1. Publish to Redis Stream cp.events
                redis_client.xadd(stream_name, stream_entry, maxlen=1_000_000)

                # 2. Publish to Apache Kafka (partitioned strictly by store_id)
                try:
                    from cartpilot_common.kafka_bus import (
                        route_event_to_topic,
                        extract_partition_key,
                        publish_kafka_event,
                    )
                    kafka_topic = route_event_to_topic(schema, aggregate_type, event_type)
                    partition_key = extract_partition_key(
                        aggregate_id,
                        payload_data if isinstance(payload_data, dict) else {},
                    )
                    publish_kafka_event(
                        topic=kafka_topic,
                        key=partition_key,
                        payload={
                            "event_id": event_id,
                            "schema": schema,
                            "aggregate_type": aggregate_type,
                            "aggregate_id": aggregate_id,
                            "event_type": event_type,
                            "payload": payload_data,
                            "dispatched_at": stream_entry["dispatched_at"],
                        },
                        headers={"source": f"{schema}.outbox", "event_type": event_type},
                    )
                except Exception as k_err:
                    logger.warning(f"Kafka dispatch auxiliary error on {event_id}: {k_err}")

                # 3. Mark event as processed in outbox
                cur.execute(
                    f"UPDATE {schema}.outbox SET processed_at = now() WHERE id = %s;",
                    (event["id"],),
                )
                dispatched_count += 1
            except Exception as publish_err:
                logger.error(f"Failed to dispatch {schema}.outbox id={event['id']}: {publish_err}")
                attempt_col = "retry_count" if schema in ("identity", "market") else "attempts"
                cur.execute(
                    f"""
                    UPDATE {schema}.outbox
                    SET {attempt_col} = {attempt_col} + 1, last_error = %s
                    WHERE id = %s;
                    """,
                    (str(publish_err)[:500], event["id"]),
                )

    conn.commit()
    return dispatched_count


def run_dispatcher_loop() -> None:
    """
    Main loop for the Outbox Dispatcher.
    Polls outbox tables every 500ms to achieve the < 3s SLA.
    """
    settings = get_worker_settings()
    logger.info("🚀 CartPilot Outbox Dispatcher Worker Started")

    redis_client = get_redis_client()
    schemas = ["identity", "storeops", "market", "inventory", "catalog", "procurement", "orders", "pos"]
    last_heartbeat = 0.0
    total_dispatched = 0

    while is_running():
        now = time.time()
        dispatched_in_cycle = 0

        try:
            conn = psycopg2.connect(settings.database_core_url, connect_timeout=5)
            try:
                for schema in schemas:
                    count = process_outbox_batch(
                        conn=conn,
                        redis_client=redis_client,
                        schema=schema,
                        stream_name=settings.events_stream,
                        batch_size=200,
                    )
                    dispatched_in_cycle += count
            finally:
                conn.close()

            total_dispatched += dispatched_in_cycle
            if dispatched_in_cycle > 0:
                logger.info(f"Dispatched {dispatched_in_cycle} outbox events to Redis stream '{settings.events_stream}'")

        except Exception as e:
            logger.error(f"Error in dispatcher cycle: {e}")

        # Update heartbeat
        if now - last_heartbeat >= settings.heartbeat_interval_seconds:
            lag_info = get_outbox_lag(settings.database_core_url)
            total_lag = sum(lag_info.values())
            record_heartbeat(
                worker_name="dispatcher",
                details={
                    "total_dispatched": total_dispatched,
                    "total_lag": total_lag,
                    "lag_by_schema": lag_info,
                },
                db_url=settings.database_core_url,
            )
            last_heartbeat = now

        time.sleep(settings.dispatcher_poll_seconds)

    logger.info("🛑 CartPilot Outbox Dispatcher Worker Stopped cleanly.")


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    run_dispatcher_loop()
