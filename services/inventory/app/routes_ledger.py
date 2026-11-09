"""
services.inventory.app.routes_ledger
Stock Ledger and Movement History (Spec 17 §5, Track C1)
Prefix: /api/stores/{store_id}/stock/ledger
"""

from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple
from fastapi import APIRouter, Depends, Path, Query
from fastapi.responses import Response

from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction
from cartpilot_common.errors import PlatformError
from cartpilot_common.xlsx import build_xlsx

router = APIRouter(prefix="/api/stores/{store_id}/stock", tags=["Stock Ledger"])

MAX_DAYS = 366
MAX_EXPORT_ROWS = 50_000

TYPE_LABELS = {
    "SALE_ONLINE": "Sold online",
    "SALE_POS": "Sold in store",
    "SALE_UNRECORDED": "Sold (not billed)",
    "RECEIPT": "Received from supplier",
    "OPENING": "Opening stock",
    "RETURN": "Returned by customer",
    "RETURN_TO_SUPPLIER": "Returned to supplier",
    "ADJUSTMENT_COUNT": "Stock count fix",
    "DAMAGE": "Damaged",
    "EXPIRED": "Expired",
    "REPACK_OUT": "Repacked (loose used)",
    "REPACK_IN": "Repacked (packets made)",
    "TRANSFER_OUT": "Sent to another store",
    "TRANSFER_IN": "Received from another store",
}

KIND_FILTERS = {
    "all": None,
    "sales": ("SALE_ONLINE", "SALE_POS", "SALE_UNRECORDED"),
    "online": ("SALE_ONLINE",),
    "store": ("SALE_POS",),
    "received": ("RECEIPT", "OPENING", "TRANSFER_IN"),
    "returns": ("RETURN", "RETURN_TO_SUPPLIER"),
    "adjustments": ("ADJUSTMENT_COUNT", "DAMAGE", "EXPIRED", "REPACK_OUT", "REPACK_IN", "TRANSFER_OUT"),
}


def _parse_range(from_s: Optional[str], to_s: Optional[str]) -> Tuple[date, date]:
    try:
        to_d = date.fromisoformat(to_s) if to_s else date.today()
        from_d = date.fromisoformat(from_s) if from_s else to_d
    except ValueError:
        raise PlatformError("Dates must look like 2026-10-24", code="BAD_DATE")
    if from_d > to_d:
        from_d, to_d = to_d, from_d
    if (to_d - from_d).days >= MAX_DAYS:
        raise PlatformError("Pick at most one year at a time", code="RANGE_TOO_LONG")
    return from_d, to_d


def _display_qty(qty: int, unit: str) -> float:
    """grams/ml → kg/L for loose goods; pieces as they are."""
    if unit in ("g", "ml"):
        return round(qty / 1000.0, 3)
    return qty


def _unit_label(unit: str) -> str:
    return {"g": "kg", "ml": "L"}.get(unit, "pcs")


def _party_and_ref(r: Dict[str, Any]) -> Tuple[str, str, str]:
    """(channel, party, reference) for one movement."""
    t = r["type"]
    if t == "SALE_ONLINE":
        name = (r.get("customer_name") or "").strip() or "Online customer"
        return "Online", name, f"Order #{r['ref_id'][-4:].upper()}" if r.get("ref_id") else ""
    if t == "SALE_POS":
        return "In store", "Bought in store", f"Bill #{r['ref_id'][:8].upper()}" if r.get("ref_id") else ""
    if t == "RETURN":
        if r.get("ref_type") == "order":
            name = (r.get("customer_name") or "").strip() or "Online customer"
            return "Online", f"{name} (delivery returned)", f"Order #{r['ref_id'][-4:].upper()}"
        if r.get("return_bill_id"):
            return "In store", "Store customer return", f"Bill #{r['return_bill_id'][:8].upper()}"
        return "In store", "Customer return", ""
    if t in ("RECEIPT",):
        return "Supplier", r.get("supplier_name") or "Supplier", r.get("grn_number") or ""
    if t == "RETURN_TO_SUPPLIER":
        return "Supplier", r.get("supplier_name") or "Supplier", ""
    if t == "OPENING":
        return "Setup", "Opening stock", ""
    return "Shop", "", ""


def _load(ctx: StoreContext, from_d: date, to_d: date, kind: str, q: Optional[str],
          limit: Optional[int], offset: int) -> Tuple[List[Dict[str, Any]], int, Dict[str, Any]]:
    tz = ctx.store.get("timezone") or "Asia/Kolkata"
    types = KIND_FILTERS.get(kind or "all", None)
    end_excl = to_d + timedelta(days=1)

    filters = ["m.local_date >= %(from_d)s", "m.local_date < %(end_excl)s"]
    params: Dict[str, Any] = {"store_id": ctx.store_id, "tz": tz, "from_d": from_d, "end_excl": end_excl}
    if types:
        filters.append("m.type = ANY(%(types)s)")
        params["types"] = list(types)
    if q and q.strip():
        filters.append("(sp.sku ILIKE %(q)s OR p.name ILIKE %(q)s OR p.brand ILIKE %(q)s OR p.category_name ILIKE %(q)s)")
        params["q"] = f"%{q.strip()}%"
    where = " AND ".join(filters)

    # Running balance per item across ALL earlier movements, then keep the requested window.
    base = f"""
        WITH m AS (
            SELECT sm.*,
                   (COALESCE(sm.occurred_at, sm.created_at) AT TIME ZONE %(tz)s) AS local_ts,
                   (COALESCE(sm.occurred_at, sm.created_at) AT TIME ZONE %(tz)s)::date AS local_date,
                   SUM(sm.qty_delta) OVER (PARTITION BY sm.product_id ORDER BY sm.created_at, sm.id) AS balance_after
            FROM stock_movements sm
            WHERE sm.store_id = %(store_id)s
              AND sm.product_id IN (
                  SELECT DISTINCT product_id FROM stock_movements
                  WHERE store_id = %(store_id)s
                    AND (COALESCE(occurred_at, created_at) AT TIME ZONE %(tz)s)::date >= %(from_d)s
                    AND (COALESCE(occurred_at, created_at) AT TIME ZONE %(tz)s)::date < %(end_excl)s
              )
        )
        SELECT m.id, m.type, m.qty_delta, m.balance_after, m.local_ts, m.ref_type, m.ref_id, m.reason,
               m.actor_type,
               sp.sku AS item_sku,
               p.name AS item_name, p.brand, p.unit,
               u.name AS by_name,
               o.customer_name,
               cu.name AS cashier_name,
               gr.grn_number,
               gr.supplier_name
        FROM m
        JOIN core.v_items p ON p.id = m.product_id
        LEFT JOIN core.v_store_prices sp ON sp.store_id = m.store_id AND sp.product_id = m.product_id
        LEFT JOIN identity.v_staff_names u ON u.id = m.actor_id
        LEFT JOIN core.v_orders o ON m.ref_type = 'order' AND o.id = m.ref_id
        LEFT JOIN core.v_sales ps ON m.ref_type = 'pos_sale' AND ps.id = m.ref_id
        LEFT JOIN identity.v_staff_names cu ON cu.id = ps.cashier_user_id
        LEFT JOIN core.v_receipts gr ON m.ref_type = 'grn' AND gr.id = m.ref_id
        WHERE {where}
    """

    with transaction(tenant_id=ctx.tenant_id, store_id=ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(f"SELECT COUNT(*) AS n FROM ({base}) x;", params)
            total = int(cur.fetchone()["n"])

            cur.execute(
                f"""
                SELECT type,
                       COUNT(*) AS movements,
                       COUNT(DISTINCT item_name) AS items
                FROM ({base}) x GROUP BY type ORDER BY type;
                """,
                params,
            )
            by_type = [dict(r) for r in cur.fetchall()]

            page_sql = base + " ORDER BY m.local_ts DESC, m.id DESC"
            if limit is not None:
                page_sql += " LIMIT %(limit)s OFFSET %(offset)s"
                params["limit"] = limit
                params["offset"] = offset

            cur.execute(page_sql, params)
            rows = [dict(r) for r in cur.fetchall()]

    summary = {
        "movements_total": total,
        "by_type": [
            {
                "type": r["type"],
                "label": TYPE_LABELS.get(r["type"], r["type"]),
                "movements": r["movements"],
                "items": r["items"],
            }
            for r in by_type
        ],
    }
    return rows, total, summary


@router.get("/ledger")
def stock_ledger(
    store_id: str = Path(...),
    from_date: Optional[str] = Query(None, alias="from"),
    to_date: Optional[str] = Query(None, alias="to"),
    kind: str = Query("all"),
    q: Optional[str] = Query(None),
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=500),
    format: Optional[str] = Query(None),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Every stock movement in a date range, with plain labels and the person/party.
    """
    from_d, to_d = _parse_range(from_date, to_date)

    if format == "xlsx":
        rows, total, summary = _load(store_ctx, from_d, to_d, kind, q, limit=MAX_EXPORT_ROWS, offset=0)
        export_rows = []
        for r in rows:
            channel, party, ref = _party_and_ref(r)
            by = r.get("by_name") or r.get("cashier_name") or ("Store" if r["actor_type"] == "staff" else "System")
            qty_num = _display_qty(r["qty_delta"], r["unit"])
            bal_num = _display_qty(r["balance_after"], r["unit"])
            u = _unit_label(r["unit"])
            ts_str = r["local_ts"].strftime("%Y-%m-%d %H:%M") if r.get("local_ts") else ""
            export_rows.append([
                ts_str,
                r.get("item_sku") or "",
                r["item_name"],
                r.get("brand") or "",
                TYPE_LABELS.get(r["type"], r["type"]),
                qty_num,
                u,
                bal_num,
                channel,
                party,
                ref,
                r.get("reason") or "",
                by,
            ])
        summary_rows = [
            ["Date range", f"{from_d.isoformat()} to {to_d.isoformat()}"],
            ["Total movements", total],
            ["Filter", kind or "all"],
            ["Search", q or "(none)"],
            ["", ""],
            ["Movement type", "Count"],
        ]
        for bt in summary["by_type"]:
            summary_rows.append([bt["label"], bt["movements"]])

        sheets = [
            ("Ledger", [
                "Date/Time", "SKU", "Item", "Brand", "Action",
                "Change", "Unit", "Stock after",
                "Channel", "Party", "Reference", "Notes", "Recorded by",
            ], export_rows, [16, 14, 28, 16, 20, 10, 6, 12, 10, 22, 14, 24, 18]),
            ("Summary", ["Stock ledger", ""], summary_rows, [22, 28]),
        ]
        fname = f"stock-ledger_{from_d.isoformat()}_to_{to_d.isoformat()}.xlsx"
        return Response(
            content=build_xlsx(sheets),
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="{fname}"'},
        )

    # JSON response
    offset = (page - 1) * limit
    rows, total, summary = _load(store_ctx, from_d, to_d, kind, q, limit=limit, offset=offset)

    decorated = []
    for r in rows:
        channel, party, ref = _party_and_ref(r)
        by = r.get("by_name") or r.get("cashier_name") or ("Store" if r["actor_type"] == "staff" else "System")
        decorated.append({
            "id": r["id"],
            "time": r["local_ts"].isoformat() if r.get("local_ts") else None,
            "sku": r.get("item_sku"),
            "item_name": r["item_name"],
            "brand": r.get("brand"),
            "type": r["type"],
            "label": TYPE_LABELS.get(r["type"], r["type"]),
            "qty_delta": r["qty_delta"],
            "qty_display": _display_qty(r["qty_delta"], r["unit"]),
            "unit": r["unit"],
            "unit_label": _unit_label(r["unit"]),
            "balance_after": r["balance_after"],
            "balance_display": _display_qty(r["balance_after"], r["unit"]),
            "channel": channel,
            "party": party,
            "reference": ref,
            "reason": r.get("reason"),
            "recorded_by": by,
        })

    return {
        "range": {"from": from_d.isoformat(), "to": to_d.isoformat()},
        "total": total,
        "page": page,
        "limit": limit,
        "summary": summary,
        "rows": decorated,
        "movements": decorated,
    }
