import logging
import signal
import sys
import time
from typing import Dict, NoReturn

from services.workers.outbox_worker import process_outbox_batch
from services.workers.reconcile_job import run_scheduled_reconciliation
from services.workers.reservation_expiry import process_expired_reservations

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("cartpilot.worker.main")

_running = True


def handle_shutdown(signum, frame):
    global _running
    logger.info(f"Received signal {signum}. Initiating graceful shutdown...")
    _running = False


signal.signal(signal.SIGINT, handle_shutdown)
signal.signal(signal.SIGTERM, handle_shutdown)


def process_scheduled_ops_scans(last_store_scan_time: Dict[str, float]) -> None:
    """
    Executes scheduled operational scan for all live stores based on policy.scan_interval_minutes (C22).
    Compliant actions are auto-executed per autonomy guardrails.
    """
    try:
        from cartpilot_common.db import system_transaction
        from services.storeops.app.ops.service import get_or_create_policy, scan_and_generate_actions

        now = time.time()
        with system_transaction() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT id, tenant_id FROM stores WHERE status = 'live';")
                stores = cur.fetchall()

            for s in stores:
                store_id = s["id"]
                tenant_id = s["tenant_id"]
                policy = get_or_create_policy(conn, store_id, tenant_id)
                scan_interval_mins = int(policy.get("scan_interval_minutes") or 60)
                scan_interval_secs = scan_interval_mins * 60

                last_scan = last_store_scan_time.get(store_id, 0.0)
                if now - last_scan >= scan_interval_secs:
                    logger.info(f"Running scheduled ops scan for store {store_id}...")
                    try:
                        scan_and_generate_actions(
                            conn,
                            store_id=store_id,
                            tenant_id=tenant_id,
                            auto_execute=True,
                        )
                    except Exception as scan_err:
                        logger.error(f"Scheduled ops scan failed for store {store_id}: {scan_err}")
                    finally:
                        last_store_scan_time[store_id] = now
    except Exception as e:
        logger.error(f"Error in ops scan scheduler: {e}")


def process_markdown_reversions() -> None:
    """
    Periodically checks and reverts active markdowns that have passed ends_at (C6).
    """
    try:
        from cartpilot_common.db import system_transaction
        from services.storeops.app.ops.service import revert_expired_markdowns

        with system_transaction() as conn:
            reverted = revert_expired_markdowns(conn)
            if reverted:
                logger.info(f"Reverted {len(reverted)} expired markdowns")
    except Exception as e:
        logger.error(f"Error in markdown reversion worker: {e}")


def run_worker_loop():
    """
    Delegates to the modern microservices worker architecture in services/workers/ (Track 4).
    """
    logger.info("🚀 Delegating worker loop to services.workers.main.run_all_workers (Track 4)...")
    from services.workers.main import run_all_workers
    run_all_workers()

    logger.info("🛑 CartPilot Unified Worker Process Stopped cleanly.")


if __name__ == "__main__":
    run_worker_loop()
