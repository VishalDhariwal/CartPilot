"""
Stock ledger: every stock movement in a date range, with who it went to or came from.

- Online sale   → the customer's name (from the order)
- Counter sale  → "Bought in store" + bill number and cashier
- Received      → supplier name + goods-receipt number
- Returns, fixes, damage, expiry, repacking, opening stock → plain labels and the staff member

GET /api/stores/{store_id}/stock/ledger?from=YYYY-MM-DD&to=YYYY-MM-DD[&kind=][&q=][&page=&limit=]
GET same path with &format=xlsx → Excel download (Ledger sheet + Summary sheet)

Dates are the shop's local dates. "Stock after" is the running balance of that item after the
movement (in the order movements were recorded in the ledger).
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
        filters.append("(sp.store_sku ILIKE %(q)s OR p.name ILIKE %(q)s OR p.brand ILIKE %(q)s OR c.name ILIKE %(q)s OR s.name ILIKE %(q)s)")
        params["q"] = f"%{q.strip()}%"
    where = " AND ".join(filters)

    # Running balance per item across ALL earlier movements, then keep the requested window.
    base = f"""
        WITH m AS (
            SELECT sm.*,
                   (COALESCE(sm.occurred_at, sm.created_at) AT TIME ZONE %(tz)s) AS local_ts,
                   (COALESCE(sm.occurred_at, sm.created_at) AT TIME ZONE %(tz)s)::date AS local_date,
                   SUM(sm.qty_delta) OVER (PARTITION BY sm.product_id ORDER BY sm.created_at, sm.id) AS balance_after
            FROM inventory.v_movements sm
            WHERE sm.store_id = %(store_id)s
              AND sm.product_id IN (
                  SELECT DISTINCT product_id FROM inventory.v_movements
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
               c.name AS customer_name,
               cu.name AS cashier_name,
               pr.pos_sale_id AS return_bill_id,
               gr.grn_number,
               s.name AS supplier_name
        FROM m
        JOIN catalog.v_items p ON p.id = m.product_id
        LEFT JOIN catalog.v_store_prices sp ON sp.store_id = m.store_id AND sp.product_id = m.product_id
        LEFT JOIN identity.v_staff_names u ON u.id = m.actor_id
        LEFT JOIN orders o ON m.ref_type = 'order' AND o.id = m.ref_id
        LEFT JOIN customers c ON c.id = o.customer_id
        LEFT JOIN pos_sales ps ON m.ref_type = 'pos_sale' AND ps.id = m.ref_id
        LEFT JOIN identity.v_staff_names cu ON cu.id = ps.cashier_user_id
        LEFT JOIN pos_returns pr ON m.ref_type = 'pos_return' AND pr.id = m.ref_id
        LEFT JOIN goods_receipts gr ON m.ref_type = 'grn' AND gr.id = m.ref_id
        LEFT JOIN purchase_orders po ON po.id = gr.po_id
        LEFT JOIN suppliers s ON s.id = po.supplier_id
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

            sql = base + " ORDER BY m.local_ts DESC, m.id DESC"
            if limit is not None:
                sql += " LIMIT %(limit)s OFFSET %(offset)s"
                params.update({"limit": limit, "offset": offset})
            cur.execute(sql + ";", params)
            rows = [dict(r) for r in cur.fetchall()]

    out = []
    for r in rows:
        unit = r.get("unit") or "piece"
        channel, party, ref = _party_and_ref(r)
        by = r.get("cashier_name") if r["type"] == "SALE_POS" else None
        by = by or r.get("by_name") or ({"customer": "Customer", "system": "System", "agent": "System"}.get(r.get("actor_type") or "", "") )
        ts: datetime = r["local_ts"]
        out.append({
            "id": r["id"],
            "date": ts.strftime("%Y-%m-%d"),
            "time": ts.strftime("%H:%M"),
            "sku": r.get("item_sku") or "",
            "item": r["item_name"],
            "brand": r.get("brand") or "",
            "movement": TYPE_LABELS.get(r["type"], r["type"].replace("_", " ").title()),
            "type": r["type"],
            "channel": channel,
            "party": party,
            "reference": ref,
            "qty_change": _display_qty(int(r["qty_delta"]), unit),
            "unit": _unit_label(unit),
            "stock_after": _display_qty(int(r["balance_after"]), unit),
            "by": by,
            "note": (r.get("reason") or "").strip(),
        })

    summary = {
        "from": from_d.isoformat(),
        "to": to_d.isoformat(),
        "total": total,
        "by_type": [{"movement": TYPE_LABELS.get(b["type"], b["type"]), "type": b["type"],
                     "movements": int(b["movements"]), "items": int(b["items"])} for b in by_type],
    }
    return out, total, summary


@router.get("/ledger")
def stock_ledger(
    store_id: str = Path(...),
    from_: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = Query(None),
    kind: str = Query("all"),
    q: Optional[str] = Query(None, max_length=80),
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=200),
    format: str = Query("json"),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    if kind not in KIND_FILTERS:
        raise PlatformError("Unknown filter", code="BAD_KIND")
    from_d, to_d = _parse_range(from_, to)

    if format == "xlsx":
        rows, total, summary = _load(store_ctx, from_d, to_d, kind, q, MAX_EXPORT_ROWS, 0)
        if total > MAX_EXPORT_ROWS:
            raise PlatformError(
                f"That's {total:,} rows. Pick a shorter date range (max {MAX_EXPORT_ROWS:,} rows per file).",
                code="TOO_MANY_ROWS",
            )
        headers = ["Date", "Time", "SKU", "Item", "Brand", "Movement", "Channel", "Customer / Party", "Reference",
                   "Qty change", "Unit", "Stock after", "By", "Note"]
        data = [
            [r["date"], r["time"], r["sku"], r["item"], r["brand"], r["movement"], r["channel"], r["party"], r["reference"],
             r["qty_change"], r["unit"], r["stock_after"], r["by"], r["note"]]
            for r in rows
        ]
        store_name = store_ctx.store.get("name") or "Store"
        summary_rows = [["Store", store_name], ["From", summary["from"]], ["To", summary["to"]],
                        ["Movements", summary["total"]], ["", ""], ["Movement", "Count"]]
        summary_rows += [[b["movement"], b["movements"]] for b in summary["by_type"]]
        content = build_xlsx([
            ("Ledger", headers, data, [11, 7, 18, 30, 16, 22, 10, 26, 16, 11, 6, 11, 16, 36]),
            ("Summary", ["Stock ledger", ""], summary_rows, [22, 28]),
        ])
        fname = f"stock-ledger_{from_d.isoformat()}_to_{to_d.isoformat()}.xlsx"
        return Response(
            content=content,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="{fname}"'},
        )

    rows, total, summary = _load(store_ctx, from_d, to_d, kind, q, limit, (page - 1) * limit)
    return {"rows": rows, "total": total, "page": page, "limit": limit, "summary": summary}
