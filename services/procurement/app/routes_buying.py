"""
services.procurement.app.routes_buying
Procurement Microservice Buying & Delivery Endpoints (Spec 17 §2.1, §5, Track C3)

Prefix: /api/stores/{store_id}/buying
Shopping list reorder suggestions, deliveries (expected, received, returns),
suppliers summary with multi-source price comparisons, and supplier returns.
"""

from datetime import datetime, timezone
import json
import logging
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, Path
from pydantic import BaseModel, Field

from cartpilot_common.activity import emit as log_activity
from cartpilot_common.availability import compute_availability
from cartpilot_common.db import transaction
from cartpilot_common.errors import NotFoundError, PlatformError
from backend.core.auth import StoreContext, require_store_access
from backend.ops_agent.forecasting import compute_sales_velocity
from services.procurement.app.config import OUTBOX_SCHEMA
from services.procurement.app.service import record_supplier_return

logger = logging.getLogger("cartpilot.procurement.buying")

router = APIRouter(prefix="/api/stores/{store_id}/buying", tags=["Store Buying"])


class SupplierReturnItem(BaseModel):
    product_id: str
    qty: int = Field(..., gt=0)
    unit_cost_paise: int = Field(..., ge=0)
    cost_unit_qty: Optional[int] = 1


class SupplierReturnRequest(BaseModel):
    items: List[SupplierReturnItem] = Field(..., min_length=1)
    note: Optional[str] = None


def _format_qty_helper(qty: int, unit: str) -> str:
    if unit == "piece":
        return f"{qty} pc{'s' if qty != 1 else ''}"
    big = "L" if unit == "ml" else "kg"
    small = "ml" if unit == "ml" else "g"
    if abs(qty) < 1000:
        return f"{qty} {small}"
    v = qty / 1000
    s = f"{v:.1f}" if qty % 100 == 0 else f"{v:.2f}"
    if s.endswith(".0"):
        s = s[:-2]
    return f"{s} {big}"


@router.get("/shopping-list")
def get_shopping_list(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Items needing reorder, grouped by supplier (Spec 11 §10.1).
    Sources:
    1. Pending ops stockout_risk actions
    2. Items that are few_left or out_of_stock with recent sales and no open PO.
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        velocity = compute_sales_velocity(conn, store_id=store_id, days=28)
        with conn.cursor() as cur:
            # 1. Fetch pending ops actions of type stockout_risk
            cur.execute(
                """
                SELECT id, action_type, detector_type, payload
                FROM core.ops_actions
                WHERE store_id = %s AND status = 'pending' AND (action_type = 'draft_po' OR detector_type = 'stockout_risk');
                """,
                (store_id,),
            )
            ops_rows = cur.fetchall()
            ops_by_product = {}
            for row in ops_rows:
                p_load = row["payload"] or {}
                pid = p_load.get("product_id")
                if pid:
                    ops_by_product[pid] = p_load

            # 2. Fetch open POs to avoid duplicate reorders
            cur.execute(
                """
                SELECT DISTINCT poi.product_id
                FROM procurement.po_items poi
                JOIN procurement.purchase_orders po ON po.id = poi.po_id
                WHERE po.store_id = %s AND po.status IN ('draft', 'issued');
                """,
                (store_id,),
            )
            open_po_products = {r["product_id"] for r in cur.fetchall()}

            # 3. Fetch all active listed products with inventory from contract views
            cur.execute(
                """
                SELECT
                    sp.product_id, sp.name, sp.brand, sp.unit,
                    sp.price_paise, sp.price_unit_qty, sp.cost_paise, sp.cost_unit_qty,
                    sp.online_buffer, sp.max_online_qty,
                    sp.pack_options, sp.listed, sp.active,
                    COALESCE(sl.on_hand, 0) AS on_hand,
                    COALESCE(sl.reserved, 0) AS reserved
                FROM catalog.v_store_prices sp
                LEFT JOIN inventory.v_stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
                WHERE sp.store_id = %s AND sp.active = true AND sp.listed = true;
                """,
                (store_id,),
            )
            all_products = [dict(r) for r in cur.fetchall()]

            # 4. Fetch supplier mapping for products
            cur.execute(
                """
                SELECT
                    sprod.product_id, sprod.supplier_id, sprod.cost_paise, sprod.cost_unit_qty,
                    sprod.purchase_unit_label, sprod.purchase_unit_qty, sprod.is_preferred,
                    s.name AS supplier_name, s.phone AS supplier_phone
                FROM procurement.supplier_products sprod
                JOIN procurement.suppliers s ON s.id = sprod.supplier_id
                WHERE sprod.tenant_id = %s;
                """,
                (store_ctx.tenant_id,),
            )
            sup_mappings = cur.fetchall()
            sup_map_by_prod: Dict[str, List[Dict[str, Any]]] = {}
            for sm in sup_mappings:
                pid = sm["product_id"]
                sup_map_by_prod.setdefault(pid, []).append(dict(sm))

    groups_dict: Dict[str, Dict[str, Any]] = {}

    for prod in all_products:
        pid = prod["product_id"]
        on_hand = prod["on_hand"]
        avail = compute_availability(
            store=store_ctx.store,
            store_product=prod,
            category=prod,
            stock_level={"on_hand": prod["on_hand"], "reserved": prod["reserved"]},
            product=prod,
        )

        ops_p = ops_by_product.get(pid)
        v = velocity.get(pid, {})
        ads = float(v.get("ads") or 0.0)

        should_reorder = False
        suggested_qty = 0

        if ops_p:
            should_reorder = True
            suggested_qty = int(ops_p.get("order_qty") or 0)
        elif pid not in open_po_products:
            if avail.state in ("few_left", "out_of_stock") and ads > 0:
                should_reorder = True
                # Suggested 7 days of stock
                suggested_base = int(round(ads * 7))
                if prod["unit"] in ("g", "ml"):
                    # Round up to 5 kg or 10 kg
                    suggested_qty = max(5000, ((suggested_base + 4999) // 5000) * 5000)
                else:
                    suggested_qty = max(1, suggested_base)

        if not should_reorder or suggested_qty <= 0:
            continue

        # Choose preferred supplier or cheapest
        suppliers_for_item = sup_map_by_prod.get(pid, [])
        preferred = next((s for s in suppliers_for_item if s["is_preferred"]), None)
        if not preferred and suppliers_for_item:
            preferred = suppliers_for_item[0]

        if preferred:
            sup_id = preferred["supplier_id"]
            sup_name = preferred["supplier_name"]
            sup_phone = preferred["supplier_phone"]
            pu_label = preferred.get("purchase_unit_label")
            pu_qty = preferred.get("purchase_unit_qty")
            cost_paise = preferred.get("cost_paise") or prod.get("cost_paise")
            cost_unit_qty = preferred.get("cost_unit_qty") or prod.get("cost_unit_qty") or 1
        else:
            sup_id = "no_supplier"
            sup_name = "No supplier set"
            sup_phone = None
            pu_label = None
            pu_qty = None
            cost_paise = prod.get("cost_paise")
            cost_unit_qty = prod.get("cost_unit_qty") or 1

        if sup_id not in groups_dict:
            groups_dict[sup_id] = {
                "supplier": {
                    "id": sup_id if sup_id != "no_supplier" else None,
                    "name": sup_name,
                    "phone": sup_phone,
                },
                "items": [],
            }

        groups_dict[sup_id]["items"].append({
            "product_id": pid,
            "name": prod["name"],
            "unit": prod["unit"],
            "on_hand": on_hand,
            "on_hand_formatted": _format_qty_helper(on_hand, prod["unit"]),
            "suggested_qty": suggested_qty,
            "suggested_qty_formatted": _format_qty_helper(suggested_qty, prod["unit"]),
            "purchase_unit_qty": pu_qty,
            "purchase_unit_label": pu_label,
            "last_cost_paise": cost_paise,
            "cost_unit_qty": cost_unit_qty,
        })

    # Put "No supplier set" at the end
    result_groups = []
    no_sup_group = None
    for sid, grp in groups_dict.items():
        if sid == "no_supplier":
            no_sup_group = grp
        else:
            result_groups.append(grp)
    if no_sup_group:
        result_groups.append(no_sup_group)

    return {"groups": result_groups}


@router.get("/deliveries")
def get_deliveries(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Expected (open POs) and Received (last 30 days GRNs) deliveries (Spec 11 §10.2).
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            # Expected POs
            cur.execute(
                """
                SELECT
                    po.id, po.po_number, po.status, po.total_cost_paise, po.expected_delivery_date,
                    po.created_at, s.name AS supplier_name, s.phone AS supplier_phone,
                    (
                        SELECT json_agg(json_build_object(
                            'product_id', poi.product_id,
                            'name', p.name,
                            'unit', p.unit,
                            'order_qty', poi.order_qty,
                            'received_qty', poi.received_qty,
                            'unit_cost_paise', poi.unit_cost_paise,
                            'cost_unit_qty', poi.cost_unit_qty
                        ))
                        FROM procurement.po_items poi
                        JOIN catalog.v_items p ON p.id = poi.product_id
                        WHERE poi.po_id = po.id
                    ) AS items
                FROM procurement.purchase_orders po
                JOIN procurement.suppliers s ON s.id = po.supplier_id
                WHERE po.store_id = %s AND po.status IN ('draft', 'issued')
                ORDER BY po.expected_delivery_date ASC NULLS LAST, po.created_at DESC;
                """,
                (store_id,),
            )
            expected = [dict(r) for r in cur.fetchall()]
            for e in expected:
                if e.get("created_at"):
                    e["created_at"] = e["created_at"].isoformat()
                if e.get("expected_delivery_date"):
                    e["expected_delivery_date"] = e["expected_delivery_date"].isoformat()

            # Received GRNs
            cur.execute(
                """
                SELECT
                    grn.id, grn.po_id, grn.grn_number, grn.supplier_invoice_no, grn.received_at,
                    s.name AS supplier_name,
                    (
                        SELECT json_agg(json_build_object(
                            'product_id', gi.product_id,
                            'name', p.name,
                            'unit', p.unit,
                            'received_qty', gi.received_qty,
                            'unit_cost_paise', gi.unit_cost_paise,
                            'cost_unit_qty', gi.cost_unit_qty
                        ))
                        FROM procurement.grn_items gi
                        JOIN catalog.v_items p ON p.id = gi.product_id
                        WHERE gi.grn_id = grn.id
                    ) AS items
                FROM procurement.goods_receipts grn
                JOIN procurement.purchase_orders po ON po.id = grn.po_id
                JOIN procurement.suppliers s ON s.id = po.supplier_id
                WHERE grn.store_id = %s AND grn.received_at >= now() - interval '30 days'
                ORDER BY grn.received_at DESC;
                """,
                (store_id,),
            )
            received = [dict(r) for r in cur.fetchall()]
            for rec in received:
                if rec.get("received_at"):
                    rec["received_at"] = rec["received_at"].isoformat()

            # Returns to suppliers
            cur.execute(
                """
                SELECT
                    sr.id, sr.supplier_id, s.name AS supplier_name, sr.items, sr.value_paise, sr.note, sr.created_at
                FROM procurement.supplier_returns sr
                JOIN procurement.suppliers s ON s.id = sr.supplier_id
                WHERE sr.store_id = %s AND sr.created_at >= now() - interval '30 days'
                ORDER BY sr.created_at DESC;
                """,
                (store_id,),
            )
            returns = [dict(r) for r in cur.fetchall()]
            for ret in returns:
                if ret.get("created_at"):
                    ret["created_at"] = ret["created_at"].isoformat()

    return {"expected": expected, "received": received, "returns": returns}


@router.get("/suppliers-summary")
def get_suppliers_summary(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Suppliers overview with price comparison for multi-sourced items (Spec 11 §10.3).
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    s.id, s.name, s.phone, s.contact_person, s.payment_terms_days,
                    s.address AS note,
                    NULL::int AS delivery_lead_days,
                    COALESCE(
                        SUM(ROUND((gi.received_qty::numeric * gi.unit_cost_paise::numeric) / COALESCE(NULLIF(gi.cost_unit_qty, 0), 1))),
                        0
                    )::bigint AS total_received_paise,
                    COALESCE(
                        (SELECT SUM(sp.amount_paise) FROM procurement.supplier_payments sp WHERE sp.store_id = %s AND sp.supplier_id = s.id AND sp.deleted_at IS NULL),
                        0
                    )::bigint AS total_paid_paise,
                    COALESCE(
                        (SELECT SUM(sr.value_paise) FROM procurement.supplier_returns sr WHERE sr.store_id = %s AND sr.supplier_id = s.id),
                        0
                    )::bigint AS total_returned_paise
                FROM procurement.suppliers s
                LEFT JOIN procurement.purchase_orders po ON po.supplier_id = s.id AND po.store_id = %s
                LEFT JOIN procurement.goods_receipts gr ON gr.po_id = po.id AND gr.store_id = %s
                LEFT JOIN procurement.grn_items gi ON gi.grn_id = gr.id
                WHERE s.active = true
                GROUP BY s.id, s.name, s.phone, s.contact_person, s.payment_terms_days, s.address
                ORDER BY s.name ASC;
                """,
                (store_id, store_id, store_id, store_id),
            )
            suppliers = [dict(r) for r in cur.fetchall()]
            for s in suppliers:
                s["due_paise"] = max(
                    0,
                    int(s["total_received_paise"] or 0)
                    - int(s["total_paid_paise"] or 0)
                    - int(s.get("total_returned_paise") or 0),
                )

            # Fetch supplier products joined with catalog contract view
            cur.execute(
                """
                SELECT
                    sp.supplier_id, sp.product_id, sp.cost_paise, sp.cost_unit_qty,
                    sp.purchase_unit_label, sp.purchase_unit_qty, sp.lead_time_days, sp.is_preferred,
                    p.name AS product_name, p.unit, s.name AS supplier_name
                FROM procurement.supplier_products sp
                JOIN catalog.v_items p ON p.id = sp.product_id
                JOIN procurement.suppliers s ON s.id = sp.supplier_id
                WHERE sp.tenant_id = %s;
                """,
                (store_ctx.tenant_id,),
            )
            items_raw = [dict(r) for r in cur.fetchall()]

    # Group by product to build price comparison table
    by_product: Dict[str, List[Dict[str, Any]]] = {}
    for it in items_raw:
        pid = it["product_id"]
        by_product.setdefault(pid, []).append(it)

    price_comparisons = []
    for pid, s_list in by_product.items():
        if len(s_list) >= 2:
            sorted_s = sorted(s_list, key=lambda x: (x["cost_paise"] / (x.get("cost_unit_qty") or 1)))
            price_comparisons.append({
                "product_id": pid,
                "product_name": s_list[0]["product_name"],
                "unit": s_list[0]["unit"],
                "suppliers": sorted_s,
            })

    return {"suppliers": suppliers, "items": items_raw, "price_comparisons": price_comparisons}


@router.post("/suppliers/{supplier_id}/returns")
def record_return_to_supplier(
    req: SupplierReturnRequest,
    store_id: str = Path(...),
    supplier_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Records a return of goods to a supplier (Spec 13 §10.6, Spec 17 §4.3).
    Inserts into procurement.supplier_returns and emits procurement.supplier_return_recorded.
    Inventory consumer asynchronously records stock deduction movements.
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        ret_row = record_supplier_return(
            conn,
            tenant_id=store_ctx.tenant_id,
            store_id=store_id,
            supplier_id=supplier_id,
            items=[it.dict() for it in req.items],
            note=req.note,
            created_by_user_id=store_ctx.user_id,
        )

        sup_name = ret_row.get("supplier_name") or "Supplier"
        total_val = ret_row.get("value_paise", 0)

        log_activity(
            conn,
            store_ctx,
            action="supplier_return",
            summary=f"Returned items worth ₹{total_val / 100:.2f} to {sup_name}",
            entity_type="supplier",
            entity_id=supplier_id,
            amount_paise=total_val,
            schema=OUTBOX_SCHEMA,
        )

    return {
        "message": "Supplier return recorded successfully",
        "return": ret_row,
        "value_paise": total_val,
    }
