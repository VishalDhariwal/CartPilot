from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo
from fastapi import APIRouter, Depends, Path, Query

from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction

router = APIRouter(prefix="/api/stores/{store_id}/staff", tags=["Store Staff"])


@router.get("/activity")
def list_staff_activity(
    store_id: str = Path(...),
    actor: Optional[str] = Query(None),
    action: Optional[str] = Query(None),
    from_date: Optional[str] = Query(None, alias="from"),
    to_date: Optional[str] = Query(None, alias="to"),
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=200),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Paginated store_activity audit trail (Spec 11 §12.2).
    """
    conditions = ["store_id = %s"]
    params: List[Any] = [store_id]

    if actor:
        conditions.append("(actor_user_id = %s OR actor_name ILIKE %s)")
        params.extend([actor, f"%{actor}%"])
    if action:
        conditions.append("action = %s")
        params.append(action)
    if from_date:
        conditions.append("created_at >= %s")
        params.append(date.fromisoformat(from_date))
    if to_date:
        conditions.append("created_at <= %s")
        params.append(date.fromisoformat(to_date) + timedelta(days=1))

    where_sql = " AND ".join(conditions)
    offset = (page - 1) * limit

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(f"SELECT COUNT(*) AS total FROM store_activity WHERE {where_sql};", tuple(params))
            total = int(cur.fetchone()["total"] or 0)

            cur.execute(
                f"""
                SELECT id, actor_user_id, actor_name, actor_role, action, entity_type,
                       entity_id, summary, amount_paise, details, created_at
                FROM store_activity
                WHERE {where_sql}
                ORDER BY created_at DESC
                LIMIT %s OFFSET %s;
                """,
                tuple(params + [limit, offset]),
            )
            rows = [dict(r) for r in cur.fetchall()]
            for r in rows:
                if r.get("created_at"):
                    r["created_at"] = r["created_at"].isoformat()

    return {"activity": rows, "total": total, "page": page, "limit": limit}


@router.get("/today")
def get_staff_today_metrics(
    store_id: str = Path(...),
    date_str: Optional[str] = Query(None, alias="date"),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Staff performance and unusual activity for today (Spec 11 §12.2).
    """
    tz_name = store_ctx.store.get("timezone") or "Asia/Kolkata"
    try:
        tz = ZoneInfo(tz_name)
    except Exception:
        tz_name, tz = "Asia/Kolkata", ZoneInfo("Asia/Kolkata")

    now_local = datetime.now(timezone.utc).astimezone(tz)
    target_date = date.fromisoformat(date_str) if date_str else now_local.date()
    settings = store_ctx.store.get("settings") or {}
    void_alert_threshold = int(settings.get("void_alert_per_hour", 3))

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            # All store staff members
            cur.execute(
                """
                SELECT u.id, u.name, u.email, m.role
                FROM memberships m
                JOIN identity.v_staff_names u ON u.id = m.user_id
                WHERE m.store_id = %s OR (m.store_id IS NULL AND m.tenant_id = %s)
                ORDER BY u.name ASC;
                """,
                (store_id, store_ctx.tenant_id),
            )
            members = [dict(r) for r in cur.fetchall()]

            # Sales and bill counts by cashier
            cur.execute(
                """
                SELECT
                    cashier_user_id,
                    COUNT(*) AS bills,
                    COALESCE(SUM(total_paise), 0) AS sales_paise,
                    COALESCE(SUM(discount_paise), 0) AS discounts_paise
                FROM pos.v_sales
                WHERE store_id = %s AND status <> 'voided'
                  AND (sold_at AT TIME ZONE %s)::date = %s
                GROUP BY cashier_user_id;
                """,
                (store_id, tz_name, target_date),
            )
            sales_by_user = {r["cashier_user_id"]: dict(r) for r in cur.fetchall()}

            # Cancels and returns by user
            cur.execute(
                """
                SELECT
                    created_by,
                    COUNT(*) FILTER (WHERE kind = 'void') AS voids_count,
                    COUNT(*) FILTER (WHERE kind = 'return') AS returns_count,
                    COALESCE(SUM(refund_paise), 0) AS refund_total_paise
                FROM pos.v_returns
                WHERE store_id = %s
                  AND (created_at AT TIME ZONE %s)::date = %s
                GROUP BY created_by;
                """,
                (store_id, tz_name, target_date),
            )
            returns_by_user = {r["created_by"]: dict(r) for r in cur.fetchall()}

            # Price overrides and stock fixes count from activity
            cur.execute(
                """
                SELECT
                    actor_user_id,
                    COUNT(*) FILTER (WHERE action = 'price_override') AS overrides_count,
                    COUNT(*) FILTER (WHERE action IN ('stock_fix', 'stock_count')) AS stock_fixes_count
                FROM store_activity
                WHERE store_id = %s
                  AND (created_at AT TIME ZONE %s)::date = %s
                GROUP BY actor_user_id;
                """,
                (store_id, tz_name, target_date),
            )
            acts_by_user = {r["actor_user_id"]: dict(r) for r in cur.fetchall()}

            # Unusual activity detection
            unusual_alerts = []

            # Rule 1: >= void_alert_threshold cancelled bills by one person in any 60 mins today
            cur.execute(
                """
                SELECT r1.created_by, u.name AS user_name, COUNT(*) AS hourly_voids
                FROM pos_returns r1
                JOIN pos_returns r2 ON r1.created_by = r2.created_by AND r1.store_id = r2.store_id
                JOIN identity.v_staff_names u ON u.id = r1.created_by
                WHERE r1.store_id = %s AND r1.kind = 'void'
                  AND (r1.created_at AT TIME ZONE %s)::date = %s
                  AND r2.created_at BETWEEN r1.created_at - interval '60 minutes' AND r1.created_at
                GROUP BY r1.created_by, u.name, r1.id
                HAVING COUNT(*) >= %s
                LIMIT 5;
                """,
                (store_id, tz_name, target_date, void_alert_threshold),
            )
            void_alerts = cur.fetchall()
            for va in void_alerts:
                unusual_alerts.append({
                    "type": "excessive_voids",
                    "text": f"{va['user_name']} cancelled {va['hourly_voids']} bills within 60 minutes",
                    "severity": "red",
                })

            # Rule 2: Stock removal > ₹500 in one action
            cur.execute(
                """
                SELECT actor_name, summary, amount_paise
                FROM store_activity
                WHERE store_id = %s AND action = 'stock_fix'
                  AND amount_paise > 50000
                  AND (created_at AT TIME ZONE %s)::date = %s;
                """,
                (store_id, tz_name, target_date),
            )
            for sr in cur.fetchall():
                unusual_alerts.append({
                    "type": "large_stock_removal",
                    "text": f"{sr['actor_name']} removed ₹{sr['amount_paise']//100:,} of stock: {sr['summary']}",
                    "severity": "amber",
                })

            # Rule 3: Day close with difference > ₹100
            cur.execute(
                """
                SELECT business_date, difference_paise, closed_by
                FROM day_closings
                WHERE store_id = %s AND ABS(difference_paise) > 10000
                  AND business_date = %s;
                """,
                (store_id, target_date),
            )
            dc_alert = cur.fetchone()
            if dc_alert:
                diff_rs = abs(dc_alert["difference_paise"]) // 100
                unusual_alerts.append({
                    "type": "cash_mismatch",
                    "text": f"Day close had cash difference of ₹{diff_rs:,}",
                    "severity": "red",
                })

    metrics = []
    for m in members:
        uid = m["id"]
        s_data = sales_by_user.get(uid, {})
        r_data = returns_by_user.get(uid, {})
        a_data = acts_by_user.get(uid, {})
        metrics.append({
            "user_id": uid,
            "name": m["name"],
            "role": m["role"],
            "bills_count": int(s_data.get("bills") or 0),
            "sales_paise": int(s_data.get("sales_paise") or 0),
            "discounts_paise": int(s_data.get("discounts_paise") or 0),
            "voids_count": int(r_data.get("voids_count") or 0),
            "returns_count": int(r_data.get("returns_count") or 0),
            "price_overrides_count": int(a_data.get("overrides_count") or 0),
            "stock_fixes_count": int(a_data.get("stock_fixes_count") or 0),
        })

    return {
        "date": target_date.isoformat(),
        "metrics": metrics,
        "unusual_alerts": unusual_alerts,
        "unusual_count": len(unusual_alerts),
    }
