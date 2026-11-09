"""
Unified Worker Runner (Spec 16 §5, §6 & Track 4).
Runs all background worker tasks concurrently (dispatcher, market_indexer, notifier, core_worker)
under CP_SERVICE=worker, or dispatches to an individual worker process.
"""

import argparse
import logging
import os
import sys
import threading
import time

from .base import is_running, stop_worker, record_heartbeat
from .config import get_worker_settings
from .dispatcher import run_dispatcher_loop
from .market_indexer import run_market_indexer_loop
from .notifier import run_notifier_loop
from .core_worker import run_core_worker_loop
from .inventory_consumer import run_inventory_consumer_loop
from .catalog_consumer import run_catalog_consumer_loop
from .kafka_consumer import run_kafka_consumer_loop

logger = logging.getLogger("cartpilot.workers.main")


def run_master_heartbeat_loop():
    """Maintains the legacy/top-level 'main' worker heartbeat for compose health checks."""
    settings = get_worker_settings()
    while is_running():
        record_heartbeat(
            worker_name="main",
            details={"status": "healthy", "mode": "unified_workers"},
            db_url=settings.database_url,
        )
        time.sleep(settings.heartbeat_interval_seconds)


def run_all_workers() -> None:
    """
    Executes all background worker loops concurrently in daemon threads
    and waits until a shutdown signal is received.
    """
    logger.info("🚀 Starting CartPilot Unified Worker Supervisor...")

    threads = [
        threading.Thread(target=run_dispatcher_loop, name="worker-dispatcher", daemon=True),
        threading.Thread(target=run_market_indexer_loop, name="worker-market-indexer", daemon=True),
        threading.Thread(target=run_notifier_loop, name="worker-notifier", daemon=True),
        threading.Thread(target=run_core_worker_loop, name="worker-core", daemon=True),
        threading.Thread(target=run_inventory_consumer_loop, name="worker-inventory-consumer", daemon=True),
        threading.Thread(target=run_catalog_consumer_loop, name="worker-catalog-consumer", daemon=True),
        threading.Thread(target=run_kafka_consumer_loop, name="worker-kafka-consumer", daemon=True),
        threading.Thread(target=run_master_heartbeat_loop, name="worker-master-heartbeat", daemon=True),
    ]

    for t in threads:
        t.start()
        logger.info(f"  • Spawned background thread: {t.name}")

    try:
        while is_running():
            time.sleep(0.5)
            # Check if any thread crashed unexpectedly
            for t in threads:
                if not t.is_alive() and is_running():
                    logger.warning(f"Thread {t.name} exited unexpectedly.")
    except KeyboardInterrupt:
        logger.info("Keyboard interrupt received.")
    finally:
        stop_worker()
        logger.info("Waiting for worker threads to shut down gracefully...")
        for t in threads:
            t.join(timeout=2.0)
        logger.info("🛑 CartPilot Unified Worker Supervisor exited cleanly.")


def main():
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    )

    parser = argparse.ArgumentParser(description="CartPilot Background Worker Runner")
    parser.add_argument(
        "--worker",
        choices=["all", "dispatcher", "market", "notifier", "core", "inventory", "catalog"],
        default="all",
        help="Specify which worker to run (default: all)",
    )
    args = parser.parse_args()

    svc = os.getenv("CP_SERVICE", "worker").lower().strip()

    if args.worker == "dispatcher" or svc == "worker-dispatcher":
        run_dispatcher_loop()
    elif args.worker == "market" or svc == "worker-market":
        run_market_indexer_loop()
    elif args.worker == "notifier" or svc == "worker-notifier":
        run_notifier_loop()
    elif args.worker == "core" or svc == "worker-core":
        run_core_worker_loop()
    elif args.worker == "inventory" or svc == "worker-inventory":
        run_inventory_consumer_loop()
    elif args.worker == "catalog" or svc == "worker-catalog":
        run_catalog_consumer_loop()
    else:
        run_all_workers()


if __name__ == "__main__":
    main()
