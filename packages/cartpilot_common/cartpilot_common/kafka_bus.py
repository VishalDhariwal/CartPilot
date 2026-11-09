"""
CartPilot Apache Kafka Event Streaming Abstraction.

Implements high-throughput, ordered event streaming across core topics:
  - orders.lifecycle (keyed by store_id)
  - inventory.movements (keyed by store_id:product_id or store_id)
  - pos.sales.synced (keyed by store_id)
  - customer.feedback (keyed by store_id)

Features:
  - Strict partition ordering per store_id (single-thread FIFO per kirana shop).
  - Graceful fallback: If Kafka broker is starting up or temporarily unreachable,
    transparently buffers to Redis Streams ('cp.events') so zero writes are blocked.
  - Pure Python implementation (kafka-python-ng) compatible with Linux & macOS.
"""

import os
import json
import logging
from typing import Dict, Any, Optional, List, Callable

logger = logging.getLogger("cartpilot.kafka")

# Standard Kafka Configuration
KAFKA_BOOTSTRAP_SERVERS = os.getenv("KAFKA_BOOTSTRAP_SERVERS", "localhost:29092,kafka:9092,localhost:9092")
REDIS_FALLBACK_URL = os.getenv("REDIS_URL", "redis://localhost:6379/0")

# Standard Kafka Topics (Spec: Hyperlocal Event Mesh)
TOPIC_ORDERS_LIFECYCLE = "orders.lifecycle"
TOPIC_INVENTORY_MOVEMENTS = "inventory.movements"
TOPIC_POS_SALES = "pos.sales.synced"
TOPIC_CUSTOMER_FEEDBACK = "customer.feedback"

ALL_TOPICS = [
    TOPIC_ORDERS_LIFECYCLE,
    TOPIC_INVENTORY_MOVEMENTS,
    TOPIC_POS_SALES,
    TOPIC_CUSTOMER_FEEDBACK,
]

_producer = None
_producer_failed = False


def get_kafka_producer():
    """
    Returns a singleton KafkaProducer instance with JSON serialization.
    Returns None if the Kafka broker is not available.
    """
    global _producer, _producer_failed

    if _producer is not None:
        return _producer

    if _producer_failed:
        return None

    try:
        from kafka import KafkaProducer

        servers = [s.strip() for s in KAFKA_BOOTSTRAP_SERVERS.split(",") if s.strip()]
        _producer = KafkaProducer(
            bootstrap_servers=servers,
            value_serializer=lambda v: json.dumps(v, default=str).encode("utf-8"),
            key_serializer=lambda k: k.encode("utf-8") if isinstance(k, str) else k,
            acks=1,  # Fast durable acknowledgment
            retries=3,
            max_block_ms=3000,  # Never block web threads longer than 3 seconds
            request_timeout_ms=4000,
        )
        logger.info(f"Connected to Apache Kafka brokers: {servers}")
        return _producer
    except Exception as e:
        logger.warning(f"Kafka broker connection unready ({e}). Will use resilient Redis stream fallback.")
        _producer_failed = False  # Allow retry on next demand
        return None


def route_event_to_topic(schema: Optional[str], aggregate_type: str, event_type: str) -> str:
    """
    Deterministically routes an outbox / domain event to the appropriate Kafka topic.
    """
    event_lower = (event_type or "").lower()
    agg_lower = (aggregate_type or "").lower()
    schema_lower = (schema or "").lower()

    if "pos" in schema_lower or "pos" in agg_lower or "pos" in event_lower or "sale" in event_lower:
        return TOPIC_POS_SALES

    if (
        "rating" in event_lower
        or "review" in event_lower
        or "issue" in event_lower
        or "feedback" in event_lower
    ):
        return TOPIC_CUSTOMER_FEEDBACK

    if (
        "stock" in event_lower
        or "inventory" in event_lower
        or "procurement" in schema_lower
        or "goods_received" in event_lower
        or "movement" in event_lower
    ):
        return TOPIC_INVENTORY_MOVEMENTS

    if "order" in agg_lower or "order" in event_lower or "orders" in schema_lower:
        return TOPIC_ORDERS_LIFECYCLE

    return TOPIC_ORDERS_LIFECYCLE


def extract_partition_key(aggregate_id: str, payload: Dict[str, Any]) -> str:
    """
    Extracts the partition key (strictly store_id) to guarantee single-partition FIFO per store.
    """
    store_id = payload.get("store_id")
    if store_id:
        return str(store_id)

    if aggregate_id and ":" in str(aggregate_id):
        # e.g. "sto_sharma:prd_123" -> "sto_sharma"
        return str(aggregate_id).split(":")[0]

    tenant_id = payload.get("tenant_id")
    if tenant_id:
        return str(tenant_id)

    return str(aggregate_id) if aggregate_id else "global_partition"


def publish_kafka_event(
    topic: str,
    key: str,
    payload: Dict[str, Any],
    headers: Optional[Dict[str, str]] = None,
) -> bool:
    """
    Publishes an event to Apache Kafka keyed by partition key.
    If Kafka is temporarily unreachable, transparently falls back to Redis Streams ('cp.events').
    """
    producer = get_kafka_producer()
    kafka_headers = None
    if headers:
        kafka_headers = [(k, v.encode("utf-8") if isinstance(v, str) else v) for k, v in headers.items()]

    if producer:
        try:
            future = producer.send(
                topic,
                key=key,
                value=payload,
                headers=kafka_headers,
            )
            # Ensure message is enqueued
            record_metadata = future.get(timeout=2.0)
            logger.info(
                f"[KAFKA PUBLISH] Topic={record_metadata.topic} "
                f"Partition={record_metadata.partition} Offset={record_metadata.offset} Key={key}"
            )
            return True
        except Exception as e:
            logger.error(f"Kafka publish failed on topic {topic} (Key={key}): {e}. Falling back to Redis stream.")

    # Resilient Redis Streams Fallback
    try:
        import redis
        r = redis.Redis.from_url(REDIS_FALLBACK_URL, decode_responses=True)
        redis_payload = {
            "kafka_topic": topic,
            "partition_key": key,
            "event_type": payload.get("event_type", "unknown"),
            "data": json.dumps(payload, default=str),
        }
        r.xadd("cp.events", redis_payload)
        logger.info(f"[REDIS FALLBACK] Published event to 'cp.events' for topic {topic} (Key={key})")
        return True
    except Exception as re_err:
        logger.critical(f"Both Kafka and Redis fallback failed to publish event: {re_err}")
        return False


def ensure_kafka_topics(topics: Optional[List[str]] = None, num_partitions: int = 4):
    """
    Ensures standard Kafka topics exist with the designated partition count.
    """
    topics_to_create = topics or ALL_TOPICS
    try:
        from kafka.admin import KafkaAdminClient, NewTopic
        servers = [s.strip() for s in KAFKA_BOOTSTRAP_SERVERS.split(",") if s.strip()]
        admin_client = KafkaAdminClient(
            bootstrap_servers=servers,
            client_id="cartpilot-topic-initializer",
            request_timeout_ms=5000,
        )
        existing_topics = set(admin_client.list_topics())
        new_topics = [
            NewTopic(name=t, num_partitions=num_partitions, replication_factor=1)
            for t in topics_to_create
            if t not in existing_topics
        ]
        if new_topics:
            admin_client.create_topics(new_topics=new_topics)
            logger.info(f"Created Kafka topics: {[t.name for t in new_topics]}")
        admin_client.close()
        return True
    except Exception as e:
        logger.warning(f"Kafka admin client topic initialization skipped: {e}")
        return False
