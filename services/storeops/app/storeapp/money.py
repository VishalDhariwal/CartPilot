import csv
import io
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo
from fastapi import APIRouter, Depends, Path, Query, Response
from pydantic import BaseModel, Field

from cartpilot_common.activity import log_activity
from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction
from cartpilot_common.errors import ConflictError, ForbiddenError, NotFoundError, PlatformError
from cartpilot_common.ids import new_id
from cartpilot_common.pricing import line_total

router = APIRouter(prefix="/api/stores/{store_id}/money", tags=["Store Money"])


class DayCloseRequest(BaseModel):
    business_date: date
    counted_cash_paise: int = Field(..., ge=0)
    kept_in_drawer_paise: int = Field(..., ge=0)
    note: Optional[str] = None
    opening_cash_paise: Optional[int] = Field(None, ge=0)


class ExpenseCreateRequest(BaseModel):
    spent_on: date
    category: str = Field(..., pattern=r"^(rent|electricity|salary|transport|tea_snacks|repairs|packaging|other)$")
    amount_paise: int = Field(..., gt=0)
    paid_from: str = Field(..., pattern=r"^(cash|upi|bank)$")
    note: Optional[str] = None


class SupplierPaymentRequest(BaseModel):
    supplier_id: str
    amount_paise: int = Field(..., gt=0)
    paid_from: str = Field(..., pattern=r"^(cash|upi|bank|cheque)$")
    paid_on: date
    reference: Optional[str] = None
    note: Optional[str] = None


def _check_money_permission(store_ctx: StoreContext) -> None:
    settings = store_ctx.store.get("settings") or {}
    can_see = store_ctx.role in ("owner", "manager") or bool(settings.get("staff_can_see_money", False))
    if not can_see:
        raise ForbiddenError("You do not have permission to view store money records.", code="MONEY_FORBIDDEN")


# ---------------------------------------------------------------------------
# Part A: Close the Day
# ---------------------------------------------------------------------------

@router.get("/day-close")
def get_day_close_preview(
    store_id: str = Path(...),
    date_str: Optional[str] = Query(None, alias="date"),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Computes preview for cash drawer closing on a given date (Spec 11 §8.1).
    """
    _check_money_permission(store_ctx)
    tz_name = store_ctx.store.get("timezone") or "Asia/Kolkata"
    try:
        tz = ZoneInfo(tz_name)
    except Exception:
        tz_name, tz = "Asia/Kolkata", ZoneInfo("Asia/Kolkata")

    now_local = datetime.now(timezone.utc).astimezone(tz)
    target_date = date.fromisoformat(date_str) if date_str else now_local.date()

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            # Check existing closing for target date
            cur.execute(
                "SELECT * FROM storeops.day_closings WHERE store_id = %s AND business_date = %s;",
                (store_id, target_date),
            )
            existing_row = cur.fetchone()
            existing_closing = dict(existing_row) if existing_row else None
            if existing_closing and existing_closing.get("closed_at"):
                existing_closing["closed_at"] = existing_closing["closed_at"].isoformat()

            # Previous closing's kept_in_drawer_paise
            cur.execute(
                "SELECT kept_in_drawer_paise FROM storeops.day_closings WHERE store_id = %s AND business_date < %s AND status = 'closed' ORDER BY business_date DESC LIMIT 1;",
                (store_id, target_date),
            )
            prev = cur.fetchone()
            opening_cash = int(prev["kept_in_drawer_paise"]) if prev else 0

            # Cash sales from POS
            cur.execute(
                """
                SELECT COALESCE(SUM(total_paise), 0) AS cash_sales_paise
                FROM pos.v_sales
                WHERE store_id = %s AND payment_mode = 'cash' AND status <> 'voided'
                  AND (sold_at AT TIME ZONE %s)::date = %s;
                """,
                (store_id, tz_name, target_date),
            )
            cash_sales = int(cur.fetchone()["cash_sales_paise"] or 0)

            # Cash from online orders
            cur.execute(
                """
                SELECT COALESCE(SUM(total_paise), 0) AS online_cash_paise
                FROM orders.v_orders
                WHERE store_id = %s AND collected_mode = 'cash' AND status = 'COMPLETED'
                  AND (COALESCE(updated_at, created_at) AT TIME ZONE %s)::date = %s;
                """,
                (store_id, tz_name, target_date),
            )
            cash_from_online = int(cur.fetchone()["online_cash_paise"] or 0)

            # Cash refunds
            cur.execute(
                """
                SELECT COALESCE(SUM(refund_paise), 0) AS cash_refunds_paise
                FROM pos.v_returns
                WHERE store_id = %s AND refund_mode = 'cash'
                  AND (created_at AT TIME ZONE %s)::date = %s;
                """,
                (store_id, tz_name, target_date),
            )
            cash_refunds = int(cur.fetchone()["cash_refunds_paise"] or 0)

            # Cash expenses
            cur.execute(
                """
                SELECT COALESCE(SUM(amount_paise), 0) AS cash_expenses_paise
                FROM storeops.expenses
                WHERE store_id = %s AND paid_from = 'cash' AND spent_on = %s AND deleted_at IS NULL;
                """,
                (store_id, target_date),
            )
            cash_expenses = int(cur.fetchone()["cash_expenses_paise"] or 0)

            # Cash supplier payments
            cur.execute(
                """
                SELECT COALESCE(SUM(amount_paise), 0) AS cash_supplier_payments_paise
                FROM procurement.v_supplier_payments
                WHERE store_id = %s AND paid_from = 'cash' AND paid_on = %s AND deleted_at IS NULL;
                """,
                (store_id, target_date),
            )
            cash_supplier_payments = int(cur.fetchone()["cash_supplier_payments_paise"] or 0)

            expected_cash = (
                opening_cash
                + cash_sales
                + cash_from_online
                - cash_refunds
                - cash_expenses
                - cash_supplier_payments
            )

            # UPI info
            cur.execute(
                """
                SELECT
                    COALESCE((SELECT SUM(total_paise) FROM pos.v_sales WHERE store_id = %s AND payment_mode = 'upi' AND status <> 'voided' AND (sold_at AT TIME ZONE %s)::date = %s), 0) +
                    COALESCE((SELECT SUM(total_paise) FROM orders.v_orders WHERE store_id = %s AND collected_mode = 'upi' AND status = 'COMPLETED' AND (COALESCE(updated_at, created_at) AT TIME ZONE %s)::date = %s), 0) -
                    COALESCE((SELECT SUM(refund_paise) FROM pos.v_returns WHERE store_id = %s AND refund_mode = 'upi' AND (created_at AT TIME ZONE %s)::date = %s), 0) AS upi_paise;
                """,
                (store_id, tz_name, target_date, store_id, tz_name, target_date, store_id, tz_name, target_date),
            )
            upi_paise = int(cur.fetchone()["upi_paise"] or 0)

            # Card info
            cur.execute(
                """
                SELECT
                    COALESCE((SELECT SUM(total_paise) FROM pos.v_sales WHERE store_id = %s AND payment_mode = 'card' AND status <> 'voided' AND (sold_at AT TIME ZONE %s)::date = %s), 0) +
                    COALESCE((SELECT SUM(total_paise) FROM orders.v_orders WHERE store_id = %s AND collected_mode = 'card' AND status = 'COMPLETED' AND (COALESCE(updated_at, created_at) AT TIME ZONE %s)::date = %s), 0) -
                    COALESCE((SELECT SUM(refund_paise) FROM pos.v_returns WHERE store_id = %s AND refund_mode = 'card' AND (created_at AT TIME ZONE %s)::date = %s), 0) AS card_paise;
                """,
                (store_id, tz_name, target_date, store_id, tz_name, target_date, store_id, tz_name, target_date),
            )
            card_paise = int(cur.fetchone()["card_paise"] or 0)

            # Paid online via website
            cur.execute(
                """
                SELECT COALESCE(SUM(total_paise), 0) AS paid_online_paise
                FROM orders.v_orders
                WHERE store_id = %s AND payment_status = 'paid' AND collected_mode IS NULL AND status = 'COMPLETED'
                  AND (COALESCE(updated_at, created_at) AT TIME ZONE %s)::date = %s;
                """,
                (store_id, tz_name, target_date),
            )
            paid_online_paise = int(cur.fetchone()["paid_online_paise"] or 0)

            # Recent 10 closings
            cur.execute(
                """
                SELECT id, business_date, expected_cash_paise, counted_cash_paise, difference_paise,
                       kept_in_drawer_paise, status, closed_by, closed_at
                FROM storeops.day_closings
                WHERE store_id = %s
                ORDER BY business_date DESC
                LIMIT 10;
                """,
                (store_id,),
            )
            recent_closings = [dict(r) for r in cur.fetchall()]
            for rc in recent_closings:
                if rc["closed_at"]:
                    rc["closed_at"] = rc["closed_at"].isoformat()

    return {
        "business_date": target_date.isoformat(),
        "opening_cash_paise": opening_cash,
        "cash_sales_paise": cash_sales,
        "cash_from_online_paise": cash_from_online,
        "cash_refunds_paise": cash_refunds,
        "cash_expenses_paise": cash_expenses,
        "cash_supplier_payments_paise": cash_supplier_payments,
        "expected_cash_paise": expected_cash,
        "upi_paise": upi_paise,
        "card_paise": card_paise,
        "paid_online_paise": paid_online_paise,
        "existing_closing": existing_closing,
        "recent_closings": recent_closings,
    }


@router.post("/day-close")
def close_the_day(
    req: DayCloseRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Closes the cash drawer for business_date. Recomputes all figures on the server (Spec 11 §8.1).
    """
    tz_name = store_ctx.store.get("timezone") or "Asia/Kolkata"
    target_date = req.business_date

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id, status FROM storeops.day_closings WHERE store_id = %s AND business_date = %s FOR UPDATE;",
                (store_id, target_date),
            )
            existing = cur.fetchone()
            if existing and existing["status"] == "closed":
                raise ConflictError(f"Day {target_date} is already closed.", code="DAY_ALREADY_CLOSED")

            # Determine opening cash
            if req.opening_cash_paise is not None:
                opening_cash = req.opening_cash_paise
            else:
                cur.execute(
                    "SELECT kept_in_drawer_paise FROM storeops.day_closings WHERE store_id = %s AND business_date < %s AND status = 'closed' ORDER BY business_date DESC LIMIT 1;",
                    (store_id, target_date),
                )
                prev = cur.fetchone()
                opening_cash = int(prev["kept_in_drawer_paise"]) if prev else 0

            # Recompute all authoritative figures
            cur.execute(
                """
                SELECT COALESCE(SUM(total_paise), 0) AS cash_sales_paise
                FROM pos.v_sales
                WHERE store_id = %s AND payment_mode = 'cash' AND status <> 'voided'
                  AND (sold_at AT TIME ZONE %s)::date = %s;
                """,
                (store_id, tz_name, target_date),
            )
            cash_sales = int(cur.fetchone()["cash_sales_paise"] or 0)

            cur.execute(
                """
                SELECT COALESCE(SUM(total_paise), 0) AS online_cash_paise
                FROM orders.v_orders
                WHERE store_id = %s AND collected_mode = 'cash' AND status = 'COMPLETED'
                  AND (COALESCE(updated_at, created_at) AT TIME ZONE %s)::date = %s;
                """,
                (store_id, tz_name, target_date),
            )
            cash_from_online = int(cur.fetchone()["online_cash_paise"] or 0)

            cur.execute(
                """
                SELECT COALESCE(SUM(refund_paise), 0) AS cash_refunds_paise
                FROM pos.v_returns
                WHERE store_id = %s AND refund_mode = 'cash'
                  AND (created_at AT TIME ZONE %s)::date = %s;
                """,
                (store_id, tz_name, target_date),
            )
            cash_refunds = int(cur.fetchone()["cash_refunds_paise"] or 0)

            cur.execute(
                "SELECT COALESCE(SUM(amount_paise), 0) AS cash_expenses_paise FROM storeops.expenses WHERE store_id = %s AND paid_from = 'cash' AND spent_on = %s AND deleted_at IS NULL;",
                (store_id, target_date),
            )
            cash_expenses = int(cur.fetchone()["cash_expenses_paise"] or 0)

            cur.execute(
                "SELECT COALESCE(SUM(amount_paise), 0) AS cash_supplier_payments_paise FROM procurement.v_supplier_payments WHERE store_id = %s AND paid_from = 'cash' AND paid_on = %s AND deleted_at IS NULL;",
                (store_id, target_date),
            )
            cash_supplier_payments = int(cur.fetchone()["cash_supplier_payments_paise"] or 0)

            expected_cash = (
                opening_cash
                + cash_sales
                + cash_from_online
                - cash_refunds
                - cash_expenses
                - cash_supplier_payments
            )
            counted_cash = req.counted_cash_paise
            difference_paise = counted_cash - expected_cash

            if abs(difference_paise) > 10000 and not (req.note or "").strip():
                raise PlatformError("A note is required when cash difference exceeds ₹100", code="NOTE_REQUIRED")

            # UPI & Card info
            cur.execute(
                """
                SELECT
                    COALESCE((SELECT SUM(total_paise) FROM pos.v_sales WHERE store_id = %s AND payment_mode = 'upi' AND status <> 'voided' AND (sold_at AT TIME ZONE %s)::date = %s), 0) +
                    COALESCE((SELECT SUM(total_paise) FROM orders.v_orders WHERE store_id = %s AND collected_mode = 'upi' AND status = 'COMPLETED' AND (COALESCE(updated_at, created_at) AT TIME ZONE %s)::date = %s), 0) -
                    COALESCE((SELECT SUM(refund_paise) FROM pos.v_returns WHERE store_id = %s AND refund_mode = 'upi' AND (created_at AT TIME ZONE %s)::date = %s), 0) AS upi_paise;
                """,
                (store_id, tz_name, target_date, store_id, tz_name, target_date, store_id, tz_name, target_date),
            )
            upi_paise = int(cur.fetchone()["upi_paise"] or 0)

            cur.execute(
                """
                SELECT
                    COALESCE((SELECT SUM(total_paise) FROM pos.v_sales WHERE store_id = %s AND payment_mode = 'card' AND status <> 'voided' AND (sold_at AT TIME ZONE %s)::date = %s), 0) +
                    COALESCE((SELECT SUM(total_paise) FROM orders.v_orders WHERE store_id = %s AND collected_mode = 'card' AND status = 'COMPLETED' AND (COALESCE(updated_at, created_at) AT TIME ZONE %s)::date = %s), 0) -
                    COALESCE((SELECT SUM(refund_paise) FROM pos.v_returns WHERE store_id = %s AND refund_mode = 'card' AND (created_at AT TIME ZONE %s)::date = %s), 0) AS card_paise;
                """,
                (store_id, tz_name, target_date, store_id, tz_name, target_date, store_id, tz_name, target_date),
            )
            card_paise = int(cur.fetchone()["card_paise"] or 0)

            close_id = existing["id"] if existing else new_id("close")
            if existing:
                cur.execute(
                    """
                    UPDATE storeops.day_closings
                    SET opening_cash_paise = %s,
                        cash_sales_paise = %s,
                        cash_from_online_paise = %s,
                        cash_refunds_paise = %s,
                        cash_expenses_paise = %s,
                        cash_supplier_payments_paise = %s,
                        expected_cash_paise = %s,
                        counted_cash_paise = %s,
                        difference_paise = %s,
                        kept_in_drawer_paise = %s,
                        upi_paise = %s,
                        card_paise = %s,
                        note = %s,
                        status = 'closed',
                        closed_by = %s,
                        closed_at = now()
                    WHERE id = %s RETURNING *;
                    """,
                    (
                        opening_cash, cash_sales, cash_from_online, cash_refunds,
                        cash_expenses, cash_supplier_payments, expected_cash,
                        counted_cash, difference_paise, req.kept_in_drawer_paise,
                        upi_paise, card_paise, req.note, store_ctx.user_id, close_id,
                    ),
                )
            else:
                cur.execute(
                    """
                    INSERT INTO storeops.day_closings (
                        id, tenant_id, store_id, business_date, opening_cash_paise, cash_sales_paise,
                        cash_from_online_paise, cash_refunds_paise, cash_expenses_paise,
                        cash_supplier_payments_paise, expected_cash_paise, counted_cash_paise,
                        difference_paise, kept_in_drawer_paise, upi_paise, card_paise,
                        note, status, closed_by, closed_at
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'closed', %s, now())
                    RETURNING *;
                    """,
                    (
                        close_id, store_ctx.tenant_id, store_id, target_date, opening_cash, cash_sales,
                        cash_from_online, cash_refunds, cash_expenses, cash_supplier_payments,
                        expected_cash, counted_cash, difference_paise, req.kept_in_drawer_paise,
                        upi_paise, card_paise, req.note, store_ctx.user_id,
                    ),
                )
            saved_closing = dict(cur.fetchone())

        diff_summary = "exact" if difference_paise == 0 else (f"short ₹{abs(difference_paise)//100:,}" if difference_paise < 0 else f"excess ₹{difference_paise//100:,}")
        log_activity(
            conn,
            store_ctx,
            action="day_close",
            summary=f"Day closed for {target_date}: cash {diff_summary}",
            amount_paise=abs(difference_paise),
            entity_type="day_closing",
            entity_id=close_id,
        )

    return {"message": "Day closed successfully", "closing": saved_closing}


@router.post("/day-close/{close_id}/reopen")
def reopen_day_close(
    close_id: str = Path(...),
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner"})),
):
    """Reopens a closed day (owner only)."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE storeops.day_closings
                SET status = 'reopened', reopened_by = %s, reopened_at = now()
                WHERE id = %s AND store_id = %s RETURNING *;
                """,
                (store_ctx.user_id, close_id, store_id),
            )
            row = cur.fetchone()
            if not row:
                raise NotFoundError("Day closing not found")

        log_activity(
            conn,
            store_ctx,
            action="day_reopen",
            summary=f"Reopened day close for {row['business_date']}",
            entity_type="day_closing",
            entity_id=close_id,
        )

    return {"message": "Day closing reopened", "closing": dict(row)}


# ---------------------------------------------------------------------------
# Part A: Sales Breakdown
# ---------------------------------------------------------------------------

@router.get("/sales")
def get_sales_overview(
    store_id: str = Path(...),
    from_date: Optional[str] = Query(None, alias="from"),
    to_date: Optional[str] = Query(None, alias="to"),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Sales summary, daily trends, payment mode breakdown, and top selling items (Spec 11 §8.2).
    """
    _check_money_permission(store_ctx)
    tz_name = store_ctx.store.get("timezone") or "Asia/Kolkata"
    try:
        tz = ZoneInfo(tz_name)
    except Exception:
        tz_name, tz = "Asia/Kolkata", ZoneInfo("Asia/Kolkata")

    now_local = datetime.now(timezone.utc).astimezone(tz)
    t_date = date.fromisoformat(to_date) if to_date else now_local.date()
    f_date = date.fromisoformat(from_date) if from_date else (t_date - timedelta(days=6))

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            # 1. POS sales by day
            cur.execute(
                """
                SELECT
                    (sold_at AT TIME ZONE %s)::date AS s_date,
                    payment_mode,
                    COUNT(*) AS bills,
                    SUM(total_paise) AS total_paise
                FROM pos.v_sales
                WHERE store_id = %s AND status <> 'voided'
                  AND (sold_at AT TIME ZONE %s)::date BETWEEN %s AND %s
                GROUP BY (sold_at AT TIME ZONE %s)::date, payment_mode;
                """,
                (tz_name, store_id, tz_name, f_date, t_date, tz_name),
            )
            pos_rows = cur.fetchall()

            # 2. Online completed sales by day
            cur.execute(
                """
                SELECT
                    (COALESCE(updated_at, created_at) AT TIME ZONE %s)::date AS o_date,
                    collected_mode,
                    payment_status,
                    COUNT(*) AS orders_count,
                    SUM(total_paise) AS total_paise
                FROM orders.v_orders
                WHERE store_id = %s AND status = 'COMPLETED'
                  AND (COALESCE(updated_at, created_at) AT TIME ZONE %s)::date BETWEEN %s AND %s
                GROUP BY (COALESCE(updated_at, created_at) AT TIME ZONE %s)::date, collected_mode, payment_status;
                """,
                (tz_name, store_id, tz_name, f_date, t_date, tz_name),
            )
            online_rows = cur.fetchall()

            # 3. Refunds by day
            cur.execute(
                """
                SELECT
                    (created_at AT TIME ZONE %s)::date AS r_date,
                    refund_mode,
                    SUM(refund_paise) AS total_paise
                FROM pos.v_returns
                WHERE store_id = %s
                  AND (created_at AT TIME ZONE %s)::date BETWEEN %s AND %s
                GROUP BY (created_at AT TIME ZONE %s)::date, refund_mode;
                """,
                (tz_name, store_id, tz_name, f_date, t_date, tz_name),
            )
            refund_rows = cur.fetchall()

            # 4. Top 10 items by revenue
            cur.execute(
                """
                SELECT
                    p.id AS product_id,
                    p.name,
                    p.unit,
                    SUM(psi.qty) AS total_qty,
                    SUM(psi.qty) AS qty,
                    SUM(psi.line_total_paise - psi.discount_paise) AS total_revenue_paise,
                    SUM(psi.line_total_paise - psi.discount_paise) AS revenue_paise
                FROM pos.v_sale_lines psi
                JOIN pos.v_sales ps ON ps.id = psi.pos_sale_id
                JOIN catalog.v_items p ON p.id = psi.product_id
                WHERE ps.store_id = %s AND ps.status <> 'voided'
                  AND (ps.sold_at AT TIME ZONE %s)::date BETWEEN %s AND %s
                GROUP BY p.id, p.name, p.unit
                ORDER BY total_revenue_paise DESC
                LIMIT 10;
                """,
                (store_id, tz_name, f_date, t_date),
            )
            top_items = [dict(r) for r in cur.fetchall()]

    # Aggregate by day
    days_map: Dict[str, Dict[str, int]] = {}
    curr = f_date
    while curr <= t_date:
        days_map[curr.isoformat()] = {"counter": 0, "online": 0, "refunds": 0}
        curr += timedelta(days=1)

    by_mode = {"cash": 0, "upi": 0, "card": 0, "online_paid": 0}
    total_counter = 0
    total_online = 0
    total_refunds = 0
    total_bills = 0

    for r in pos_rows:
        ds = r["s_date"].isoformat()
        amt = int(r["total_paise"] or 0)
        mode = r["payment_mode"]
        if ds in days_map:
            days_map[ds]["counter"] += amt
        total_counter += amt
        total_bills += int(r["bills"] or 0)
        if mode in by_mode:
            by_mode[mode] += amt

    for r in online_rows:
        ds = r["o_date"].isoformat()
        amt = int(r["total_paise"] or 0)
        if ds in days_map:
            days_map[ds]["online"] += amt
        total_online += amt
        cm = r.get("collected_mode")
        if cm in by_mode:
            by_mode[cm] += amt
        else:
            by_mode["online_paid"] += amt

    for r in refund_rows:
        ds = r["r_date"].isoformat()
        amt = int(r["total_paise"] or 0)
        if ds in days_map:
            days_map[ds]["refunds"] += amt
        total_refunds += amt
        rm = r.get("refund_mode")
        if rm in by_mode:
            by_mode[rm] -= amt

    net_sales = total_counter + total_online - total_refunds
    avg_bill = (total_counter // total_bills) if total_bills > 0 else 0

    by_day = [
        {"date": d, "counter": v["counter"], "online": v["online"], "refunds": v["refunds"]}
        for d, v in sorted(days_map.items())
    ]

    return {
        "totals": {
            "sales_paise": net_sales,
            "counter_paise": total_counter,
            "online_paise": total_online,
            "refunds_paise": total_refunds,
            "bills": total_bills,
            "avg_bill_paise": avg_bill,
        },
        "by_day": by_day,
        "by_mode": by_mode,
        "top_items": top_items,
    }


# ---------------------------------------------------------------------------
# Part A: Profit
# ---------------------------------------------------------------------------

@router.get("/profit")
def get_profit_overview(
    store_id: str = Path(...),
    from_date: Optional[str] = Query(None, alias="from"),
    to_date: Optional[str] = Query(None, alias="to"),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Gross profit and cost coverage calculations (Spec 11 §8.3).
    """
    _check_money_permission(store_ctx)
    tz_name = store_ctx.store.get("timezone") or "Asia/Kolkata"
    try:
        tz = ZoneInfo(tz_name)
    except Exception:
        tz_name, tz = "Asia/Kolkata", ZoneInfo("Asia/Kolkata")

    now_local = datetime.now(timezone.utc).astimezone(tz)
    t_date = date.fromisoformat(to_date) if to_date else now_local.date()
    f_date = date.fromisoformat(from_date) if from_date else (t_date - timedelta(days=29))

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            # POS items
            cur.execute(
                """
                SELECT
                    p.id AS product_id,
                    p.name,
                    p.unit,
                    psi.qty,
                    psi.line_total_paise,
                    psi.discount_paise,
                    psi.cost_paise,
                    psi.cost_unit_qty,
                    sp.price_paise AS current_price_paise,
                    sp.cost_paise AS current_cost_paise,
                    sp.cost_unit_qty AS current_cost_unit_qty,
                    sp.price_unit_qty
                FROM pos.v_sale_lines psi
                JOIN pos.v_sales ps ON ps.id = psi.pos_sale_id
                JOIN catalog.v_items p ON p.id = psi.product_id
                LEFT JOIN catalog.v_store_prices sp ON sp.store_id = ps.store_id AND sp.product_id = psi.product_id
                WHERE ps.store_id = %s AND ps.status <> 'voided'
                  AND (ps.sold_at AT TIME ZONE %s)::date BETWEEN %s AND %s;
                """,
                (store_id, tz_name, f_date, t_date),
            )
            pos_lines = cur.fetchall()

            # Online items
            cur.execute(
                """
                SELECT
                    p.id AS product_id,
                    p.name,
                    p.unit,
                    oi.qty,
                    oi.line_total_paise,
                    0 AS discount_paise,
                    oi.cost_paise,
                    oi.cost_unit_qty,
                    sp.price_paise AS current_price_paise,
                    sp.cost_paise AS current_cost_paise,
                    sp.cost_unit_qty AS current_cost_unit_qty,
                    sp.price_unit_qty
                FROM orders.v_order_lines oi
                JOIN orders o ON o.id = oi.order_id
                JOIN catalog.v_items p ON p.id = oi.product_id
                LEFT JOIN catalog.v_store_prices sp ON sp.store_id = o.store_id AND sp.product_id = oi.product_id
                WHERE o.store_id = %s AND o.status = 'COMPLETED'
                  AND (COALESCE(o.updated_at, o.created_at) AT TIME ZONE %s)::date BETWEEN %s AND %s;
                """,
                (store_id, tz_name, f_date, t_date),
            )
            online_lines = cur.fetchall()

            # Expenses in range
            cur.execute(
                """
                SELECT COALESCE(SUM(amount_paise), 0) AS expenses_paise
                FROM storeops.expenses
                WHERE store_id = %s AND spent_on BETWEEN %s AND %s AND deleted_at IS NULL;
                """,
                (store_id, f_date, t_date),
            )
            expenses_paise = int(cur.fetchone()["expenses_paise"] or 0)

            # Check items currently selling below cost
            cur.execute(
                """
                SELECT
                    p.id AS product_id,
                    p.name,
                    p.unit,
                    sp.price_paise,
                    sp.price_unit_qty,
                    sp.cost_paise,
                    sp.cost_unit_qty
                FROM catalog.v_store_prices sp
                JOIN catalog.v_items p ON p.id = sp.product_id
                WHERE sp.store_id = %s AND sp.active = true
                  AND sp.cost_paise IS NOT NULL
                  AND (sp.price_paise::numeric / sp.price_unit_qty) < (sp.cost_paise::numeric / sp.cost_unit_qty);
                """,
                (store_id,),
            )
            below_cost_items = [dict(r) for r in cur.fetchall()]

    item_profit_map: Dict[str, Dict[str, Any]] = {}
    total_rev_all = 0
    total_rev_known = 0
    total_profit = 0

    all_lines = list(pos_lines) + list(online_lines)
    for l in all_lines:
        pid = l["product_id"]
        net_rev = l["line_total_paise"] - (l["discount_paise"] or 0)
        total_rev_all += net_rev
        c_paise = l["cost_paise"]

        if pid not in item_profit_map:
            item_profit_map[pid] = {
                "product_id": pid,
                "name": l["name"],
                "unit": l["unit"],
                "qty": 0,
                "revenue_paise": 0,
                "profit_paise": 0,
            }
        item_profit_map[pid]["qty"] += l["qty"]
        item_profit_map[pid]["revenue_paise"] += net_rev

        if c_paise is not None:
            total_rev_known += net_rev
            line_cost = line_total(l["qty"], c_paise, l["cost_unit_qty"] or 1)
            p = net_rev - line_cost
            total_profit += p
            item_profit_map[pid]["profit_paise"] += p

    coverage_pct = round((total_rev_known / total_rev_all * 100), 1) if total_rev_all > 0 else None
    profit_after_expenses = total_profit - expenses_paise

    top_profit_items = sorted(item_profit_map.values(), key=lambda x: x["profit_paise"], reverse=True)[:10]

    return {
        "gross_profit_paise": total_profit,
        "cost_coverage_pct": coverage_pct,
        "expenses_paise": expenses_paise,
        "profit_after_expenses_paise": profit_after_expenses,
        "top_items": top_profit_items,
        "below_cost_items": below_cost_items,
    }


# ---------------------------------------------------------------------------
# Part B: Expenses
# ---------------------------------------------------------------------------

@router.get("/expenses")
def list_expenses(
    store_id: str = Path(...),
    from_date: Optional[str] = Query(None, alias="from"),
    to_date: Optional[str] = Query(None, alias="to"),
    category: Optional[str] = Query(None),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Lists store expenses with category totals."""
    _check_money_permission(store_ctx)
    conditions = ["store_id = %s", "deleted_at IS NULL"]
    params: List[Any] = [store_id]
    if from_date:
        conditions.append("spent_on >= %s")
        params.append(date.fromisoformat(from_date))
    if to_date:
        conditions.append("spent_on <= %s")
        params.append(date.fromisoformat(to_date))
    if category:
        conditions.append("category = %s")
        params.append(category)

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT id, spent_on, category, amount_paise, paid_from, note, created_by, created_at
                FROM storeops.expenses
                WHERE {' AND '.join(conditions)}
                ORDER BY spent_on DESC, created_at DESC;
                """,
                tuple(params),
            )
            rows = [dict(r) for r in cur.fetchall()]
            for r in rows:
                if r["created_at"]:
                    r["created_at"] = r["created_at"].isoformat()

    total_paise = sum(r["amount_paise"] for r in rows)
    by_category: Dict[str, int] = {}
    for r in rows:
        cat = r["category"]
        by_category[cat] = by_category.get(cat, 0) + r["amount_paise"]

    return {"expenses": rows, "total_paise": total_paise, "by_category": by_category}


@router.post("/expenses")
def create_expense(
    req: ExpenseCreateRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """Creates a store expense."""
    exp_id = new_id("exp")
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO storeops.expenses (id, tenant_id, store_id, spent_on, category, amount_paise, paid_from, note, created_by, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, now())
                RETURNING *;
                """,
                (exp_id, store_ctx.tenant_id, store_id, req.spent_on, req.category, req.amount_paise, req.paid_from, req.note, store_ctx.user_id),
            )
            created = dict(cur.fetchone())

        log_activity(
            conn,
            store_ctx,
            action="expense_add",
            summary=f"Added expense: ₹{req.amount_paise//100:,} for {req.category} ({req.paid_from})",
            amount_paise=req.amount_paise,
            entity_type="expense",
            entity_id=exp_id,
        )

    return {"message": "Expense recorded", "expense": created}


@router.delete("/expenses/{expense_id}")
def delete_expense(
    expense_id: str = Path(...),
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner"})),
):
    """Soft deletes an expense (owner only)."""
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE storeops.expenses
                SET deleted_at = now(), deleted_by = %s
                WHERE id = %s AND store_id = %s AND deleted_at IS NULL
                RETURNING *;
                """,
                (store_ctx.user_id, expense_id, store_id),
            )
            row = cur.fetchone()
            if not row:
                raise NotFoundError("Expense not found or already deleted")

        log_activity(
            conn,
            store_ctx,
            action="expense_delete",
            summary=f"Deleted expense: ₹{row['amount_paise']//100:,} for {row['category']}",
            amount_paise=row["amount_paise"],
            entity_type="expense",
            entity_id=expense_id,
        )

    return {"message": "Expense deleted"}


# ---------------------------------------------------------------------------
# Part B: Supplier Dues & Payments
# ---------------------------------------------------------------------------

@router.get("/supplier-dues")
def get_supplier_dues(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Computes outstanding dues per supplier (Spec 11 §8.5).
    """
    _check_money_permission(store_ctx)
    tz_name = store_ctx.store.get("timezone") or "Asia/Kolkata"
    try:
        tz = ZoneInfo(tz_name)
    except Exception:
        tz_name, tz = "Asia/Kolkata", ZoneInfo("Asia/Kolkata")
    today_date = datetime.now(timezone.utc).astimezone(tz).date()

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    s.id AS supplier_id,
                    s.name,
                    s.phone,
                    s.payment_terms_days,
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
                    MIN(gr.received_at) FILTER (WHERE gi.id IS NOT NULL) AS oldest_grn_date
                FROM procurement.suppliers s
                LEFT JOIN procurement.purchase_orders po ON po.supplier_id = s.id AND po.store_id = %s
                LEFT JOIN procurement.goods_receipts gr ON gr.po_id = po.id AND gr.store_id = %s
                LEFT JOIN procurement.grn_items gi ON gi.grn_id = gr.id
                WHERE s.active = true
                GROUP BY s.id, s.name, s.phone, s.payment_terms_days, s.address;
                """,
                (store_id, store_id, store_id),
            )
            rows = cur.fetchall()

    results = []
    total_due_all = 0
    for r in rows:
        received = int(r["total_received_paise"] or 0)
        paid = int(r["total_paid_paise"] or 0)
        due = received - paid
        total_due_all += max(0, due)

        terms = int(r["payment_terms_days"] or 7)
        oldest = r.get("oldest_grn_date")
        if oldest:
            due_date = oldest.date() + timedelta(days=terms)
        else:
            due_date = today_date + timedelta(days=terms)

        days_until_due = (due_date - today_date).days
        is_overdue = due > 0 and days_until_due < 0
        is_due_soon = due > 0 and 0 <= days_until_due <= 3

        status_tag = "clear"
        if is_overdue:
            status_tag = "overdue"
        elif is_due_soon:
            status_tag = "due_soon"
        elif due > 0:
            status_tag = "upcoming"

        results.append({
            "supplier_id": r["supplier_id"],
            "name": r["name"],
            "phone": r["phone"],
            "payment_terms_days": terms,
            "delivery_lead_days": r["delivery_lead_days"],
            "note": r["note"],
            "total_received_paise": received,
            "total_paid_paise": paid,
            "due_paise": due,
            "due_date": due_date.isoformat(),
            "days_until_due": days_until_due,
            "status": status_tag,
        })

    # Sort: overdue (red) -> due <= 3 days (amber) -> rest
    priority = {"overdue": 0, "due_soon": 1, "upcoming": 2, "clear": 3}
    results.sort(key=lambda x: (priority.get(x["status"], 3), x["days_until_due"]))

    return {"suppliers": results, "total_due_paise": total_due_all}


@router.post("/supplier-payments")
def record_supplier_payment(
    req: SupplierPaymentRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """Records a payment made to a supplier."""
    pay_id = new_id("spay")
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT name FROM procurement.suppliers WHERE id = %s AND store_id = %s;", (req.supplier_id, store_id))
            sup = cur.fetchone()
            if not sup:
                raise NotFoundError("Supplier not found")
            sup_name = sup["name"]

            cur.execute(
                """
                INSERT INTO procurement.supplier_payments (
                    id, tenant_id, store_id, supplier_id, amount_paise, paid_from, paid_on, reference, note, created_by, created_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now())
                RETURNING *;
                """,
                (
                    pay_id, store_ctx.tenant_id, store_id, req.supplier_id, req.amount_paise,
                    req.paid_from, req.paid_on, req.reference, req.note, store_ctx.user_id,
                ),
            )
            created = dict(cur.fetchone())

        log_activity(
            conn,
            store_ctx,
            action="supplier_paid",
            summary=f"Paid ₹{req.amount_paise//100:,} to {sup_name} ({req.paid_from})",
            amount_paise=req.amount_paise,
            entity_type="supplier_payment",
            entity_id=pay_id,
        )

    return {"message": "Payment recorded", "payment": created}


@router.get("/supplier-payments")
def list_supplier_payments(
    store_id: str = Path(...),
    supplier_id: Optional[str] = Query(None),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Lists payments made to suppliers."""
    _check_money_permission(store_ctx)
    conditions = ["sp.store_id = %s", "sp.deleted_at IS NULL"]
    params: List[Any] = [store_id]
    if supplier_id:
        conditions.append("sp.supplier_id = %s")
        params.append(supplier_id)

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT sp.*, s.name AS supplier_name
                FROM procurement.supplier_payments sp
                JOIN procurement.suppliers s ON s.id = sp.supplier_id
                WHERE {' AND '.join(conditions)}
                ORDER BY sp.paid_on DESC, sp.created_at DESC;
                """,
                tuple(params),
            )
            rows = [dict(r) for r in cur.fetchall()]
            for r in rows:
                if r.get("created_at"):
                    r["created_at"] = r["created_at"].isoformat()

    return {"payments": rows}


# ---------------------------------------------------------------------------
# Part B: Returns & Voids List
# ---------------------------------------------------------------------------

@router.get("/returns")
def list_returns(
    store_id: str = Path(...),
    from_date: Optional[str] = Query(None, alias="from"),
    to_date: Optional[str] = Query(None, alias="to"),
    created_by: Optional[str] = Query(None),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Lists counter returns and cancelled bills (Spec 11 §8.7)."""
    _check_money_permission(store_ctx)
    tz_name = store_ctx.store.get("timezone") or "Asia/Kolkata"
    conditions = ["r.store_id = %s"]
    params: List[Any] = [store_id]

    if from_date:
        conditions.append("(r.created_at AT TIME ZONE %s)::date >= %s")
        params.extend([tz_name, date.fromisoformat(from_date)])
    if to_date:
        conditions.append("(r.created_at AT TIME ZONE %s)::date <= %s")
        params.extend([tz_name, date.fromisoformat(to_date)])
    if created_by:
        conditions.append("r.created_by = %s")
        params.append(created_by)

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT
                    r.id, r.pos_sale_id, r.kind, r.reason, r.refund_paise, r.refund_mode,
                    r.restock, r.created_by, r.created_at,
                    u.name AS created_by_name,
                    ps.total_paise AS original_sale_total_paise,
                    (
                        SELECT json_agg(json_build_object(
                            'product_id', ri.product_id,
                            'name', p.name,
                            'unit', p.unit,
                            'qty', ri.qty,
                            'refund_paise', ri.refund_paise
                        ))
                        FROM pos.v_return_items ri
                        JOIN catalog.v_items p ON p.id = ri.product_id
                        WHERE ri.pos_return_id = r.id
                    ) AS items
                FROM pos.v_returns r
                JOIN pos.v_sales ps ON ps.id = r.pos_sale_id
                LEFT JOIN identity.v_staff_names u ON u.id = r.created_by
                WHERE {' AND '.join(conditions)}
                ORDER BY r.created_at DESC;
                """,
                tuple(params),
            )
            rows = [dict(r) for r in cur.fetchall()]
            for r in rows:
                if r.get("created_at"):
                    r["created_at"] = r["created_at"].isoformat()

    return {"returns": rows}


# ---------------------------------------------------------------------------
# Part B: GST Export
# ---------------------------------------------------------------------------

@router.get("/gst")
def get_gst_report(
    store_id: str = Path(...),
    month: str = Query(..., pattern=r"^\d{4}-\d{2}$"),
    format: Optional[str] = Query("json", pattern=r"^(json|csv)$"),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Monthly GST breakdown for the CA (Spec 11 §8.8).
    Returns taxable value, CGST, SGST, and total tax by tax rate.
    """
    _check_money_permission(store_ctx)
    tz_name = store_ctx.store.get("timezone") or "Asia/Kolkata"
    year, m_num = int(month[:4]), int(month[5:7])
    start_date = date(year, m_num, 1)
    if m_num == 12:
        end_date = date(year + 1, 1, 1) - timedelta(days=1)
    else:
        end_date = date(year, m_num + 1, 1) - timedelta(days=1)

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            # POS sales line-level GST
            cur.execute(
                """
                SELECT
                    (psi.tax_paise * 10000 / NULLIF(psi.line_total_paise - psi.discount_paise - psi.tax_paise, 0)) AS computed_rate,
                    psi.line_total_paise - psi.discount_paise AS net_line_paise,
                    psi.tax_paise,
                    p.name AS product_name,
                    p.ean
                FROM pos.v_sale_lines psi
                JOIN pos.v_sales ps ON ps.id = psi.pos_sale_id
                JOIN catalog.v_items p ON p.id = psi.product_id
                WHERE ps.store_id = %s AND ps.status <> 'voided'
                  AND (ps.sold_at AT TIME ZONE %s)::date BETWEEN %s AND %s;
                """,
                (store_id, tz_name, start_date, end_date),
            )
            pos_lines = cur.fetchall()

            # Online order items line-level GST
            cur.execute(
                """
                SELECT
                    (oi.tax_paise * 10000 / NULLIF(oi.line_total_paise - oi.tax_paise, 0)) AS computed_rate,
                    oi.line_total_paise AS net_line_paise,
                    oi.tax_paise,
                    oi.name_snapshot AS product_name,
                    '' AS ean
                FROM orders.v_order_lines oi
                JOIN orders o ON o.id = oi.order_id
                WHERE o.store_id = %s AND o.status = 'COMPLETED'
                  AND (COALESCE(o.updated_at, o.created_at) AT TIME ZONE %s)::date BETWEEN %s AND %s;
                """,
                (store_id, tz_name, start_date, end_date),
            )
            online_lines = cur.fetchall()

    rates_map: Dict[str, Dict[str, int]] = {}
    line_details = []

    for l in list(pos_lines) + list(online_lines):
        net_rev = l["net_line_paise"]
        tax = l["tax_paise"] or 0
        taxable = net_rev - tax
        cgst = tax // 2
        sgst = tax - cgst

        # Estimate standard Indian slab: 0%, 5%, 12%, 18%, 28%
        pct = round((tax * 100.0 / taxable)) if taxable > 0 else 0
        if pct <= 1:
            slab = "0%"
        elif pct <= 7:
            slab = "5%"
        elif pct <= 15:
            slab = "12%"
        elif pct <= 22:
            slab = "18%"
        else:
            slab = "28%"

        if slab not in rates_map:
            rates_map[slab] = {"slab": slab, "taxable_paise": 0, "cgst_paise": 0, "sgst_paise": 0, "tax_paise": 0, "total_paise": 0}
        rates_map[slab]["taxable_paise"] += taxable
        rates_map[slab]["cgst_paise"] += cgst
        rates_map[slab]["sgst_paise"] += sgst
        rates_map[slab]["tax_paise"] += tax
        rates_map[slab]["total_paise"] += net_rev

        line_details.append({
            "product_name": l["product_name"],
            "ean": l.get("ean", ""),
            "slab": slab,
            "taxable_paise": taxable,
            "cgst_paise": cgst,
            "sgst_paise": sgst,
            "tax_paise": tax,
            "total_paise": net_rev,
        })

    rates_summary = sorted(rates_map.values(), key=lambda x: int(x["slab"].rstrip("%")))
    total_taxable = sum(r["taxable_paise"] for r in rates_summary)
    total_cgst = sum(r["cgst_paise"] for r in rates_summary)
    total_sgst = sum(r["sgst_paise"] for r in rates_summary)
    total_tax = sum(r["tax_paise"] for r in rates_summary)

    if format == "csv":
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(["GST Slab", "Taxable Value (₹)", "CGST (₹)", "SGST (₹)", "Total Tax (₹)", "Total Gross (₹)"])
        for r in rates_summary:
            writer.writerow([
                r["slab"],
                f"{r['taxable_paise']/100:.2f}",
                f"{r['cgst_paise']/100:.2f}",
                f"{r['sgst_paise']/100:.2f}",
                f"{r['tax_paise']/100:.2f}",
                f"{r['total_paise']/100:.2f}",
            ])
        writer.writerow([
            "Total",
            f"{total_taxable/100:.2f}",
            f"{total_cgst/100:.2f}",
            f"{total_sgst/100:.2f}",
            f"{total_tax/100:.2f}",
            f"{(total_taxable+total_tax)/100:.2f}",
        ])
        return Response(
            content=output.getvalue(),
            media_type="text/csv",
            headers={"Content-Disposition": f"attachment; filename=gst_summary_{month}.csv"},
        )

    return {
        "month": month,
        "rates": rates_summary,
        "totals": {
            "taxable_paise": total_taxable,
            "cgst_paise": total_cgst,
            "sgst_paise": total_sgst,
            "tax_paise": total_tax,
        },
        "disclaimer": "For your CA. CartPilot doesn't file GST.",
    }
