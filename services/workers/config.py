"""
Configuration settings for CartPilot Workers & Event Pipeline (Spec 16 §5 & Track 4).
"""

import os
from pydantic_settings import BaseSettings


class WorkerSettings(BaseSettings):
    redis_url: str = os.getenv("REDIS_URL", "redis://localhost:6379/0")
    database_url: str = os.getenv("DATABASE_URL", "postgresql://svc_monolith:svc_monolith_secret_pass@localhost:5432/cartpilot")
    database_core_url: str = os.getenv("DATABASE_CORE_URL", os.getenv("DATABASE_URL", "postgresql://svc_worker_core:svc_worker_core_secret_pass@localhost:5432/cartpilot"))
    database_storeops_url: str = os.getenv("DATABASE_STOREOPS_URL", os.getenv("DATABASE_CORE_URL", os.getenv("DATABASE_URL", "postgresql://svc_storeops:svc_storeops_secret_pass@localhost:5432/cartpilot")))
    database_inventory_url: str = os.getenv("DATABASE_INVENTORY_URL", os.getenv("DATABASE_URL", "postgresql://svc_inventory:svc_inventory_secret_pass@localhost:5432/cartpilot"))
    database_catalog_url: str = os.getenv("DATABASE_CATALOG_URL", os.getenv("DATABASE_URL", "postgresql://svc_catalog:svc_catalog_secret_pass@localhost:5432/cartpilot"))
    database_procurement_url: str = os.getenv("DATABASE_PROCUREMENT_URL", os.getenv("DATABASE_URL", "postgresql://svc_procurement:svc_procurement_secret_pass@localhost:5432/cartpilot"))
    database_orders_url: str = os.getenv("DATABASE_ORDERS_URL", os.getenv("DATABASE_URL", "postgresql://svc_orders:svc_orders_secret_pass@localhost:5432/cartpilot"))
    database_pos_url: str = os.getenv("DATABASE_POS_URL", os.getenv("DATABASE_URL", "postgresql://svc_pos:svc_pos_secret_pass@localhost:5432/cartpilot"))
    database_market_url: str = os.getenv("DATABASE_MARKET_URL", os.getenv("DATABASE_URL", "postgresql://svc_worker_market:svc_worker_market_secret_pass@localhost:5432/cartpilot"))

    # Streams & Topics
    events_stream: str = "cp.events"
    dlq_stream: str = "cp.dlq"
    max_stream_length: int = 1_000_000

    # Consumer Groups
    market_indexer_group: str = "cp_market_indexer_group"
    notifier_group: str = "cp_notifier_group"
    inventory_consumer_group: str = "cp_inventory_consumer_group"
    catalog_consumer_group: str = "cp_catalog_consumer_group"

    # DLQ Threshold
    max_retries_before_dlq: int = 5

    # Intervals
    dispatcher_poll_seconds: float = 0.5  # 500ms poll for <3s latency SLA
    heartbeat_interval_seconds: float = 5.0
    expiry_interval_seconds: float = 30.0
    markdown_revert_interval_seconds: float = 60.0
    ops_scan_interval_seconds: float = 60.0
    reconcile_interval_seconds: float = 86400.0
    embeddings_interval_seconds: float = 86400.0


_settings: WorkerSettings = None


def get_worker_settings() -> WorkerSettings:
    global _settings
    if _settings is None:
        _settings = WorkerSettings()
    return _settings
