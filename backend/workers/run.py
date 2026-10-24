import logging
import signal
import sys
import time
from typing import Dict, NoReturn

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


def process_scheduled_ops_scans(last_store_scan_time: Dict[str, float]) -> None:
    """
    Executes scheduled operational scan for all live stores based on policy.scan_interval_minutes (C22).
    Compliant actions are auto-executed per autonomy guardrails.
    """
    try:
        from backend.core.db import transaction
        from backend.ops_agent.service import get_or_create_policy, scan_and_generate_actions

        now = time.time()
        with transaction(bypass_rls=True) as conn:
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
        from backend.core.db import transaction
        from backend.ops_agent.service import revert_expired_markdowns

        with transaction(bypass_rls=True) as conn:
            reverted = revert_expired_markdowns(conn)
            if reverted:
                logger.info(f"Reverted {len(reverted)} expired markdowns")
    except Exception as e:
        logger.error(f"Error in markdown reversion worker: {e}")


def run_worker_loop():
    logger.info("🚀 CartPilot Unified Worker Process Started")

    import json
    last_outbox_time = 0.0
    last_expiry_time = 0.0
    last_reconcile_time = 0.0
    last_markdown_revert_time = 0.0
    last_ops_scan_check_time = 0.0
    last_heartbeat_time = 0.0
    last_embeddings_time = 0.0
    last_store_scan_time: Dict[str, float] = {}

    last_outbox_batch_size = 0
    last_expired_holds = 0
    last_error_msg = ""

    OUTBOX_INTERVAL = 1.0          # Every 1 second
    EXPIRY_INTERVAL = 30.0         # Every 30 seconds
    MARKDOWN_REVERT_INTERVAL = 60.0 # Every 60 seconds
    OPS_SCAN_CHECK_INTERVAL = 60.0 # Every 60 seconds
    HEARTBEAT_INTERVAL = 5.0       # At most every 10 seconds (<=10s)
    RECONCILE_INTERVAL = 86400.0   # Nightly (24 hours)
    EMBEDDINGS_INTERVAL = 86400.0  # Daily (once at start, then every 24h)

    while _running:
        now = time.time()

        # 1. Outbox loop (every 1s)
        if now - last_outbox_time >= OUTBOX_INTERVAL:
            try:
                processed = process_outbox_batch(batch_size=100)
                last_outbox_batch_size = processed
                if processed > 0:
                    logger.debug(f"Outbox worker processed {processed} events")
            except Exception as e:
                last_error_msg = str(e)
                logger.error(f"Error in outbox worker loop: {e}")
            last_outbox_time = now

        # 2. Reservation expiry loop (every 30s)
        if now - last_expiry_time >= EXPIRY_INTERVAL:
            try:
                expired = process_expired_reservations(batch_size=200)
                last_expired_holds = expired
                if expired > 0:
                    logger.info(f"Released {expired} expired reservations")
            except Exception as e:
                last_error_msg = str(e)
                logger.error(f"Error in reservation expiry loop: {e}")
            last_expiry_time = now

        # 3. Markdown reversion loop (every 60s) (Audit C6)
        if now - last_markdown_revert_time >= MARKDOWN_REVERT_INTERVAL:
            process_markdown_reversions()
            last_markdown_revert_time = now

        # 4. Scheduled Ops Agent scan loop (every 60s check against policy) (Audit C22)
        if now - last_ops_scan_check_time >= OPS_SCAN_CHECK_INTERVAL:
            process_scheduled_ops_scans(last_store_scan_time)
            last_ops_scan_check_time = now

        # 5. Nightly reconciliation check
        if now - last_reconcile_time >= RECONCILE_INTERVAL:
            try:
                run_scheduled_reconciliation()
            except Exception as e:
                last_error_msg = str(e)
                logger.error(f"Error in reconciliation worker loop: {e}")
            last_reconcile_time = now

        # 6. Recommendation embeddings training (run once at start, then daily)
        if last_embeddings_time == 0.0 or (now - last_embeddings_time >= EMBEDDINGS_INTERVAL):
            try:
                logger.info("Running catalog embeddings & item2vec model training in worker...")
                from backend.recommendations.embedding_engine import precompute_catalog_embeddings
                precompute_catalog_embeddings()
                from backend.recommendations.scalable_engine import train_co_purchase_embeddings
                train_co_purchase_embeddings(min_orders=50)
                logger.info("Embeddings precomputation complete.")
            except Exception as emb_err:
                logger.warning(f"Non-blocking worker embeddings error: {emb_err}")
            last_embeddings_time = now

        # 7. Worker Heartbeat upsert (every <= 10s)
        if now - last_heartbeat_time >= HEARTBEAT_INTERVAL:
            try:
                from backend.core.db import transaction
                with transaction(bypass_rls=True) as conn:
                    with conn.cursor() as cur:
                        details = {
                            "last_outbox_batch": last_outbox_batch_size,
                            "last_expired_holds": last_expired_holds,
                            "last_error": last_error_msg[:200] if last_error_msg else None,
                        }
                        cur.execute(
                            """
                            INSERT INTO worker_heartbeats (name, last_beat_at, details)
                            VALUES ('main', now(), %s::jsonb)
                            ON CONFLICT (name) DO UPDATE SET
                                last_beat_at = now(),
                                details = EXCLUDED.details;
                            """,
                            (json.dumps(details),),
                        )
            except Exception as hb_err:
                logger.warning(f"Worker heartbeat update failed: {hb_err}")
            last_heartbeat_time = now

        time.sleep(0.5)

    logger.info("🛑 CartPilot Unified Worker Process Stopped cleanly.")


if __name__ == "__main__":
    run_worker_loop()
