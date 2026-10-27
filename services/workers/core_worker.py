"""
Core Worker (Spec 16 §5 & Track 4).
Executes periodic business background operations:
- Reservation expiry (every 30s)
- Scheduled Ops Agent scans (every 60s)
- Markdown reversions (every 60s)
- Nightly inventory reconciliation (every 24h)
- Catalog embeddings precomputation (daily)
"""

import json
import logging
import time
from typing import Dict

from .base import is_running, record_heartbeat
from .config import get_worker_settings
from backend.workers.reservation_expiry import process_expired_reservations
from backend.workers.reconcile_job import run_scheduled_reconciliation
from backend.workers.run import process_scheduled_ops_scans, process_markdown_reversions

logger = logging.getLogger("cartpilot.workers.core")


def run_core_worker_loop() -> None:
    """
    Main loop for CartPilot Core Worker.
    """
    settings = get_worker_settings()
    logger.info("🚀 CartPilot Core Worker Started")

    last_expiry_time = 0.0
    last_markdown_revert_time = 0.0
    last_ops_scan_check_time = 0.0
    last_reconcile_time = 0.0
    last_embeddings_time = 0.0
    last_heartbeat_time = 0.0

    last_expired_count = 0
    last_store_scan_time: Dict[str, float] = {}

    while is_running():
        now = time.time()

        # 1. Reservation expiry (every 30s)
        if now - last_expiry_time >= settings.expiry_interval_seconds:
            try:
                expired = process_expired_reservations(batch_size=200)
                last_expired_count = expired
                if expired > 0:
                    logger.info(f"Released {expired} expired reservations")
            except Exception as e:
                logger.error(f"Error in reservation expiry: {e}")
            last_expiry_time = now

        # 2. Markdown reversions (every 60s)
        if now - last_markdown_revert_time >= settings.markdown_revert_interval_seconds:
            try:
                process_markdown_reversions()
            except Exception as e:
                logger.error(f"Error in markdown reversions: {e}")
            last_markdown_revert_time = now

        # 3. Scheduled Ops Agent scans (every 60s)
        if now - last_ops_scan_check_time >= settings.ops_scan_interval_seconds:
            try:
                process_scheduled_ops_scans(last_store_scan_time)
            except Exception as e:
                logger.error(f"Error in scheduled ops scans: {e}")
            last_ops_scan_check_time = now

        # 4. Nightly reconciliation (every 24h)
        if now - last_reconcile_time >= settings.reconcile_interval_seconds:
            try:
                reconciled = run_scheduled_reconciliation()
                logger.info(f"Nightly reconciliation completed across {reconciled} stores")
            except Exception as e:
                logger.error(f"Error in reconciliation: {e}")
            last_reconcile_time = now

        # 5. Recommendation embeddings training (startup and every 24h)
        if last_embeddings_time == 0.0 or (now - last_embeddings_time >= settings.embeddings_interval_seconds):
            try:
                logger.info("Running catalog embeddings precomputation...")
                from backend.recommendations.embedding_engine import precompute_catalog_embeddings
                precompute_catalog_embeddings()
                from backend.recommendations.scalable_engine import train_co_purchase_embeddings
                train_co_purchase_embeddings(min_orders=50)
                logger.info("Catalog embeddings precomputation complete")
            except Exception as emb_err:
                logger.warning(f"Non-blocking embeddings error: {emb_err}")
            last_embeddings_time = now

        # 6. Heartbeat update (every 5s)
        if now - last_heartbeat_time >= settings.heartbeat_interval_seconds:
            record_heartbeat(
                worker_name="core_worker",
                details={
                    "last_expired_holds": last_expired_count,
                    "active_scanned_stores": len(last_store_scan_time),
                },
                db_url=settings.database_core_url,
            )
            last_heartbeat_time = now

        time.sleep(1.0)

    logger.info("🛑 CartPilot Core Worker Stopped cleanly.")


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    run_core_worker_loop()
