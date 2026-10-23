import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from backend.core.db import transaction
from backend.core.errors import ConflictError, NotFoundError, PlatformError
from backend.core.ids import new_id
from backend.core.outbox import emit
from backend.inventory.service import post_movement
from backend.marketplace.listing_index import refresh_listing
from backend.ops_agent.detectors import detect_store_anomalies
from backend.procurement.service import create_purchase_order

logger = logging.getLogger("cartpilot.ops_agent")


def get_or_create_policy(conn, store_id: str, tenant_id: str) -> Dict[str, Any]:
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM ops_policies WHERE store_id = %s;", (store_id,))
        policy = cur.fetchone()
        if not policy:
            cur.execute(
                """
                INSERT INTO ops_policies (
                    store_id, tenant_id, auto_draft_po, auto_approve_po, max_po_amount_paise,
                    auto_markdown_enabled, max_markdown_pct, slow_stock_days, dead_stock_days, near_expiry_days,
                    action_cooldown_days, markdown_duration_days, min_margin_pct, service_level_z,
                    review_period_days, dead_stock_min_units, dead_stock_min_value_paise, slow_markdown_pct,
                    dead_markdown_pct, expiry_markdown_min_share, scan_interval_minutes
                )
                VALUES (
                    %s, %s, true, false, 5000000,
                    true, 20, 30, 60, 20,
                    7, 14, 10, 1.65,
                    7, 5, 50000, 10,
                    20, 0.50, 60
                )
                RETURNING *;
                """,
                (store_id, tenant_id),
            )
            policy = cur.fetchone()
        return dict(policy)


def update_policy(conn, store_id: str, updates: Dict[str, Any]) -> Dict[str, Any]:
    allowed_keys = {
        "auto_draft_po",
        "auto_approve_po",
        "max_po_amount_paise",
        "auto_markdown_enabled",
        "max_markdown_pct",
        "slow_stock_days",
        "dead_stock_days",
        "near_expiry_days",
        "action_cooldown_days",
        "markdown_duration_days",
        "min_margin_pct",
        "service_level_z",
        "review_period_days",
        "dead_stock_min_units",
        "dead_stock_min_value_paise",
        "slow_markdown_pct",
        "dead_markdown_pct",
        "expiry_markdown_min_share",
        "scan_interval_minutes",
        "expiry_markdown_pct_near",
        "expiry_markdown_pct_final",
        "expiry_final_days",
        "min_copurchase_count",
    }
    set_clauses = []
    params = []
    for k, v in updates.items():
        if k in allowed_keys and v is not None:
            set_clauses.append(f"{k} = %s")
            params.append(v)

    if not set_clauses:
        return {}

    params.append(store_id)
    with conn.cursor() as cur:
        cur.execute(
            f"UPDATE ops_policies SET {', '.join(set_clauses)}, updated_at = now() WHERE store_id = %s RETURNING *;",
            tuple(params),
        )
        row = cur.fetchone()
        return dict(row) if row else {}


def scan_and_generate_actions(
    conn,
    *,
    store_id: str,
    tenant_id: str,
    auto_execute: bool = False,
) -> Dict[str, Any]:
    """
    Executes an operational scan for a store (C1, C2, C6, C22):
    - Runs all anomaly detectors.
    - Evaluates store autonomy policies.
    - Auto-executes compliant actions ONLY when auto_execute=True and guardrails pass.
    - Posts remaining actions to the Ops Agent Approval Inbox (status='pending').
    - Manual scans default to auto_execute=False.
    """
    policy = get_or_create_policy(conn, store_id, tenant_id)
    detected_proposals = detect_store_anomalies(conn, store_id=store_id, tenant_id=tenant_id, policy=policy)

    auto_draft_po = bool(policy.get("auto_draft_po", True))
    auto_markdown = bool(policy.get("auto_markdown_enabled", True))
    max_markdown_pct = int(policy.get("max_markdown_pct", 20))
    markdown_duration_days = int(policy.get("markdown_duration_days", 14))

    created_actions = []
    executed_count = 0
    pending_count = 0

    with conn.cursor() as cur:
        for p in detected_proposals:
            action_id = new_id("act")
            action_type = p["action_type"]
            detector_type = p["detector_type"]
            payload = p["payload"]
            explanation = p["explanation"]
            confidence = p["confidence"]
            impact = p["impact_estimate"]
            can_auto = bool(p.get("can_auto_execute", False))

            should_auto_execute = False
            executed_note = None

            # Check Autonomy Guardrails (C6, C9, C13)
            if auto_execute and can_auto:
                if action_type == "draft_po" and auto_draft_po:
                    try:
                        po = create_purchase_order(
                            conn,
                            tenant_id=tenant_id,
                            store_id=store_id,
                            supplier_id=payload["supplier_id"],
                            items=[{
                                "product_id": payload["product_id"],
                                "order_qty": payload["order_qty"],
                                "unit_cost_paise": payload["unit_cost_paise"],
                            }],
                            notes=f"Auto-drafted by Ops Agent: {explanation}",
                        )
                        payload["created_po_id"] = po["id"]
                        payload["created_po_number"] = po["po_number"]
                        should_auto_execute = True
                        executed_note = f"Draft Purchase Order {po['po_number']} automatically created"
                    except Exception as e:
                        logger.error(f"Auto-draft PO failed: {e}")

                elif action_type == "markdown" and auto_markdown:
                    discount_pct = int(payload.get("discount_pct", 0))
                    if discount_pct <= max_markdown_pct:
                        pid = payload["product_id"]
                        base_price = payload.get("base_price_paise") or payload["current_price_paise"]
                        new_price = payload["new_price_paise"]
                        curr_online_price = payload.get("current_price_paise")
                        duration_days = int(payload.get("markdown_duration_days", markdown_duration_days))

                        # Record in price_changes table (C6)
                        price_change_id = new_id("pc")
                        cur.execute(
                            """
                            INSERT INTO price_changes (
                                id, tenant_id, store_id, product_id, action_id,
                                old_price_paise, new_price_paise,
                                old_online_price_paise, new_online_price_paise,
                                cost_paise, reason, started_at, ends_at, revert_status
                            )
                            VALUES (
                                %s, %s, %s, %s, %s,
                                %s, %s, %s, %s,
                                %s, %s, now(), now() + (%s * interval '1 day'), 'active'
                            );
                            """,
                            (
                                price_change_id,
                                tenant_id,
                                store_id,
                                pid,
                                action_id,
                                base_price,
                                new_price,
                                curr_online_price,
                                new_price,
                                payload.get("cost_paise"),
                                f"ops_markdown_{detector_type}",
                                duration_days,
                            ),
                        )

                        # Update store_products
                        cur.execute(
                            """
                            UPDATE store_products
                            SET online_price_paise = %s, updated_at = now()
                            WHERE store_id = %s AND product_id = %s;
                            """,
                            (new_price, store_id, pid),
                        )
                        refresh_listing(conn, store_id=store_id, product_id=pid)
                        payload["price_change_id"] = price_change_id
                        should_auto_execute = True
                        executed_note = f"Promotional markdown of {discount_pct}% applied automatically for {duration_days} days"

            status = "executed" if should_auto_execute else "pending"

            # Insert into ops_actions (respecting partial unique constraint)
            try:
                cur.execute(
                    """
                    INSERT INTO ops_actions (
                        id, tenant_id, store_id, detector_type, action_type, status,
                        payload, explanation, confidence, impact_estimate, feedback_note,
                        resolved_at
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (store_id, (payload->>'product_id'), detector_type) WHERE status = 'pending'
                    DO NOTHING
                    RETURNING *;
                    """,
                    (
                        action_id,
                        tenant_id,
                        store_id,
                        detector_type,
                        action_type,
                        status,
                        cur.mogrify("%s", (payload,)).decode().strip("'"),
                        explanation,
                        confidence,
                        cur.mogrify("%s", (impact,)).decode().strip("'"),
                        executed_note,
                        datetime.now(timezone.utc) if should_auto_execute else None,
                    ),
                )
                row = cur.fetchone()
                if row:
                    created_actions.append(dict(row))
                    if should_auto_execute:
                        executed_count += 1
                    else:
                        pending_count += 1

                    emit(
                        conn,
                        aggregate_type="ops_action",
                        aggregate_id=action_id,
                        event_type="ops.action_generated",
                        payload={"store_id": store_id, "action_type": action_type, "status": status},
                    )
            except Exception as e:
                logger.warning(f"Skipping duplicate ops action insertion: {e}")

    return {
        "scanned_at": datetime.now(timezone.utc).isoformat(),
        "total_detected": len(detected_proposals),
        "auto_executed": executed_count,
        "pending_approval": pending_count,
        "actions": created_actions,
    }


def approve_action(
    conn,
    *,
    store_id: str,
    action_id: str,
    user_id: str,
) -> Dict[str, Any]:
    """
    Store Manager manually approves an action in the approval inbox.
    Executes the underlying service change and records active price change or ledger write-off.
    """
    with conn.cursor() as cur:
        cur.execute(
            "SELECT * FROM ops_actions WHERE id = %s AND store_id = %s FOR UPDATE;",
            (action_id, store_id),
        )
        act = cur.fetchone()
        if not act:
            raise NotFoundError(f"Action '{action_id}' not found")
        if act["status"] != "pending":
            raise ConflictError(f"Action is already '{act['status']}'")

        act = dict(act)
        action_type = act["action_type"]
        detector_type = act["detector_type"]
        payload = act["payload"]
        tenant_id = act["tenant_id"]

        # Execute domain action
        if action_type == "draft_po":
            po = create_purchase_order(
                conn,
                tenant_id=tenant_id,
                store_id=store_id,
                supplier_id=payload["supplier_id"],
                items=[{
                    "product_id": payload["product_id"],
                    "order_qty": payload["order_qty"],
                    "unit_cost_paise": payload["unit_cost_paise"],
                }],
                notes=f"Created via Ops Agent approval: {act['explanation']}",
            )
            payload["created_po_id"] = po["id"]
            payload["created_po_number"] = po["po_number"]

        elif action_type == "markdown":
            pid = payload["product_id"]
            new_price = payload["new_price_paise"]
            base_price = payload.get("base_price_paise") or payload["current_price_paise"]
            curr_online_price = payload.get("current_price_paise")
            duration_days = int(payload.get("markdown_duration_days", 14))

            price_change_id = new_id("pc")
            cur.execute(
                """
                INSERT INTO price_changes (
                    id, tenant_id, store_id, product_id, action_id,
                    old_price_paise, new_price_paise,
                    old_online_price_paise, new_online_price_paise,
                    cost_paise, reason, started_at, ends_at, revert_status
                )
                VALUES (
                    %s, %s, %s, %s, %s,
                    %s, %s, %s, %s,
                    %s, %s, now(), now() + (%s * interval '1 day'), 'active'
                );
                """,
                (
                    price_change_id,
                    tenant_id,
                    store_id,
                    pid,
                    action_id,
                    base_price,
                    new_price,
                    curr_online_price,
                    new_price,
                    payload.get("cost_paise"),
                    f"ops_markdown_{detector_type}",
                    duration_days,
                ),
            )

            cur.execute(
                """
                UPDATE store_products
                SET online_price_paise = %s, updated_at = now()
                WHERE store_id = %s AND product_id = %s;
                """,
                (new_price, store_id, pid),
            )
            refresh_listing(conn, store_id=store_id, product_id=pid)
            payload["price_change_id"] = price_change_id

        elif action_type == "write_off_expired":
            pid = payload["product_id"]
            batch_id = payload.get("batch_id")
            batch_number = payload.get("batch_number")
            qty = int(payload.get("current_qty", 0))

            if qty > 0:
                # Record ledger movement with type EXPIRED
                post_movement(
                    conn,
                    tenant_id=tenant_id,
                    store_id=store_id,
                    product_id=pid,
                    qty_delta=-qty,
                    type="EXPIRED",
                    idempotency_key=f"write_off_{action_id}",
                    actor_type="user",
                    actor_id=user_id,
                    reason=f"Write-off expired batch {batch_number}",
                    batch_id=batch_id,
                    unit_cost_paise=payload.get("cost_paise"),
                )
                if batch_id:
                    cur.execute(
                        "UPDATE batches SET current_qty = 0, updated_at = now() WHERE id = %s;",
                        (batch_id,),
                    )
                refresh_listing(conn, store_id=store_id, product_id=pid)

        elif action_type == "fefo_check":
            payload["fefo_confirmed"] = True

        elif action_type == "count_task":
            session_id = new_id("cnt")
            cur.execute(
                """
                INSERT INTO count_sessions (id, tenant_id, store_id, status, created_by)
                VALUES (%s, %s, %s, 'draft', %s);
                """,
                (session_id, tenant_id, store_id, user_id),
            )
            payload["created_count_session_id"] = session_id

        elif action_type == "delist":
            pid = payload["product_id"]
            cur.execute(
                "UPDATE store_products SET listed = false, updated_at = now() WHERE store_id = %s AND product_id = %s;",
                (store_id, pid),
            )
            refresh_listing(conn, store_id=store_id, product_id=pid)

        # Update action status
        cur.execute(
            """
            UPDATE ops_actions
            SET status = 'approved', resolved_at = now(), resolved_by_user_id = %s, payload = %s
            WHERE id = %s
            RETURNING *;
            """,
            (user_id, cur.mogrify("%s", (payload,)).decode().strip("'"), action_id),
        )
        return dict(cur.fetchone())


def reject_action(
    conn,
    *,
    store_id: str,
    action_id: str,
    user_id: str,
    feedback_note: str,
) -> Dict[str, Any]:
    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE ops_actions
            SET status = 'rejected', resolved_at = now(), resolved_by_user_id = %s, feedback_note = %s
            WHERE id = %s AND store_id = %s AND status = 'pending'
            RETURNING *;
            """,
            (user_id, feedback_note, action_id, store_id),
        )
        row = cur.fetchone()
        if not row:
            raise NotFoundError(f"Pending action '{action_id}' not found")
        return dict(row)


def revert_expired_markdowns(
    conn,
    *,
    store_id: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    Finds active price changes where ends_at <= now() and restores the original price (C6).
    Emits outbox event and refreshes marketplace listing.
    """
    reverted_records = []
    store_clause = "AND store_id = %s" if store_id else ""
    params = [store_id] if store_id else []

    with conn.cursor() as cur:
        cur.execute(
            f"""
            SELECT * FROM price_changes
            WHERE revert_status = 'active'
              AND ends_at <= now()
              {store_clause}
            FOR UPDATE;
            """,
            tuple(params),
        )
        expired_changes = [dict(r) for r in cur.fetchall()]

        for pc in expired_changes:
            pcid = pc["id"]
            s_id = pc["store_id"]
            p_id = pc["product_id"]
            old_online = pc["old_online_price_paise"]

            # Revert store_product to previous online price (or NULL to revert to base price)
            cur.execute(
                """
                UPDATE store_products
                SET online_price_paise = %s, updated_at = now()
                WHERE store_id = %s AND product_id = %s;
                """,
                (old_online, s_id, p_id),
            )

            # Update price_changes status
            cur.execute(
                """
                UPDATE price_changes
                SET revert_status = 'reverted', reverted_at = now()
                WHERE id = %s
                RETURNING *;
                """,
                (pcid,),
            )
            reverted = dict(cur.fetchone())
            reverted_records.append(reverted)

            refresh_listing(conn, store_id=s_id, product_id=p_id)

            emit(
                conn,
                aggregate_type="price_change",
                aggregate_id=pcid,
                event_type="ops.price_reverted",
                payload={
                    "store_id": s_id,
                    "product_id": p_id,
                    "reverted_to_paise": old_online,
                },
            )

    return reverted_records


def get_store_ops_health(conn, store_id: str) -> Dict[str, Any]:
    """
    Computes store operational metrics and explainable KPIs from live data (C14).
    - in_stock_rate: listed active SKUs with available > 0 ÷ listed active SKUs
    - stock_value_at_cost_paise: sum(GREATEST(0, on_hand) * cost) for SKUs with known cost
    - skus_missing_cost: count of active SKUs missing cost price
    - dead_stock_value_paise: capital tied up in dead stock
    - expiring_value_paise: value expiring in next near_expiry_days
    - negative_stock_skus: count of SKUs with physical sales exceeding recorded stock
    - pending_actions: count of pending approval actions in inbox
    - health_score: in_stock_rate (concrete, explainable headline percentage)
    """
    with conn.cursor() as cur:
        # Pending actions count in inbox
        cur.execute(
            """
            SELECT
                count(*) FILTER (WHERE status = 'pending') as pending_count,
                count(*) FILTER (WHERE detector_type = 'stockout_risk' AND status = 'pending') as stockout_risks,
                count(*) FILTER (WHERE detector_type = 'dead_stock' AND status = 'pending') as dead_stock_risks,
                count(*) FILTER (WHERE detector_type = 'near_expiry' AND status = 'pending') as near_expiry_risks,
                count(*) FILTER (WHERE detector_type = 'negative_stock' AND status = 'pending') as negative_stock_risks
            FROM ops_actions
            WHERE store_id = %s;
            """,
            (store_id,),
        )
        counts = dict(cur.fetchone())

        # Active SKUs, listed SKUs, available in-stock SKUs, and inventory value at cost
        cur.execute(
            """
            SELECT
                count(DISTINCT sp.product_id) FILTER (WHERE sp.active = true) as total_active_skus,
                count(DISTINCT sp.product_id) FILTER (WHERE sp.active = true AND sp.listed = true) as total_listed_skus,
                count(DISTINCT sp.product_id) FILTER (
                    WHERE sp.active = true
                      AND sp.listed = true
                      AND GREATEST(0, COALESCE(sl.on_hand, 0) - COALESCE(sl.reserved, 0) - COALESCE(sp.online_buffer, 1)) > 0
                ) as in_stock_listed_skus,
                count(DISTINCT sp.product_id) FILTER (WHERE sp.active = true AND COALESCE(sl.on_hand, 0) < 0) as negative_skus,
                count(DISTINCT sp.product_id) FILTER (WHERE sp.active = true AND sp.cost_paise IS NULL) as skus_missing_cost,
                COALESCE(SUM(GREATEST(0, sl.on_hand) * sp.cost_paise) FILTER (WHERE sp.active = true AND sp.cost_paise IS NOT NULL), 0) as stock_value_at_cost_paise
            FROM store_products sp
            LEFT JOIN stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
            WHERE sp.store_id = %s;
            """,
            (store_id,),
        )
        inv = dict(cur.fetchone())

        # Load store policy
        cur.execute("SELECT tenant_id FROM stores WHERE id = %s;", (store_id,))
        s_row = cur.fetchone()
        tenant_id = s_row["tenant_id"] if s_row else ""
        policy = get_or_create_policy(conn, store_id, tenant_id)
        dead_days = int(policy.get("dead_stock_days", 60))
        dead_min_units = int(policy.get("dead_stock_min_units", 5))
        near_expiry_days = int(policy.get("near_expiry_days", 20))

        # Dead stock capital tied up (C10 & C14)
        cur.execute(
            """
            SELECT COALESCE(SUM(GREATEST(0, sl.on_hand) * COALESCE(sp.cost_paise, 0)), 0) as dead_cost_paise
            FROM store_products sp
            LEFT JOIN stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
            LEFT JOIN LATERAL (
                SELECT MAX(created_at) as last_sale_at
                FROM stock_movements sm
                WHERE sm.store_id = sp.store_id AND sm.product_id = sp.product_id AND sm.type IN ('SALE_POS', 'SALE_ONLINE')
            ) ls ON true
            LEFT JOIN LATERAL (
                SELECT MIN(created_at) as first_stock_at
                FROM stock_movements sm2
                WHERE sm2.store_id = sp.store_id AND sm2.product_id = sp.product_id AND sm2.type IN ('OPENING', 'RECEIPT', 'ADJUSTMENT_COUNT', 'TRANSFER_IN')
            ) fs ON true
            WHERE sp.store_id = %s
              AND sp.active = true
              AND sl.on_hand >= %s
              AND (
                (ls.last_sale_at IS NOT NULL AND ls.last_sale_at < (now() - (%s * interval '1 day')))
                OR (ls.last_sale_at IS NULL AND fs.first_stock_at IS NOT NULL AND fs.first_stock_at < (now() - (%s * interval '1 day')))
              );
            """,
            (store_id, dead_min_units, dead_days, dead_days),
        )
        dead_row = cur.fetchone()
        dead_stock_value_paise = int(dead_row["dead_cost_paise"]) if dead_row else 0

        # Expiring stock value in next near_expiry_days
        cur.execute(
            """
            SELECT COALESCE(SUM(b.current_qty * COALESCE(b.cost_paise, sp.cost_paise, 0)), 0) as expiring_cost_paise
            FROM batches b
            JOIN store_products sp ON sp.store_id = b.store_id AND sp.product_id = b.product_id
            WHERE b.store_id = %s
              AND b.current_qty > 0
              AND b.expiry_date >= CURRENT_DATE
              AND b.expiry_date <= (CURRENT_DATE + (%s * interval '1 day'));
            """,
            (store_id, near_expiry_days),
        )
        exp_row = cur.fetchone()
        expiring_value_paise = int(exp_row["expiring_cost_paise"]) if exp_row else 0

    total_active_skus = int(inv.get("total_active_skus", 0))
    total_listed_skus = int(inv.get("total_listed_skus", 0))
    in_stock_listed_skus = int(inv.get("in_stock_listed_skus", 0))
    negative_skus = int(inv.get("negative_skus", 0))
    skus_missing_cost = int(inv.get("skus_missing_cost", 0))
    stock_value_at_cost = int(inv.get("stock_value_at_cost_paise", 0))

    # In-stock rate: listed active SKUs with available > 0 / listed active SKUs
    if total_listed_skus > 0:
        in_stock_rate = round((in_stock_listed_skus / float(total_listed_skus) * 100.0), 1)
    elif total_active_skus > 0:
        in_stock_rate = round((in_stock_listed_skus / float(total_active_skus) * 100.0), 1)
    else:
        in_stock_rate = 100.0

    return {
        "store_id": store_id,
        "health_score": in_stock_rate,  # Explainable headline metric: in-stock rate
        "in_stock_rate": in_stock_rate,
        "total_active_skus": total_active_skus,
        "total_listed_skus": total_listed_skus,
        "in_stock_skus": in_stock_listed_skus,
        "negative_stock_skus": negative_skus,
        "skus_missing_cost": skus_missing_cost,
        "stock_value_at_cost_paise": stock_value_at_cost,
        "inventory_value_paise": stock_value_at_cost,
        "dead_stock_value_paise": dead_stock_value_paise,
        "expiring_value_paise": expiring_value_paise,
        "pending_actions": int(counts.get("pending_count", 0)),
        "pending_actions_count": int(counts.get("pending_count", 0)),
        "stockout_risks_count": int(counts.get("stockout_risks", 0)),
        "dead_stock_count": int(counts.get("dead_stock_risks", 0)),
        "near_expiry_count": int(counts.get("near_expiry_risks", 0)),
        "negative_stock_count": negative_skus,
    }
