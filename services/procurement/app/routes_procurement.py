"""
services.procurement.app.routes_procurement
Procurement Microservice HTTP Endpoints (Spec 17 §2.1, §5, Track C3)

Prefix: /api/stores/{store_id}/procurement
Suppliers directory, supplier catalog, PO creation, issuing, receiving GRNs, and batches.
"""

from datetime import date
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel, Field

from cartpilot_common.activity import emit as log_activity
from cartpilot_common.db import transaction
from cartpilot_common.auth import StoreContext, require_store_access
from services.procurement.app.config import OUTBOX_SCHEMA
from services.procurement.app.service import (
    create_purchase_order,
    create_supplier,
    issue_purchase_order,
    map_supplier_product,
    receive_goods_receipt,
)

router = APIRouter(prefix="/api/stores/{store_id}/procurement", tags=["Store Procurement"])


# Schemas
class CreateSupplierRequest(BaseModel):
    name: str = Field(..., min_length=1)
    phone: str = Field(..., min_length=5)
    contact_person: Optional[str] = None
    email: Optional[str] = None
    gstin: Optional[str] = None
    address: Optional[str] = None
    payment_terms_days: int = 30


class MapSupplierProductRequest(BaseModel):
    product_id: str
    cost_paise: int = Field(..., gt=0)
    lead_time_days: int = Field(3, ge=0)
    moq: int = Field(1, gt=0)
    pack_qty: int = Field(1, gt=0)
    supplier_sku: Optional[str] = None
    is_preferred: bool = False
    # Wholesale bag/box: e.g. label "bori", qty 50000 (grams) for a 50 kg bag
    purchase_unit_label: Optional[str] = Field(None, max_length=30)
    purchase_unit_qty: Optional[int] = Field(None, gt=0)


class POLineRequest(BaseModel):
    product_id: str
    order_qty: Optional[int] = Field(None, gt=0)
    purchase_units: Optional[int] = Field(None, gt=0)
    unit_cost_paise: int = Field(..., gt=0)  # per piece, or per kg/L for loose goods


class CreatePORequest(BaseModel):
    supplier_id: str
    items: List[POLineRequest] = Field(..., min_items=1)
    expected_delivery_date: Optional[date] = None
    notes: Optional[str] = None


class GRNLineRequest(BaseModel):
    product_id: str
    received_qty: Optional[int] = Field(None, gt=0)  # pieces, or grams/ml for loose goods
    purchase_units: Optional[int] = Field(None, gt=0)
    unit_cost_paise: int = Field(..., gt=0)  # per piece, or per kg/L for loose goods
    batch_number: Optional[str] = None
    expiry_date: Optional[date] = None


class ReceiveGoodsRequest(BaseModel):
    supplier_invoice_no: Optional[str] = None
    received_items: List[GRNLineRequest] = Field(..., min_items=1)
    notes: Optional[str] = None


# Endpoints
@router.get("/suppliers")
def list_suppliers(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT s.*, count(sp.product_id) as mapped_product_count
                FROM procurement.suppliers s
                LEFT JOIN procurement.supplier_products sp ON sp.supplier_id = s.id
                WHERE s.active = true
                GROUP BY s.id
                ORDER BY s.name ASC;
                """
            )
            rows = [dict(r) for r in cur.fetchall()]
    return {"suppliers": rows, "count": len(rows)}


@router.post("/suppliers")
def add_supplier(
    req: CreateSupplierRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        supplier = create_supplier(
            conn,
            tenant_id=store_ctx.tenant_id,
            name=req.name,
            phone=req.phone,
            contact_person=req.contact_person,
            email=req.email,
            gstin=req.gstin,
            address=req.address,
            payment_terms_days=req.payment_terms_days,
        )
    return {"message": "Supplier created successfully", "supplier": supplier}


@router.get("/suppliers/{supplier_id}/products")
def get_supplier_catalog(
    store_id: str = Path(...),
    supplier_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT sp.*, p.name as product_name, p.brand, p.unit
                FROM procurement.supplier_products sp
                JOIN catalog.v_items p ON p.id = sp.product_id
                WHERE sp.supplier_id = %s
                ORDER BY p.name ASC;
                """,
                (supplier_id,),
            )
            rows = [dict(r) for r in cur.fetchall()]
    return {"products": rows, "count": len(rows)}


@router.post("/suppliers/{supplier_id}/products")
def map_product_to_supplier(
    req: MapSupplierProductRequest,
    store_id: str = Path(...),
    supplier_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        mapping = map_supplier_product(
            conn,
            tenant_id=store_ctx.tenant_id,
            supplier_id=supplier_id,
            product_id=req.product_id,
            cost_paise=req.cost_paise,
            lead_time_days=req.lead_time_days,
            moq=req.moq,
            pack_qty=req.pack_qty,
            supplier_sku=req.supplier_sku,
            is_preferred=req.is_preferred,
            purchase_unit_label=req.purchase_unit_label,
            purchase_unit_qty=req.purchase_unit_qty,
        )
    return {"message": "Product mapped to supplier successfully", "mapping": mapping}


@router.get("/purchase-orders")
def list_purchase_orders(
    store_id: str = Path(...),
    status: Optional[str] = Query(None),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    conditions = ["po.store_id = %s"]
    params = [store_id]
    if status:
        conditions.append("po.status = %s")
        params.append(status.strip().lower())

    where_sql = " AND ".join(conditions)

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT
                    po.*,
                    s.name as supplier_name,
                    s.phone as supplier_phone,
                    (
                        SELECT json_agg(json_build_object(
                            'product_id', poi.product_id,
                            'name', p.name,
                            'order_qty', poi.order_qty,
                            'received_qty', poi.received_qty,
                            'unit_cost_paise', poi.unit_cost_paise,
                            'cost_unit_qty', poi.cost_unit_qty,
                            'unit', p.unit,
                            'line_cost_paise', poi.line_cost_paise
                        ))
                        FROM procurement.po_items poi
                        JOIN catalog.v_items p ON p.id = poi.product_id
                        WHERE poi.po_id = po.id
                    ) as items
                FROM procurement.purchase_orders po
                JOIN procurement.suppliers s ON s.id = po.supplier_id
                WHERE {where_sql}
                ORDER BY po.created_at DESC;
                """,
                tuple(params),
            )
            rows = [dict(r) for r in cur.fetchall()]
    return {"purchase_orders": rows, "count": len(rows)}


@router.post("/purchase-orders")
def create_po(
    req: CreatePORequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        po = create_purchase_order(
            conn,
            tenant_id=store_ctx.tenant_id,
            store_id=store_id,
            supplier_id=req.supplier_id,
            items=[it.dict() for it in req.items],
            expected_delivery_date=req.expected_delivery_date,
            created_by_user_id=store_ctx.user_id,
            notes=req.notes,
        )
        log_activity(
            conn,
            store_ctx,
            action="po_created",
            summary=f"Created PO {po.get('po_number')} ({len(req.items)} items)",
            entity_type="purchase_order",
            entity_id=po.get("id"),
            amount_paise=po.get("total_cost_paise"),
            schema=OUTBOX_SCHEMA,
        )
    return {"message": "Purchase order created", "purchase_order": po}


@router.post("/purchase-orders/{po_id}/issue")
def issue_po(
    store_id: str = Path(...),
    po_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        po = issue_purchase_order(conn, po_id=po_id, store_id=store_id)
        sup_name = po.get("supplier_name") or "supplier"
        log_activity(
            conn,
            store_ctx,
            action="po_issued",
            summary=f"Placed PO {po.get('po_number')} with {sup_name}",
            entity_type="purchase_order",
            entity_id=po.get("id"),
            amount_paise=po.get("total_cost_paise"),
            schema=OUTBOX_SCHEMA,
        )
    return {"message": "Purchase order issued to supplier", "purchase_order": po}


@router.post("/purchase-orders/{po_id}/receive")
def receive_grn(
    req: ReceiveGoodsRequest,
    store_id: str = Path(...),
    po_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        grn = receive_goods_receipt(
            conn,
            tenant_id=store_ctx.tenant_id,
            store_id=store_id,
            po_id=po_id,
            supplier_invoice_no=req.supplier_invoice_no,
            received_items=[it.dict() for it in req.received_items],
            received_by_user_id=store_ctx.user_id,
            notes=req.notes,
        )
        sup_name = grn.get("supplier_name") or "Supplier"
        log_activity(
            conn,
            store_ctx,
            action="goods_received",
            summary=f"Received goods for PO {grn.get('po_number') or po_id[-4:].upper()} from {sup_name}",
            entity_type="grn",
            entity_id=grn.get("id"),
            schema=OUTBOX_SCHEMA,
        )
    return {"message": "Goods received note recorded and stock updated", "grn": grn}


@router.get("/batches")
def list_batches(
    store_id: str = Path(...),
    product_id: Optional[str] = Query(None),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    conditions = ["b.store_id = %s", "b.current_qty > 0"]
    params = [store_id]
    if product_id:
        conditions.append("b.product_id = %s")
        params.append(product_id)

    where_sql = " AND ".join(conditions)

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT b.*, p.name as product_name, p.brand, p.unit
                FROM inventory.batches b
                JOIN catalog.v_items p ON p.id = b.product_id
                WHERE {where_sql}
                ORDER BY b.expiry_date ASC;
                """,
                tuple(params),
            )
            rows = [dict(r) for r in cur.fetchall()]
    return {"batches": rows, "count": len(rows)}
