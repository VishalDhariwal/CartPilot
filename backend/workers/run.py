import logging
import signal
import sys
import time
from typing import NoReturn

from backend.workers.outbox_worker import process_outbox_batch
from backend.workers.reconcile_job import run_scheduled_reconciliation
from backend.workers.reservation_expiry import process_expired_reservations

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


def run_worker_loop():
    logger.info("🚀 CartPilot Unified Worker Process Started")

    last_outbox_time = 0.0
    last_expiry_time = 0.0
    last_reconcile_time = 0.0

    OUTBOX_INTERVAL = 1.0        # Every 1 second
    EXPIRY_INTERVAL = 30.0       # Every 30 seconds
    RECONCILE_INTERVAL = 86400.0 # Nightly (24 hours)

    while _running:
        now = time.time()

        # 1. Outbox loop (every 1s)
        if now - last_outbox_time >= OUTBOX_INTERVAL:
            try:
                processed = process_outbox_batch(batch_size=100)
                if processed > 0:
                    logger.debug(f"Outbox worker processed {processed} events")
            except Exception as e:
                logger.error(f"Error in outbox worker loop: {e}")
            last_outbox_time = now

        # 2. Reservation expiry loop (every 30s)
        if now - last_expiry_time >= EXPIRY_INTERVAL:
            try:
                expired = process_expired_reservations(batch_size=200)
                if expired > 0:
                    logger.info(f"Released {expired} expired reservations")
            except Exception as e:
                logger.error(f"Error in reservation expiry loop: {e}")
            last_expiry_time = now

        # 3. Nightly reconciliation check
        if now - last_reconcile_time >= RECONCILE_INTERVAL:
            try:
                run_scheduled_reconciliation()
            except Exception as e:
                logger.error(f"Error in reconciliation worker loop: {e}")
            last_reconcile_time = now

        time.sleep(0.5)

    logger.info("🛑 CartPilot Unified Worker Process Stopped cleanly.")


if __name__ == "__main__":
    run_worker_loop()
