import csv
import io
from datetime import datetime, timezone
from typing import Optional
from fastapi import APIRouter, Depends, Path, Query
from fastapi.responses import StreamingResponse

from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction

router = APIRouter(prefix="/api/stores/{store_id}/export", tags=["Store Data Exports"])


@router.get("/items")
def export_items_csv(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner"})),
):
    """Exports all store items with current stock as CSV (Spec 13 §10.7)."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    p.id AS product_id,
                    p.name,
                    COALESCE(p.brand, '') AS brand,
                    COALESCE(c.name, '') AS category,
                    p.unit,
                    ROUND(sp.price_paise / 100.0, 2) AS price_rupees,
                    ROUND(COALESCE(sp.cost_paise, 0) / 100.0, 2) AS cost_rupees,
                    COALESCE(sl.on_hand, 0) AS on_hand,
                    sp.listed,
                    sp.active
                FROM store_products sp
                JOIN products p ON p.id = sp.product_id
                LEFT JOIN categories c ON c.id = p.category_id
                LEFT JOIN stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
                WHERE sp.store_id = %s
                ORDER BY p.name ASC;
                """,
                (store_id,),
            )
            rows = cur.fetchall()

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "Product ID", "Name", "Brand", "Category", "Unit",
        "Price (₹)", "Cost (₹)", "On Hand Stock", "Listed Online", "Active"
    ])
    for r in rows:
        writer.writerow([
            r["product_id"], r["name"], r["brand"], r["category"], r["unit"],
            r["price_rupees"], r["cost_rupees"], r["on_hand"], r["listed"], r["active"]
        ])

    buf.seek(0)
    filename = f"items_stock_{store_id}_{datetime.now().strftime('%Y%m%d')}.csv"
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f"attachment; filename={filename}"},
    )


@router.get("/sales-daily")
def export_daily_sales_csv(
    store_id: str = Path(...),
    from_date: Optional[str] = Query(None, alias="from"),
    to_date: Optional[str] = Query(None, alias="to"),
    store_ctx: StoreContext = Depends(require_store_access({"owner"})),
):
    """Exports daily sales breakdown as CSV."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    (created_at AT TIME ZONE 'Asia/Kolkata')::date AS sale_date,
                    COUNT(DISTINCT id) AS bills_count,
                    ROUND(SUM(total_amount_paise) / 100.0, 2) AS total_sales_rupees
                FROM orders
                WHERE store_id = %s
                  AND status IN ('COMPLETED', 'PACKED', 'OUT_FOR_DELIVERY', 'READY_FOR_PICKUP')
                  AND (%s::date IS NULL OR created_at::date >= %s::date)
                  AND (%s::date IS NULL OR created_at::date <= %s::date)
                GROUP BY (created_at AT TIME ZONE 'Asia/Kolkata')::date
                ORDER BY sale_date DESC;
                """,
                (store_id, from_date, from_date, to_date, to_date),
            )
            rows = cur.fetchall()

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["Date", "Total Bills", "Total Sales (₹)"])
    for r in rows:
        writer.writerow([r["sale_date"], r["bills_count"], r["total_sales_rupees"]])

    buf.seek(0)
    filename = f"daily_sales_{store_id}.csv"
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f"attachment; filename={filename}"},
    )


@router.get("/bills")
def export_bills_csv(
    store_id: str = Path(...),
    from_date: Optional[str] = Query(None, alias="from"),
    to_date: Optional[str] = Query(None, alias="to"),
    store_ctx: StoreContext = Depends(require_store_access({"owner"})),
):
    """Exports detailed bills with line items as CSV."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    o.id AS order_id,
                    o.order_code,
                    o.channel,
                    o.status,
                    (o.created_at AT TIME ZONE 'Asia/Kolkata')::text AS created_at,
                    COALESCE(c.name, 'Walk-in') AS customer_name,
                    COALESCE(c.phone, '') AS customer_phone,
                    oi.item_name,
                    oi.qty,
                    ROUND(oi.unit_price_paise / 100.0, 2) AS unit_price_rupees,
                    ROUND(oi.line_total_paise / 100.0, 2) AS line_total_rupees,
                    ROUND(COALESCE(oi.tax_paise, 0) / 100.0, 2) AS tax_rupees
                FROM orders o
                LEFT JOIN customers c ON c.id = o.customer_id
                JOIN order_items oi ON oi.order_id = o.id
                WHERE o.store_id = %s
                  AND (%s::date IS NULL OR o.created_at::date >= %s::date)
                  AND (%s::date IS NULL OR o.created_at::date <= %s::date)
                ORDER BY o.created_at DESC;
                """,
                (store_id, from_date, from_date, to_date, to_date),
            )
            rows = cur.fetchall()

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "Order ID", "Code", "Channel", "Status", "Date & Time",
        "Customer", "Phone", "Item Name", "Qty", "Unit Price (₹)", "Line Total (₹)", "Tax (₹)"
    ])
    for r in rows:
        writer.writerow([
            r["order_id"], r["order_code"], r["channel"], r["status"], r["created_at"],
            r["customer_name"], r["customer_phone"], r["item_name"], r["qty"],
            r["unit_price_rupees"], r["line_total_rupees"], r["tax_rupees"]
        ])

    buf.seek(0)
    filename = f"bills_{store_id}.csv"
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f"attachment; filename={filename}"},
    )


@router.get("/supplier-dues")
def export_supplier_dues_csv(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner"})),
):
    """Exports supplier dues report as CSV."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    s.name AS supplier_name,
                    COALESCE(s.phone, '') AS phone,
                    ROUND(COALESCE(SUM(ROUND((gi.received_qty::numeric * gi.unit_cost_paise::numeric) / COALESCE(NULLIF(gi.cost_unit_qty, 0), 1))), 0) / 100.0, 2) AS total_purchased_rupees,
                    ROUND(COALESCE((SELECT SUM(sp.amount_paise) FROM supplier_payments sp WHERE sp.store_id = %s AND sp.supplier_id = s.id AND sp.deleted_at IS NULL), 0) / 100.0, 2) AS total_paid_rupees,
                    ROUND(COALESCE((SELECT SUM(sr.value_paise) FROM supplier_returns sr WHERE sr.store_id = %s AND sr.supplier_id = s.id), 0) / 100.0, 2) AS total_returned_rupees
                FROM suppliers s
                LEFT JOIN purchase_orders po ON po.supplier_id = s.id AND po.store_id = %s
                LEFT JOIN goods_receipts gr ON gr.po_id = po.id AND gr.store_id = %s
                LEFT JOIN grn_items gi ON gi.grn_id = gr.id
                WHERE s.active = true
                GROUP BY s.id, s.name, s.phone
                ORDER BY s.name ASC;
                """,
                (store_id, store_id, store_id, store_id),
            )
            rows = cur.fetchall()

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "Supplier", "Phone", "Total Purchases (₹)", "Total Paid (₹)", "Total Returned (₹)", "Current Balance Due (₹)"
    ])
    for r in rows:
        purchased = float(r["total_purchased_rupees"] or 0)
        paid = float(r["total_paid_rupees"] or 0)
        returned = float(r["total_returned_rupees"] or 0)
        due = max(0.0, round(purchased - paid - returned, 2))
        writer.writerow([
            r["supplier_name"], r["phone"], purchased, paid, returned, due
        ])

    buf.seek(0)
    filename = f"supplier_dues_{store_id}.csv"
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f"attachment; filename={filename}"},
    )
