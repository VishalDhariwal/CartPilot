"""
Base worker utilities, signal handling, Redis connection, and heartbeat management.
Spec 16 §5 & Track 4.
"""

import json
import logging
import signal
import sys
import time
from typing import Any, Dict, Optional
import redis
import psycopg2

from .config import get_worker_settings

logger = logging.getLogger("cartpilot.workers")

_running = True
_redis_client: Optional[redis.Redis] = None


def handle_shutdown(signum, frame):
    global _running
    logger.info(f"Received signal {signum}. Initiating graceful shutdown...")
    _running = False


signal.signal(signal.SIGINT, handle_shutdown)
signal.signal(signal.SIGTERM, handle_shutdown)


def is_running() -> bool:
    return _running


def stop_worker() -> None:
    global _running
    _running = False


def get_redis_client() -> redis.Redis:
    global _redis_client
    if _redis_client is None:
        settings = get_worker_settings()
        _redis_client = redis.from_url(settings.redis_url, decode_responses=True)
    return _redis_client


def record_heartbeat(worker_name: str, details: Optional[Dict[str, Any]] = None, db_url: Optional[str] = None) -> bool:
    """
    Upserts the worker heartbeat in platform.worker_heartbeats.
    """
    settings = get_worker_settings()
    target_url = db_url or settings.database_url
    details = details or {}

    try:
        conn = psycopg2.connect(target_url, connect_timeout=3)
        try:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO platform.worker_heartbeats (name, last_beat_at, details)
                    VALUES (%s, now(), %s::jsonb)
                    ON CONFLICT (name) DO UPDATE SET
                        last_beat_at = now(),
                        details = EXCLUDED.details;
                    """,
                    (worker_name, json.dumps(details)),
                )
            conn.commit()
            return True
        finally:
            conn.close()
    except Exception as e:
        logger.warning(f"Failed to record heartbeat for worker '{worker_name}': {e}")
        return False
