import math
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo


def compute_sales_velocity(
    conn,
    *,
    store_id: str,
    days: int = 28,
) -> Dict[str, Dict[str, Any]]:
    """
    Calculates sales velocity metrics for all products in a store.
    
    Adheres strictly to Calculation Audit C7:
    - last_sale_at: MAX(created_at) over ALL-TIME sales movements (no window cutoff).
    - first_stock_at: MIN(created_at) over all receipt/opening movements.
    - days_since_last_sale: calendar days since last sale (None if never sold).
    - days_in_stock_without_sale: calendar days since first stock if never sold (None otherwise).
    - days_observed: actual days within window the product was stocked.
    - ads: units_sold_in_window / max(days_observed, 1). Unrounded internally.
    - daily_sales_stddev: sample standard deviation over observed days.
    - sales_events_count: distinct sales movements count in window.
    """
    now = datetime.now(timezone.utc)
    window_start = now - timedelta(days=days)

    with conn.cursor() as cur:
        # Days are counted in the STORE's local timezone (a sale at 01:00 IST belongs to that
        # IST date, not the previous UTC date). Weekday numbering is Monday=0 everywhere,
        # matching Python's date.weekday().
        cur.execute("SELECT timezone FROM identity.v_store_profile WHERE id = %s;", (store_id,))
        tz_row = cur.fetchone()
        tz_name = (tz_row["timezone"] if tz_row and tz_row["timezone"] else "Asia/Kolkata")
        try:
            store_tz = ZoneInfo(tz_name)
        except Exception:
            tz_name, store_tz = "Asia/Kolkata", ZoneInfo("Asia/Kolkata")
        today = now.astimezone(store_tz).date()
        window_start_date = window_start.astimezone(store_tz).date()

        # 1. All-time last sale timestamp (no window cutoff)
        cur.execute(
            """
            SELECT product_id, MAX(COALESCE(occurred_at, created_at)) as last_sale_at
            FROM inventory.v_movements
            WHERE store_id = %s AND type IN ('SALE_POS', 'SALE_ONLINE')
            GROUP BY product_id;
            """,
            (store_id,),
        )
        all_time_sales = {r["product_id"]: r["last_sale_at"] for r in cur.fetchall()}

        # 2. All-time first stock timestamp (earliest receipt / opening)
        cur.execute(
            """
            SELECT product_id, MIN(COALESCE(occurred_at, created_at)) as first_stock_at
            FROM inventory.v_movements
            WHERE store_id = %s AND type IN ('OPENING', 'RECEIPT', 'ADJUSTMENT_COUNT', 'TRANSFER_IN')
            GROUP BY product_id;
            """,
            (store_id,),
        )
        all_time_stock = {r["product_id"]: r["first_stock_at"] for r in cur.fetchall()}

        # 3. Window daily sales breakdown
        cur.execute(
            """
            SELECT
                product_id,
                (COALESCE(occurred_at, created_at) AT TIME ZONE %s)::date as sale_date,
                (EXTRACT(ISODOW FROM (COALESCE(occurred_at, created_at) AT TIME ZONE %s)) - 1) as dow,
                ABS(SUM(qty_delta)) as daily_sold,
                COUNT(*) as events_count
            FROM inventory.v_movements
            WHERE store_id = %s
              AND type IN ('SALE_POS', 'SALE_ONLINE')
              AND COALESCE(occurred_at, created_at) >= %s
            GROUP BY product_id, 2, 3;
            """,
            (tz_name, tz_name, store_id, window_start),
        )
        window_rows = cur.fetchall()

        # 4. Movement daily deltas to reconstruct historical end-of-day on-hand (Audit C7)
        cur.execute(
            """
            SELECT
                product_id,
                (COALESCE(occurred_at, created_at) AT TIME ZONE %s)::date as movement_date,
                SUM(qty_delta) as day_delta
            FROM inventory.v_movements
            WHERE store_id = %s AND COALESCE(occurred_at, created_at) >= %s
            GROUP BY product_id, 2;
            """,
            (tz_name, store_id, window_start),
        )
        movement_rows = cur.fetchall()

        # 5. Current stock on hand
        cur.execute(
            """
            SELECT product_id, on_hand
            FROM inventory.v_stock_levels
            WHERE store_id = %s;
            """,
            (store_id,),
        )
        current_stock = {r["product_id"]: int(r["on_hand"]) for r in cur.fetchall()}

    # Map daily sales by product and date
    product_sales: Dict[str, Dict[str, Any]] = {}
    for r in window_rows:
        pid = r["product_id"]
        sale_date = r["sale_date"]
        dow = int(r["dow"])
        sold = int(r["daily_sold"])
        events = int(r["events_count"])

        if pid not in product_sales:
            product_sales[pid] = {
                "daily_by_date": {},
                "dow_sales": {d: 0 for d in range(7)},
                "total_sold": 0,
                "events_count": 0,
            }

        ps = product_sales[pid]
        ps["daily_by_date"][sale_date] = ps["daily_by_date"].get(sale_date, 0) + sold
        ps["dow_sales"][dow] += sold
        ps["total_sold"] += sold
        ps["events_count"] += events

    # Map daily deltas by product and date
    deltas_by_product: Dict[str, Dict[date, int]] = {}
    for mr in movement_rows:
        pid = mr["product_id"]
        m_date = mr["movement_date"]
        d_val = int(mr["day_delta"])
        if pid not in deltas_by_product:
            deltas_by_product[pid] = {}
        deltas_by_product[pid][m_date] = deltas_by_product[pid].get(m_date, 0) + d_val

    all_product_ids = set(all_time_sales.keys()) | set(all_time_stock.keys()) | set(product_sales.keys()) | set(current_stock.keys())
    metrics: Dict[str, Dict[str, Any]] = {}

    for pid in all_product_ids:
        last_sale = all_time_sales.get(pid)
        first_stock = all_time_stock.get(pid)
        ps = product_sales.get(pid, {
            "daily_by_date": {},
            "dow_sales": {d: 0 for d in range(7)},
            "total_sold": 0,
            "events_count": 0,
        })
        daily_map = ps["daily_by_date"]
        total_sold = ps["total_sold"]

        # Days since last sale / without sale
        if last_sale:
            days_since_last_sale: Optional[int] = max(0, (today - last_sale.astimezone(store_tz).date()).days)
            days_in_stock_without_sale: Optional[int] = None
        else:
            days_since_last_sale = None
            if first_stock:
                days_in_stock_without_sale = max(0, (today - first_stock.astimezone(store_tz).date()).days)
            else:
                days_in_stock_without_sale = None

        # Reconstruct daily on_hand backwards from current on_hand
        # to identify observed in-stock days (Audit C7: exclude stocked-out days)
        eff_start = max(window_start_date, first_stock.astimezone(store_tz).date()) if first_stock else window_start_date
        cur_oh = current_stock.get(pid, 0)
        p_deltas = deltas_by_product.get(pid, {})

        # Build day-by-day end of day on_hand
        eod_on_hand: Dict[date, int] = {}
        running_stock = cur_oh
        step_d = today
        while step_d >= eff_start:
            eod_on_hand[step_d] = running_stock
            delta_that_day = p_deltas.get(step_d, 0)
            running_stock = running_stock - delta_that_day
            step_d -= timedelta(days=1)

        # Count observed days: days on or after first_stock on which product had on_hand > 0
        # (or had sales on that day)
        observed_days: List[date] = []
        observed_daily_series: List[float] = []
        dow_observed_sales: Dict[int, List[float]] = {d: [] for d in range(7)}

        check_d = eff_start
        while check_d <= today:
            d_sales = float(daily_map.get(check_d, 0))
            is_in_stock = (eod_on_hand.get(check_d, 0) > 0) or (d_sales > 0)
            if is_in_stock:
                observed_days.append(check_d)
                observed_daily_series.append(d_sales)
                dow = check_d.weekday()
                dow_observed_sales[dow].append(d_sales)
            check_d += timedelta(days=1)

        days_observed = len(observed_days)
        if days_observed == 0:
            days_observed = 1
            observed_daily_series = [0.0]

        # ADS = units_sold_in_window / max(days_observed, 1) [unrounded internally]
        ads = total_sold / float(days_observed)

        # Sample standard deviation over observed in-stock days
        N = len(observed_daily_series)
        if N <= 1:
            daily_sales_stddev = 0.0
        else:
            mean_val = sum(observed_daily_series) / float(N)
            variance = sum((x - mean_val) ** 2 for x in observed_daily_series) / float(N - 1)
            daily_sales_stddev = math.sqrt(max(0.0, variance))

        # DOW weights: weight_d = (avg sales on weekday d) / overall daily avg (when days_observed >= 28)
        dow_weights: Dict[int, float] = {}
        if days_observed >= 28 and ads > 0.001:
            for d in range(7):
                d_list = dow_observed_sales[d]
                if d_list:
                    avg_dow = sum(d_list) / float(len(d_list))
                    dow_weights[d] = round(avg_dow / ads, 3)
                else:
                    dow_weights[d] = 1.0
        else:
            dow_weights = {d: 1.0 for d in range(7)}

        metrics[pid] = {
            "product_id": pid,
            "total_sold_qty": total_sold,
            "ads": ads,
            "daily_sales_stddev": daily_sales_stddev,
            "sales_events_count": ps["events_count"],
            "days_observed": days_observed,
            "last_sale_at": last_sale,
            "days_since_last_sale": days_since_last_sale,
            "first_stock_at": first_stock,
            "days_in_stock_without_sale": days_in_stock_without_sale,
            "dow_sales": ps["dow_sales"],
            "dow_weights": dow_weights,
            "ever_sold": last_sale is not None,
        }

    return metrics


def compute_safety_stock(
    ads: float,
    daily_sales_stddev: float,
    lead_time_days: int = 3,
    service_level_z: float = 1.65,
) -> int:
    """
    Computes Safety Stock (SS) (Audit C8):
    SS = ceil(z * daily_sales_stddev * sqrt(L))
    """
    lead_time = max(1, lead_time_days)
    if daily_sales_stddev > 0:
        return int(math.ceil(service_level_z * daily_sales_stddev * math.sqrt(lead_time)))
    return 0


def compute_rop_and_order_qty(
    *,
    on_hand: int,
    reserved: int = 0,
    open_po_qty: int = 0,
    ads: float,
    daily_sales_stddev: float,
    lead_time_days: int = 3,
    service_level_z: float = 1.65,
    review_period_days: int = 7,
    moq: int = 1,
    pack_qty: int = 1,
    reorder_point_override: Optional[int] = None,
    reorder_qty_override: Optional[int] = None,
    ever_sold: bool = False,
) -> Dict[str, Any]:
    """
    Computes inventory position, ROP, Target stock, and reorder quantity (Audit C2 & C8).
    
    Formulas:
    L   = supplier lead_time_days
    R   = policy.review_period_days (default 7)
    z   = policy.service_level_z (default 1.65)
    SS  = ceil(z * daily_sales_stddev * sqrt(L))
    ROP = ceil(ADS * L) + SS (unless store_products.reorder_point is set -> use that)
    position = on_hand - reserved + open_po_qty
    trigger when position <= ROP and (ADS > 0 or (position <= 0 and ever_sold))
    target = ceil(ADS * (L + R)) + SS
    qty = target - position (unless store_products.reorder_qty is set -> use that)
    qty = max(MOQ, ceil(qty / pack_qty) * pack_qty); skip if qty <= 0
    """
    lead_time = max(1, lead_time_days)
    review_period = max(1, review_period_days)
    moq_val = max(1, moq)
    pack_val = max(1, pack_qty)

    position = on_hand - reserved + open_po_qty
    ss = compute_safety_stock(ads, daily_sales_stddev, lead_time, service_level_z)

    if reorder_point_override is not None and reorder_point_override > 0:
        rop = int(reorder_point_override)
    else:
        rop = int(math.ceil(ads * lead_time)) + ss

    # Trigger: position <= ROP and (ADS > 0 or (position <= 0 and ever_sold))
    trigger = (position <= rop) and (ads > 0 or (position <= 0 and ever_sold))

    target = int(math.ceil(ads * (lead_time + review_period))) + ss
    raw_needed = target - position

    if reorder_qty_override is not None and reorder_qty_override > 0:
        qty_base = int(reorder_qty_override)
    else:
        qty_base = raw_needed

    if qty_base <= 0:
        order_qty = 0
        trigger = False
    else:
        raw_qty = max(moq_val, qty_base)
        order_qty = int(math.ceil(raw_qty / float(pack_val)) * pack_val)
        order_qty = max(moq_val, order_qty)

    doc = round(max(0, on_hand) / ads, 1) if ads > 0 else 999.0

    return {
        "position": position,
        "safety_stock": ss,
        "rop": rop,
        "target_stock": target,
        "raw_needed": max(0, raw_needed),
        "order_qty": order_qty,
        "trigger": trigger,
        "doc": doc,
    }


def compute_inventory_cover(
    on_hand: int,
    ads: float,
    lead_time_days: int = 3,
    safety_buffer: int = 2,
) -> Dict[str, Any]:
    """
    Backward-compatible Days of Cover calculation.
    """
    effective_ads = max(ads, 0.05) if ads > 0 else 0.05
    doc = round(max(0, on_hand) / effective_ads, 1) if ads > 0 else 999.0
    rop = int(round((lead_time_days * ads) + safety_buffer))

    return {
        "ads": ads,
        "doc": doc,
        "rop": rop,
        "stockout_risk": (on_hand <= rop or doc < (lead_time_days + 2)) and ads > 0.05,
    }
