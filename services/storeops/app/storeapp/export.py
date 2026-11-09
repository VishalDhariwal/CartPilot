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
                    sp.product_id,
                    p.name,
                    COALESCE(p.brand, '') AS brand,
                    COALESCE(p.category_name, '') AS category,
                    p.unit,
                    ROUND(sp.price_paise / 100.0, 2) AS price_rupees,
                    ROUND(COALESCE(sp.cost_paise, 0) / 100.0, 2) AS cost_rupees,
                    COALESCE(sl.on_hand, 0) AS on_hand,
                    sp.listed,
                    sp.active
                FROM catalog.v_store_prices sp
                JOIN catalog.v_items p ON p.id = sp.product_id
                LEFT JOIN inventory.v_stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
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
                    ROUND(SUM(total_paise) / 100.0, 2) AS total_sales_rupees
                FROM orders.v_orders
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
                    UPPER(SUBSTRING(o.id FROM 1 FOR 8)) AS order_code,
                    o.channel,
                    o.status,
                    (o.created_at AT TIME ZONE 'Asia/Kolkata')::text AS created_at,
                    COALESCE(o.customer_name, 'Walk-in') AS customer_name,
                    COALESCE(o.customer_phone, '') AS customer_phone,
                    oi.product_name AS item_name,
                    oi.qty,
                    ROUND(oi.unit_price_paise / 100.0, 2) AS unit_price_rupees,
                    ROUND(oi.line_total_paise / 100.0, 2) AS line_total_rupees,
                    ROUND(COALESCE(oi.tax_paise, 0) / 100.0, 2) AS tax_rupees
                FROM orders.v_orders o
                JOIN orders.v_order_lines oi ON oi.order_id = o.id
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
                    supplier_name,
                    COALESCE(phone, '') AS phone,
                    ROUND(COALESCE(total_received_paise, 0) / 100.0, 2) AS total_purchased_rupees,
                    ROUND(COALESCE(total_paid_paise, 0) / 100.0, 2) AS total_paid_rupees,
                    ROUND(COALESCE(total_returned_paise, 0) / 100.0, 2) AS total_returned_rupees,
                    ROUND(COALESCE(due_paise, 0) / 100.0, 2) AS due_rupees
                FROM procurement.v_supplier_dues
                WHERE store_id = %s
                ORDER BY supplier_name ASC;
                """,
                (store_id,),
            )
            rows = cur.fetchall()

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "Supplier", "Phone", "Total Purchases (₹)", "Total Paid (₹)", "Total Returned (₹)", "Current Balance Due (₹)"
    ])
    for r in rows:
        writer.writerow([
            r["supplier_name"], r["phone"], r["total_purchased_rupees"], r["total_paid_rupees"],
            r["total_returned_rupees"], r["due_rupees"]
        ])

    buf.seek(0)
    filename = f"supplier_dues_{store_id}.csv"
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f"attachment; filename={filename}"},
    )
