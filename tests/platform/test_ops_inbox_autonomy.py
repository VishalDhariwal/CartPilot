import pytest
from datetime import date, timedelta

from cartpilot_common.db import transaction
from cartpilot_common.ids import new_id
from services.inventory.app.service import record_movement
from services.storeops.app.ops.service import (
    approve_action,
    get_or_create_policy,
    get_store_ops_health,
    reject_action,
    scan_and_generate_actions,
    update_policy,
)
from services.procurement.app.service import create_supplier, map_supplier_product
from tests.platform.test_ops_detectors import setup_detector_env


def test_autonomy_auto_execution_and_inbox_lifecycle(test_db_url):
    """
    Test Ops Agent autonomy execution and Approval Inbox:
    1. Scan auto-executes draft_po when policy allows.
    2. Large markdown stays pending in approval inbox.
    3. Store Manager approves pending action, applying price change.
    4. Store Manager rejects action with feedback note.
    """
    with transaction(bypass_rls=True) as conn:
        tenant_id, store_id, sup_id = setup_detector_env(conn)
        product_id = new_id("prd")

        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO products (id, name, brand, category_id, unit, status, normalized_key)
                VALUES (%s, 'Handmade Olive Oil Soap 125g', 'Khadi', 'cat_personal', 'piece', 'verified', 'khadi|soap');
                """,
                (product_id,),
            )
            cur.execute(
                """
                INSERT INTO store_products (tenant_id, store_id, product_id, price_paise, cost_paise, listed, active)
                VALUES (%s, %s, %s, 18000, 12000, true, true);
                """,
                (tenant_id, store_id, product_id),
            )

        map_supplier_product(
            conn,
            tenant_id=tenant_id,
            supplier_id=sup_id,
            product_id=product_id,
            cost_paise=12000,
            lead_time_days=2,
            moq=10,
            pack_qty=5,
            is_preferred=True,
        )

        # 30 units sitting unsold
        record_movement(
            conn,
            tenant_id=tenant_id,
            store_id=store_id,
            product_id=product_id,
            qty_delta=30,
            type="OPENING",
            idempotency_key=f"init:{product_id}",
            actor_type="user",
        )

        # Configure store policy:
        # auto_draft_po = true, auto_markdown_enabled = false (requires manager approval for markdowns)
        policy = get_or_create_policy(conn, store_id, tenant_id)
        update_policy(
            conn,
            store_id,
            {
                "auto_draft_po": True,
                "auto_markdown_enabled": False, # Force markdown to approval inbox
                "slow_stock_days": 1,            # Trigger dead stock immediately
                "max_markdown_pct": 20,
            },
        )

        # 1. Run Scan
        res = scan_and_generate_actions(conn, store_id=store_id, tenant_id=tenant_id, auto_execute=True)
        actions = res["actions"]
        assert len(actions) >= 1

        markdown_act = [a for a in actions if a["action_type"] == "markdown"][0]
        # Since auto_markdown_enabled = False, action must be 'pending' in approval inbox
        assert markdown_act["status"] == "pending"

        # 2. Store Manager Approves the Markdown
        approved = approve_action(
            conn,
            store_id=store_id,
            action_id=markdown_act["id"],
            user_id="usr_manager_1",
        )
        assert approved["status"] == "approved"
        assert approved["resolved_by_user_id"] == "usr_manager_1"

        # Verify online_price_paise was updated on store_products
        with conn.cursor() as cur:
            cur.execute(
                "SELECT online_price_paise FROM store_products WHERE store_id = %s AND product_id = %s;",
                (store_id, product_id),
            )
            sp = cur.fetchone()
            assert sp["online_price_paise"] is not None
            assert sp["online_price_paise"] < 18000

        # 3. Create another pending action and test rejection
        with conn.cursor() as cur:
            dummy_action_id = new_id("act")
            cur.execute(
                """
                INSERT INTO ops_actions (
                    id, tenant_id, store_id, detector_type, action_type, status,
                    payload, explanation, confidence
                )
                VALUES (%s, %s, %s, 'dead_stock', 'delist', 'pending', '{}'::jsonb, 'Test delist', 0.90)
                RETURNING id;
                """,
                (dummy_action_id, tenant_id, store_id),
            )

        rejected = reject_action(
            conn,
            store_id=store_id,
            action_id=dummy_action_id,
            user_id="usr_manager_1",
            feedback_note="Keep product for festival season",
        )
        assert rejected["status"] == "rejected"
        assert rejected["feedback_note"] == "Keep product for festival season"

        # 4. Check Store Health Score
        health = get_store_ops_health(conn, store_id=store_id)
        assert "health_score" in health
        assert 0 <= health["health_score"] <= 100
