import logging
from cartpilot_common.db import system_transaction, transaction
from services.inventory.app.reconcile import run_store_reconciliation

logger = logging.getLogger("cartpilot.worker.reconcile")


def run_scheduled_reconciliation() -> int:
    """
    Executes nightly inventory reconciliation across all registered stores.
    Verifies I1, I2, and I8 invariants.
    """
    with system_transaction() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT id, tenant_id, name FROM stores;")
            stores = cur.fetchall()

    logger.info(f"Starting scheduled reconciliation across {len(stores)} stores...")
    reconciled_count = 0

    for store in stores:
        store_id = store["id"]
        tenant_id = store["tenant_id"]
        store_name = store["name"]

        try:
            with transaction(tenant_id=tenant_id) as conn:
                res = run_store_reconciliation(
                    conn,
                    tenant_id=tenant_id,
                    store_id=store_id,
                )
                status = "OK" if res["ok"] else f"MISMATCH ({len(res['mismatches'])} issues)"
                logger.info(f"Reconciled store {store_name} ({store_id}): {status}")
                reconciled_count += 1
        except Exception as e:
            logger.error(f"Error reconciling store {store_id}: {e}")

    return reconciled_count
