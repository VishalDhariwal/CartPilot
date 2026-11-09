"""
Generic Redis Streams Consumer Framework with Idempotency & Dead Letter Queue (DLQ).
Spec 16 §5.1, §5.4 & Track 4.
"""

import json
import logging
import time
from typing import Any, Callable, Dict, List, Optional
import redis
import psycopg2

from .base import is_running, get_redis_client
from .config import get_worker_settings

logger = logging.getLogger("cartpilot.workers.consumer")


def ensure_consumer_group(r: redis.Redis, stream: str, group: str) -> None:
    """
    Ensures that the consumer group exists on the given stream with MKSTREAM.
    """
    try:
        r.xgroup_create(stream, group, id="$", mkstream=True)
        logger.info(f"Created Redis stream consumer group '{group}' on '{stream}'")
    except redis.exceptions.ResponseError as e:
        if "BUSYGROUP" in str(e):
            pass  # Group already exists
        else:
            raise


class StreamConsumer:
    """
    Consumes events from a Redis stream using consumer groups, executes an idempotent
    handler, records processing in platform.event_consumers, and routes poison pills
    to the DLQ stream (cp.dlq) after max retries.
    """

    def __init__(
        self,
        consumer_name: str,
        group_name: str,
        stream_name: Optional[str] = None,
        db_url: Optional[str] = None,
        handler: Optional[Callable[[psycopg2.extensions.connection, str, Dict[str, Any], str, Dict[str, Any]], None]] = None,
        redis_client: Optional[Any] = None,
    ):
        self.settings = get_worker_settings()
        self.consumer_name = consumer_name
        self.group_name = group_name
        self.stream_name = stream_name or self.settings.events_stream
        self.db_url = db_url or self.settings.database_url
        self.handler = handler
        self.redis = redis_client or get_redis_client()

        # Initialize group
        try:
            ensure_consumer_group(self.redis, self.stream_name, self.group_name)
        except Exception as e:
            logger.warning(f"Could not initialize consumer group '{group_name}': {e}")

    def process_batch(self, count: int = 50, block_ms: int = 1000) -> int:
        """
        Polls and processes a batch of stream messages.
        Returns the number of messages successfully handled.
        """
        try:
            entries = self.redis.xreadgroup(
                self.group_name,
                self.consumer_name,
                {self.stream_name: ">"},
                count=count,
                block=block_ms,
            )
        except Exception as e:
            logger.error(f"Error reading from stream '{self.stream_name}': {e}")
            time.sleep(1.0)
            return 0

        if not entries:
            return 0

        processed_count = 0

        for stream, messages in entries:
            for msg_id, fields in messages:
                event_id = fields.get("event_id") or msg_id
                event_type = fields.get("event_type", "unknown")
                raw_payload = fields.get("payload", "{}")

                try:
                    payload = json.loads(raw_payload) if isinstance(raw_payload, str) else raw_payload
                except Exception:
                    payload = {"raw": raw_payload}

                success = self._handle_single_message(msg_id, event_id, event_type, payload, fields)
                if success:
                    processed_count += 1

        return processed_count

    def _handle_single_message(
        self,
        msg_id: str,
        event_id: str,
        event_type: str,
        payload: Dict[str, Any],
        fields: Dict[str, Any],
    ) -> bool:
        """
        Processes one message within a DB transaction, recording event_id in platform.event_consumers.
        """
        conn = None
        try:
            conn = psycopg2.connect(self.db_url, connect_timeout=5)
            with conn.cursor() as cur:
                # 1. Idempotency Check
                cur.execute(
                    """
                    SELECT 1 FROM platform.event_consumers
                    WHERE consumer = %s AND event_id = %s;
                    """,
                    (self.consumer_name, event_id),
                )
                if cur.fetchone():
                    # Already processed: ack and skip
                    self.redis.xack(self.stream_name, self.group_name, msg_id)
                    conn.close()
                    return True

                # 2. Invoke handler
                if self.handler:
                    self.handler(conn, event_type, payload, msg_id, fields)

                # 3. Mark processed in same transaction
                cur.execute(
                    """
                    INSERT INTO platform.event_consumers (consumer, event_id, processed_at)
                    VALUES (%s, %s, now())
                    ON CONFLICT (consumer, event_id) DO UPDATE SET processed_at = now();
                    """,
                    (self.consumer_name, event_id),
                )

            conn.commit()
            conn.close()

            # 4. Acknowledge message in Redis stream
            self.redis.xack(self.stream_name, self.group_name, msg_id)

            # Clear retry count on success
            retry_key = f"cp:retries:{self.group_name}"
            self.redis.hdel(retry_key, msg_id)
            return True

        except Exception as e:
            if conn:
                try:
                    conn.rollback()
                    conn.close()
                except Exception:
                    pass

            return self._handle_failure(msg_id, event_id, event_type, fields, e)

    def _handle_failure(
        self,
        msg_id: str,
        event_id: str,
        event_type: str,
        fields: Dict[str, Any],
        error: Exception,
    ) -> bool:
        """
        Tracks failures and routes to cp.dlq after 5 failed attempts.
        """
        retry_key = f"cp:retries:{self.group_name}"
        attempts = self.redis.hincrby(retry_key, msg_id, 1)

        if attempts >= self.settings.max_retries_before_dlq:
            # Route poison pill to Dead Letter Queue (cp.dlq)
            dlq_entry = {
                "original_stream": self.stream_name,
                "consumer_group": self.group_name,
                "consumer": self.consumer_name,
                "msg_id": msg_id,
                "event_id": event_id,
                "event_type": event_type,
                "error": str(error),
                "attempts": str(attempts),
                "payload": fields.get("payload", ""),
                "moved_at": str(time.time()),
            }
            try:
                self.redis.xadd(self.settings.dlq_stream, dlq_entry, maxlen=self.settings.max_stream_length)
                logger.error(f"❌ Event {event_id} ({event_type}) failed {attempts} times. Moved to DLQ '{self.settings.dlq_stream}': {error}")
                # Acknowledge in original group to prevent blocking stream
                self.redis.xack(self.stream_name, self.group_name, msg_id)
                self.redis.hdel(retry_key, msg_id)
            except Exception as dlq_err:
                logger.critical(f"Failed to move event {event_id} to DLQ: {dlq_err}")
        else:
            logger.warning(f"⚠️ Error processing event {event_id} ({event_type}), attempt {attempts}/{self.settings.max_retries_before_dlq}: {error}")

        return False
