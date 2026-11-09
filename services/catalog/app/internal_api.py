"""
services.catalog.app.internal_api
Internal Price Changes & Product Configuration API (Spec 17 §4.5, §4.7 Track C2)

Internal endpoints for Ops Agent, automated markdown engines, and cross-service price manipulation.
All calls carry service context and are idempotent by action_id.
"""

from datetime import datetime, timedelta, timezone
import logging
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from cartpilot_common.db import transaction, system_transaction
from cartpilot_common.outbox import emit
from cartpilot_common.ids import new_id

logger = logging.getLogger("cartpilot.catalog.internal_api")

router = APIRouter(prefix="/internal", tags=["Internal Catalog"])


class PriceChangeRequest(BaseModel):
    action_id: str
    tenant_id: str
    store_id: str
    product_id: str
    new_price_paise: Optional[int] = Field(None, ge=1)
    detector_type: Optional[str] = "ops_markdown"
    duration_days: Optional[int] = 3
    revert: bool = False


class BulkPriceItem(BaseModel):
    product_id: str
    price_paise: int = Field(..., ge=1)
    online_price_paise: Optional[int] = Field(None, ge=1)


class InternalBulkPriceRequest(BaseModel):
    tenant_id: str
    store_id: str
    updates: List[BulkPriceItem]


@router.post("/price-changes")
def apply_or_revert_price_change(req: PriceChangeRequest):
    """
    Applies or reverts an automated markdown/price change (Spec 17 §4.5, §4.7).
    Idempotent by action_id.
    """
    with transaction(tenant_id=req.tenant_id, store_id=req.store_id) as conn:
        with conn.cursor() as cur:
            # Check existing price_change by action_id
            cur.execute(
                """
                SELECT id, action_id, old_price_paise, new_price_paise,
                       old_online_price_paise, new_online_price_paise, revert_status
                FROM price_changes
                WHERE action_id = %s;
                """,
                (req.action_id,),
            )
            existing = cur.fetchone()

            if req.revert:
                # Revert logic
                if not existing:
                    return {"status": "skipped", "message": f"No price change found for action {req.action_id}"}

                if existing["revert_status"] == "reverted":
                    return {"status": "ok", "message": "Already reverted", "action_id": req.action_id}

                # Restore previous prices
                old_p = existing["old_price_paise"]
                old_op = existing["old_online_price_paise"]

                cur.execute(
                    """
                    UPDATE store_products
                    SET price_paise = %s,
                        online_price_paise = %s,
                        markdown_until = NULL,
                        markdown_reason = NULL,
                        updated_at = now()
                    WHERE store_id = %s AND product_id = %s
                    RETURNING price_unit_qty;
                    """,
                    (old_p, old_op, req.store_id, req.product_id),
                )
                sp_row = cur.fetchone()
                unit_qty = sp_row["price_unit_qty"] if sp_row else 1

                # Record in price_history
                cur.execute(
                    """
                    INSERT INTO price_history (tenant_id, store_id, product_id, price_paise, price_unit_qty, valid_from)
                    VALUES (%s, %s, %s, %s, %s, now());
                    """,
                    (req.tenant_id, req.store_id, req.product_id, old_p, unit_qty),
                )

                # Mark price_change reverted
                cur.execute(
                    """
                    UPDATE price_changes
                    SET revert_status = 'reverted', reverted_at = now()
                    WHERE action_id = %s;
                    """,
                    (req.action_id,),
                )

                # Emit listing and store_product update events
                emit(
                    conn,
                    "store_product",
                    f"{req.store_id}:{req.product_id}",
                    "catalog.store_product.updated",
                    {
                        "store_id": req.store_id,
                        "tenant_id": req.tenant_id,
                        "product_id": req.product_id,
                        "price_paise": old_p,
                        "online_price_paise": old_op,
                    },
                    schema="catalog",
                )
                emit(
                    conn,
                    "listing",
                    f"{req.store_id}:{req.product_id}",
                    "catalog.listing_updated",
                    {
                        "store_id": req.store_id,
                        "tenant_id": req.tenant_id,
                        "product_id": req.product_id,
                        "price_paise": old_p,
                        "online_price_paise": old_op,
                    },
                    schema="catalog",
                )

                return {"status": "reverted", "action_id": req.action_id, "restored_price_paise": old_p}

            else:
                # Apply price change
                if existing:
                    return {"status": "ok", "message": "Already applied", "action_id": req.action_id}

                if req.new_price_paise is None:
                    raise HTTPException(status_code=400, detail="new_price_paise is required when applying price change")

                cur.execute(
                    """
                    SELECT price_paise, online_price_paise, cost_paise, price_unit_qty
                    FROM store_products
                    WHERE store_id = %s AND product_id = %s
                    FOR UPDATE;
                    """,
                    (req.store_id, req.product_id),
                )
                sp_row = cur.fetchone()
                if not sp_row:
                    raise HTTPException(status_code=404, detail=f"Product {req.product_id} not found in store {req.store_id}")

                old_price = sp_row["price_paise"]
                old_online = sp_row["online_price_paise"]
                cost_paise = sp_row["cost_paise"]
                unit_qty = sp_row["price_unit_qty"] or 1

                pc_id = new_id("pc")
                days = max(1, req.duration_days or 3)
                until_dt = datetime.now(timezone.utc) + timedelta(days=days)

                cur.execute(
                    """
                    INSERT INTO price_changes (
                        id, tenant_id, store_id, product_id, action_id,
                        old_price_paise, new_price_paise,
                        old_online_price_paise, new_online_price_paise,
                        cost_paise, reason, started_at, ends_at, revert_status
                    ) VALUES (
                        %s, %s, %s, %s, %s,
                        %s, %s, %s, %s,
                        %s, %s, now(), %s, 'active'
                    );
                    """,
                    (
                        pc_id,
                        req.tenant_id,
                        req.store_id,
                        req.product_id,
                        req.action_id,
                        old_price,
                        req.new_price_paise,
                        old_online,
                        req.new_price_paise,
                        cost_paise,
                        f"ops_markdown_{req.detector_type}",
                        until_dt,
                    ),
                )

                cur.execute(
                    """
                    UPDATE store_products
                    SET price_paise = %s,
                        online_price_paise = %s,
                        markdown_until = %s,
                        markdown_reason = %s,
                        updated_at = now()
                    WHERE store_id = %s AND product_id = %s;
                    """,
                    (
                        req.new_price_paise,
                        req.new_price_paise,
                        until_dt,
                        f"ops_{req.detector_type}",
                        req.store_id,
                        req.product_id,
                    ),
                )

                # Record in price_history
                cur.execute(
                    """
                    INSERT INTO price_history (tenant_id, store_id, product_id, price_paise, price_unit_qty, valid_from)
                    VALUES (%s, %s, %s, %s, %s, now());
                    """,
                    (req.tenant_id, req.store_id, req.product_id, req.new_price_paise, unit_qty),
                )

                # Emit events
                emit(
                    conn,
                    "store_product",
                    f"{req.store_id}:{req.product_id}",
                    "catalog.store_product.updated",
                    {
                        "store_id": req.store_id,
                        "tenant_id": req.tenant_id,
                        "product_id": req.product_id,
                        "price_paise": req.new_price_paise,
                    },
                    schema="catalog",
                )
                emit(
                    conn,
                    "listing",
                    f"{req.store_id}:{req.product_id}",
                    "catalog.listing_updated",
                    {
                        "store_id": req.store_id,
                        "tenant_id": req.tenant_id,
                        "product_id": req.product_id,
                        "price_paise": req.new_price_paise,
                    },
                    schema="catalog",
                )

                return {
                    "status": "applied",
                    "action_id": req.action_id,
                    "price_change_id": pc_id,
                    "new_price_paise": req.new_price_paise,
                    "ends_at": until_dt.isoformat(),
                }


@router.post("/products/bulk-prices")
def internal_bulk_update_prices(req: InternalBulkPriceRequest):
    """
    Direct internal bulk price change.
    """
    with transaction(tenant_id=req.tenant_id, store_id=req.store_id) as conn:
        with conn.cursor() as cur:
            updated_pids = []
            for item in req.updates:
                cur.execute(
                    """
                    UPDATE store_products
                    SET price_paise = %s,
                        online_price_paise = COALESCE(%s, online_price_paise),
                        updated_at = now()
                    WHERE store_id = %s AND product_id = %s
                    RETURNING price_unit_qty;
                    """,
                    (item.price_paise, item.online_price_paise, req.store_id, item.product_id),
                )
                row = cur.fetchone()
                if row:
                    unit_qty = row["price_unit_qty"] or 1
                    cur.execute(
                        """
                        INSERT INTO price_history (tenant_id, store_id, product_id, price_paise, price_unit_qty, valid_from)
                        VALUES (%s, %s, %s, %s, %s, now());
                        """,
                        (req.tenant_id, req.store_id, item.product_id, item.price_paise, unit_qty),
                    )
                    emit(
                        conn,
                        "store_product",
                        f"{req.store_id}:{item.product_id}",
                        "catalog.store_product.updated",
                        {"store_id": req.store_id, "tenant_id": req.tenant_id, "product_id": item.product_id, "price_paise": item.price_paise},
                        schema="catalog",
                    )
                    emit(
                        conn,
                        "listing",
                        f"{req.store_id}:{item.product_id}",
                        "catalog.listing_updated",
                        {"store_id": req.store_id, "tenant_id": req.tenant_id, "product_id": item.product_id, "price_paise": item.price_paise},
                        schema="catalog",
                    )
                    updated_pids.append(item.product_id)

            return {"status": "ok", "updated_count": len(updated_pids), "product_ids": updated_pids}
