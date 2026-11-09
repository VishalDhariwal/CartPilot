"""
services.inventory.app.routes_inventory
Inventory Stock, Adjustments, Counts, Reconciliation, and Repack endpoints (Spec 17 §5, Track C1)
Prefix: /api/stores/{store_id}/inventory and /api/stores/{store_id}/counts
"""

from datetime import datetime
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, Path, Query
from pydantic import BaseModel, Field

from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction
from cartpilot_common.errors import NotFoundError, PlatformError
from cartpilot_common.ids import new_id
from cartpilot_common.availability import compute_availability
from services.inventory.app.reconcile import run_store_reconciliation
from services.inventory.app.service import adjust_to_count, record_movement, repack_stock

router = APIRouter(prefix="/api/stores/{store_id}/inventory", tags=["Store Inventory"])
counts_router = APIRouter(prefix="/api/stores/{store_id}/counts", tags=["Physical Counts"])


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class RepackStockRequest(BaseModel):
    packet_product_id: str
    packet_count: int = Field(..., gt=0)
    idempotency_key: str = Field(..., min_length=1)


class StockAdjustmentRequest(BaseModel):
    product_id: str
    qty_delta: int = Field(..., description="Positive for receipts/returns, negative for damage/expiry")
    type: str = Field(..., pattern=r"^(DAMAGE|EXPIRED|RETURN|RECEIPT)$")
    reason: Optional[str] = None
    idempotency_key: str
    unit_cost_paise: Optional[int] = None


class StartCountSessionRequest(BaseModel):
    category_id: Optional[str] = None
    product_ids: Optional[List[str]] = None


class CountLineItem(BaseModel):
    product_id: str
    counted_qty: int = Field(..., ge=0)


class SaveCountLinesRequest(BaseModel):
    lines: List[CountLineItem]


# ---------------------------------------------------------------------------
# Inventory Stock & Movements Endpoints
# ---------------------------------------------------------------------------

@router.get("/stock")
def get_store_stock(
    store_id: str = Path(...),
    q: Optional[str] = Query(None),
    low_only: bool = Query(False),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Returns stock levels for store products, including on_hand, reserved,
    and computed online availability state.
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            query = """
                SELECT
                    sp.product_id,
                    sp.name,
                    sp.brand,
                    sp.ean,
                    sp.unit,
                    sp.price_paise,
                    sp.online_price_paise,
                    sp.listed,
                    sp.active,
                    sp.max_online_qty,
                    sp.online_buffer,
                    sp.pack_options,
                    i.category_id,
                    i.category_name,
                    COALESCE(sl.on_hand, 0) as on_hand,
                    COALESCE(sl.reserved, 0) as reserved
                FROM core.v_store_prices sp
                LEFT JOIN core.v_items i ON i.id = sp.product_id
                LEFT JOIN stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
                WHERE sp.store_id = %s
            """
            params: List[Any] = [store_id]

            if q:
                query += " AND (sp.name ILIKE %s OR sp.ean ILIKE %s OR sp.brand ILIKE %s)"
                term = f"%{q}%"
                params.extend([term, term, term])

            cur.execute(query, tuple(params))
            rows = [dict(r) for r in cur.fetchall()]

    store_settings = store_ctx.store.get("settings") or {}
    items = []
    for r in rows:
        avail = compute_availability(
            store=store_ctx.store,
            store_product=r,
            category=r,
            stock_level={"on_hand": r["on_hand"], "reserved": r["reserved"]},
            product=r,
        )

        if low_only and avail.state not in ("few_left", "out_of_stock"):
            continue

        items.append({
            "product_id": r["product_id"],
            "name": r["name"],
            "brand": r["brand"],
            "ean": r["ean"],
            "unit": r["unit"],
            "price_paise": r["price_paise"],
            "online_price_paise": r["online_price_paise"],
            "listed": r["listed"],
            "active": r["active"],
            "on_hand": r["on_hand"],
            "reserved": r["reserved"],
            "available_qty": avail.available_qty,
            "availability_state": avail.state,
            "category_id": r["category_id"],
            "category_name": r["category_name"],
        })

    return {"stock": items, "total": len(items)}


@router.get("/movements")
def get_store_movements(
    store_id: str = Path(...),
    product_id: Optional[str] = Query(None),
    type: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Paginated append-only movement ledger for the store."""
    conditions = ["sm.store_id = %s"]
    params: List[Any] = [store_id]

    if product_id:
        conditions.append("sm.product_id = %s")
        params.append(product_id)
    if type:
        conditions.append("sm.type = %s")
        params.append(type)

    where_clause = " AND ".join(conditions)

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(f"SELECT COUNT(*) FROM stock_movements sm WHERE {where_clause};", tuple(params))
            total = cur.fetchone()["count"]

            query = f"""
                SELECT
                    sm.id, sm.product_id, sm.qty_delta, sm.type, sm.batch_id,
                    sm.unit_cost_paise, sm.cost_unit_qty, sm.ref_type, sm.ref_id,
                    sm.reason, sm.actor_type, sm.actor_id, sm.idempotency_key,
                    sm.prev_hash, sm.hash, sm.created_at, sm.occurred_at,
                    p.name as product_name, p.unit
                FROM stock_movements sm
                JOIN core.v_items p ON p.id = sm.product_id
                WHERE {where_clause}
                ORDER BY sm.created_at DESC, sm.id DESC
                LIMIT %s OFFSET %s;
            """
            cur.execute(query, tuple(params + [limit, offset]))
            movements = [dict(r) for r in cur.fetchall()]

    return {"total": total, "limit": limit, "offset": offset, "movements": movements}


@router.post("/adjustments")
def create_stock_adjustment(
    req: StockAdjustmentRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Manual stock adjustments (DAMAGE, EXPIRED, RETURN, RECEIPT).
    Requires manager or owner role.
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        movement = record_movement(
            conn,
            tenant_id=store_ctx.tenant_id,
            store_id=store_id,
            product_id=req.product_id,
            qty_delta=req.qty_delta,
            type=req.type,
            idempotency_key=req.idempotency_key,
            actor_type="user",
            actor_id=store_ctx.user_id,
            reason=req.reason,
            unit_cost_paise=req.unit_cost_paise,
            allow_negative=(req.type in ("DAMAGE", "EXPIRED")),
        )

    return {"message": "Stock adjustment recorded", "movement": movement}


# ---------------------------------------------------------------------------
# Physical Count Sessions Endpoints
# ---------------------------------------------------------------------------

@router.post("/counts")
@counts_router.post("")
def start_count_session(
    req: StartCountSessionRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Starts a physical stock count session."""
    session_id = new_id("cnt")
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO count_sessions (id, tenant_id, store_id, status, created_by)
                VALUES (%s, %s, %s, 'open', %s)
                RETURNING *;
                """,
                (session_id, store_ctx.tenant_id, store_id, store_ctx.user_id),
            )
            session = cur.fetchone()

    return {"message": "Count session opened", "session": dict(session)}


@router.post("/counts/{session_id}/lines")
@counts_router.post("/{session_id}/lines")
def save_count_lines(
    req: SaveCountLinesRequest,
    session_id: str = Path(...),
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Saves counted shelf quantities for a session (saved, not yet applied)."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT status FROM count_sessions WHERE id = %s AND store_id = %s;",
                (session_id, store_id),
            )
            sess = cur.fetchone()
            if not sess:
                raise NotFoundError("Count session not found")
            if sess["status"] != "open":
                raise PlatformError("Count session is not open for saving lines", code="SESSION_NOT_OPEN")

            for item in req.lines:
                line_id = new_id("line")
                cur.execute(
                    """
                    INSERT INTO count_lines (id, session_id, tenant_id, product_id, counted_qty)
                    VALUES (%s, %s, %s, %s, %s)
                    ON CONFLICT (session_id, product_id)
                    DO UPDATE SET counted_qty = EXCLUDED.counted_qty;
                    """,
                    (line_id, session_id, store_ctx.tenant_id, item.product_id, item.counted_qty),
                )

    return {"message": f"Saved {len(req.lines)} count lines"}


@router.post("/counts/{session_id}/apply")
@counts_router.post("/{session_id}/apply")
def apply_count_session(
    session_id: str = Path(...),
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Applies counted quantities in one transaction:
    - Calls adjust_to_count per line
    - Updates expected_on_hand_at_apply and delta
    - Marks session as applied
    """
    variances = []
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT status FROM count_sessions WHERE id = %s AND store_id = %s FOR UPDATE;",
                (session_id, store_id),
            )
            sess = cur.fetchone()
            if not sess:
                raise NotFoundError("Count session not found")
            if sess["status"] != "open":
                raise PlatformError("Count session already processed", code="SESSION_NOT_OPEN")

            cur.execute(
                """
                SELECT cl.id, cl.product_id, cl.counted_qty, COALESCE(sl.on_hand, 0) as current_on_hand
                FROM count_lines cl
                LEFT JOIN stock_levels sl ON sl.store_id = %s AND sl.product_id = cl.product_id
                WHERE cl.session_id = %s
                FOR UPDATE;
                """,
                (store_id, session_id),
            )
            lines = cur.fetchall()

            for line in lines:
                product_id = line["product_id"]
                counted_qty = line["counted_qty"]
                current_on_hand = line["current_on_hand"]
                delta = counted_qty - current_on_hand

                # Execute stock adjustment via inventory service
                mov = adjust_to_count(
                    conn,
                    store_id=store_id,
                    product_id=product_id,
                    counted_qty=counted_qty,
                    actor_type="user",
                    actor_id=store_ctx.user_id,
                    tenant_id=store_ctx.tenant_id,
                    count_session_id=session_id,
                )

                cur.execute(
                    """
                    UPDATE count_lines
                    SET expected_on_hand_at_apply = %s, delta = %s
                    WHERE id = %s;
                    """,
                    (current_on_hand, delta, line["id"]),
                )

                variances.append({
                    "product_id": product_id,
                    "counted_qty": counted_qty,
                    "expected_on_hand": current_on_hand,
                    "delta": delta,
                    "movement_id": mov["id"] if mov else None,
                })

            cur.execute(
                "UPDATE count_sessions SET status = 'applied', applied_at = now() WHERE id = %s;",
                (session_id,),
            )

    return {"message": "Count session applied", "variances": variances}


# ---------------------------------------------------------------------------
# Reconciliation Endpoints
# ---------------------------------------------------------------------------

@router.get("/reconciliation/latest")
def get_latest_reconciliation(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner"})),
):
    """Retrieves the latest reconciliation run for the store (owner only)."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT * FROM reconciliation_runs
                WHERE store_id = %s
                ORDER BY started_at DESC
                LIMIT 1;
                """,
                (store_id,),
            )
            rec = cur.fetchone()
            if not rec:
                return {"reconciliation": None}
    return {"reconciliation": dict(rec)}


@router.post("/reconciliation/run")
def trigger_reconciliation(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner"})),
):
    """Triggers an on-demand reconciliation run for the store (owner only)."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        result = run_store_reconciliation(
            conn,
            tenant_id=store_ctx.tenant_id,
            store_id=store_id,
        )
    return {"message": "Reconciliation completed", "result": result}


@router.post("/repack")
def perform_repack(
    req: RepackStockRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Records a store repacking operation (Spec 09 Section 3.4).
    Transfers bulk stock into pre-packed store packets.
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        out_mvt, in_mvt = repack_stock(
            conn,
            tenant_id=store_ctx.tenant_id,
            store_id=store_id,
            packet_product_id=req.packet_product_id,
            packet_count=req.packet_count,
            actor_type="staff",
            actor_id=store_ctx.user_id,
            idempotency_key=req.idempotency_key,
        )
    return {
        "message": "Stock repacked successfully",
        "repack_out": out_mvt,
        "repack_in": in_mvt,
    }
