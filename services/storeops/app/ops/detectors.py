import math
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Set

from cartpilot_common.pricing import line_total
from services.storeops.app.ops.forecasting import compute_rop_and_order_qty, compute_sales_velocity

# Loose goods (dal, rice, atta, oil) are stored in grams/ml, priced per kg/L (price_unit_qty 1000)
# and costed per kg/L (cost_unit_qty 1000). Every quantity, threshold and rupee figure below goes
# through these helpers so "5 units" never silently means 5 grams.
LOOSE_UNITS = ("g", "ml")


def _is_loose(unit: Optional[str]) -> bool:
    return unit in LOOSE_UNITS


def _fmt_qty(qty: float, unit: Optional[str]) -> str:
    if not _is_loose(unit):
        q = int(qty) if float(qty).is_integer() else round(qty, 2)
        return f"{q} units"
    big = "L" if unit == "ml" else "kg"
    v = qty / 1000.0
    return f"{int(v) if v.is_integer() else round(v, 2)} {big}"


def _rate_text(per_day: float, unit: Optional[str]) -> str:
    if not _is_loose(unit):
        return f"{per_day:.2f} units/day"
    return f"{per_day / 1000.0:.2f} {'L' if unit == 'ml' else 'kg'}/day"


def _cost_per_price_unit(cost_paise: int, cost_unit_qty: int, price_unit_qty: int) -> int:
    """Cost expressed on the same basis as the selling price (per piece, or per kg/L)."""
    return int(round(cost_paise * price_unit_qty / float(cost_unit_qty or 1)))


def detect_store_anomalies(
    conn,
    *,
    store_id: str,
    tenant_id: str,
    policy: Dict[str, Any],
) -> List[Dict[str, Any]]:
    """
    Scans store catalog, ledger, open POs, batches, and orders to detect operational anomalies.
    Implements all Calculation Audit & Integrity rules (C1, C2, C6, C8, C9, C10, C11, C12, C13).
    """
    proposed_actions: List[Dict[str, Any]] = []
    now = datetime.now(timezone.utc)
    today = now.date()

    # Policy configuration with verified fallbacks
    action_cooldown_days = int(policy.get("action_cooldown_days", 7))
    markdown_duration_days = int(policy.get("markdown_duration_days", 14))
    min_margin_pct = int(policy.get("min_margin_pct", 10))
    service_level_z = float(policy.get("service_level_z", 1.65))
    review_period_days = int(policy.get("review_period_days", 7))
    dead_stock_min_units = int(policy.get("dead_stock_min_units", 5))
    dead_stock_min_value_paise = int(policy.get("dead_stock_min_value_paise", 50000))
    slow_markdown_pct = int(policy.get("slow_markdown_pct", 10))
    dead_markdown_pct = int(policy.get("dead_markdown_pct", 20))
    expiry_markdown_min_share = float(policy.get("expiry_markdown_min_share", 0.50))
    slow_days_thresh = int(policy.get("slow_stock_days", 30))
    dead_days_thresh = int(policy.get("dead_stock_days", 60))
    near_expiry_thresh = int(policy.get("near_expiry_days", 20))
    max_markdown_pct = int(policy.get("max_markdown_pct", 20))

    cooldown_cutoff = now - timedelta(days=action_cooldown_days)

    # 1. Load sales velocity metrics
    velocity = compute_sales_velocity(conn, store_id=store_id, days=28)

    with conn.cursor() as cur:
        # 2. Check active price changes and cooldowns (C1 & C6)
        cur.execute(
            """
            SELECT product_id FROM price_changes
            WHERE store_id = %s AND revert_status = 'active';
            """,
            (store_id,),
        )
        products_with_active_markdown: Set[str] = {r["product_id"] for r in cur.fetchall()}

        # Pending or recently executed actions for cooldown check
        cur.execute(
            """
            SELECT payload->>'product_id' as product_id, detector_type, status, created_at
            FROM ops_actions
            WHERE store_id = %s
              AND (
                status = 'pending'
                OR (status IN ('approved', 'executed') AND created_at >= %s)
              );
            """,
            (store_id, cooldown_cutoff),
        )
        recent_actions = cur.fetchall()
        products_pending_stockout: Set[str] = set()
        products_markdown_cooldown: Set[str] = set()

        for ra in recent_actions:
            pid = ra["product_id"]
            if not pid:
                continue
            if ra["detector_type"] == "stockout_risk":
                products_pending_stockout.add(pid)
            elif ra["detector_type"] in ("dead_stock", "near_expiry"):
                products_markdown_cooldown.add(pid)

        # 3. Open Purchase Orders calculation (C2)
        cur.execute(
            """
            SELECT
                poi.product_id,
                COALESCE(SUM(poi.order_qty - poi.received_qty), 0) as open_po_qty
            FROM po_items poi
            JOIN purchase_orders po ON po.id = poi.po_id
            WHERE po.store_id = %s AND po.status IN ('draft', 'issued', 'partially_received')
            GROUP BY poi.product_id;
            """,
            (store_id,),
        )
        open_po_map = {r["product_id"]: int(r["open_po_qty"]) for r in cur.fetchall()}

        # 4. Latest GRN cost for each product (C9 fallback)
        cur.execute(
            """
            SELECT DISTINCT ON (gi.product_id)
                gi.product_id,
                gi.unit_cost_paise,
                gi.cost_unit_qty
            FROM grn_items gi
            JOIN goods_receipts gr ON gr.id = gi.grn_id
            WHERE gr.store_id = %s
            ORDER BY gi.product_id, gr.received_at DESC;
            """,
            (store_id,),
        )
        grn_cost_map = {
            r["product_id"]: (int(r["unit_cost_paise"]), int(r["cost_unit_qty"] or 1)) for r in cur.fetchall()
        }

        # 5. Load Store Products with inventory levels & preferred supplier
        cur.execute(
            """
            SELECT
                sp.product_id,
                sp.price_paise,
                sp.online_price_paise,
                sp.mrp_paise,
                sp.cost_paise,
                sp.cost_unit_qty,
                sp.price_unit_qty,
                sp.online_buffer,
                sp.reorder_point,
                sp.reorder_qty,
                sp.listed,
                sp.active,
                p.name as product_name,
                p.brand,
                p.unit,
                COALESCE(sl.on_hand, 0) as on_hand,
                COALESCE(sl.reserved, 0) as reserved,
                sup.supplier_id,
                sup.supplier_name,
                sup.supplier_cost_paise,
                sup.lead_time_days,
                sup.moq,
                sup.pack_qty,
                sup.supplier_cost_unit_qty,
                sup.purchase_unit_qty,
                sup.purchase_unit_label
            FROM store_products sp
            JOIN products p ON p.id = sp.product_id
            LEFT JOIN stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
            LEFT JOIN LATERAL (
                SELECT
                    s.id as supplier_id,
                    s.name as supplier_name,
                    sprod.cost_paise as supplier_cost_paise,
                    sprod.lead_time_days,
                    sprod.moq,
                    sprod.pack_qty,
                    sprod.cost_unit_qty as supplier_cost_unit_qty,
                    sprod.purchase_unit_qty,
                    sprod.purchase_unit_label
                FROM supplier_products sprod
                JOIN suppliers s ON s.id = sprod.supplier_id
                WHERE sprod.product_id = sp.product_id AND s.active = true
                ORDER BY sprod.is_preferred DESC, sprod.cost_paise ASC
                LIMIT 1
            ) sup ON true
            WHERE sp.store_id = %s AND sp.active = true;
            """,
            (store_id,),
        )
        products = [dict(r) for r in cur.fetchall()]

    # --- DETECTOR 1 & 2: Stockout Risk and Slow/Dead Stock ---
    for p in products:
        pid = p["product_id"]
        on_hand = int(p["on_hand"])
        reserved = int(p["reserved"])
        open_po_qty = open_po_map.get(pid, 0)
        base_price = int(p["price_paise"])
        unit = p.get("unit") or "piece"
        loose = _is_loose(unit)
        price_unit_qty = int(p.get("price_unit_qty") or 1)

        # Cost Resolution Chain (C9):
        # 1. store_products.cost_paise
        # 2. Latest GRN cost
        # 3. Preferred supplier cost
        # 4. None (NEVER invent 0.75 * price)
        # Each source carries its own cost_unit_qty (per piece, or per kg/L).
        cost_paise = None
        cost_unit_qty = 1
        if p["cost_paise"] and p["cost_paise"] > 0:
            cost_paise, cost_unit_qty = int(p["cost_paise"]), int(p.get("cost_unit_qty") or 1)
        elif pid in grn_cost_map and grn_cost_map[pid][0] > 0:
            cost_paise, cost_unit_qty = grn_cost_map[pid]
        elif p["supplier_cost_paise"] and p["supplier_cost_paise"] > 0:
            cost_paise, cost_unit_qty = int(p["supplier_cost_paise"]), int(p.get("supplier_cost_unit_qty") or 1)
        # cost on the selling-price basis, for margin floors
        cost_per_price_unit = (
            _cost_per_price_unit(cost_paise, cost_unit_qty, price_unit_qty) if cost_paise is not None else None
        )

        missing_fields: List[str] = []
        if cost_paise is None:
            missing_fields.append("cost_paise")

        vel = velocity.get(pid, {
            "ads": 0.0,
            "daily_sales_stddev": 0.0,
            "sales_events_count": 0,
            "days_observed": 1,
            "last_sale_at": None,
            "days_since_last_sale": None,
            "first_stock_at": None,
            "days_in_stock_without_sale": None,
            "ever_sold": False,
        })
        ads = float(vel["ads"])
        daily_sales_stddev = float(vel["daily_sales_stddev"])
        sales_events_count = int(vel["sales_events_count"])
        days_observed = int(vel["days_observed"])
        days_since_last_sale = vel["days_since_last_sale"]
        days_in_stock_without_sale = vel["days_in_stock_without_sale"]
        ever_sold = bool(vel["ever_sold"])

        lead_time_val = p.get("lead_time_days")
        lead_time_missing = (lead_time_val is None)
        lead_time = int(lead_time_val or 3)
        if lead_time_missing:
            missing_fields.append("lead_time_days")

        moq = int(p["moq"] or 1)
        # Order in whole supplier bags/boxes when known (a 50 kg bori = 50,000 g)
        pack_qty = int(p.get("purchase_unit_qty") or p["pack_qty"] or 1)

        # Evidence payload (C13)
        evidence = {
            "days_observed": days_observed,
            "sales_events_count": sales_events_count,
            "last_sale_at": vel["last_sale_at"].isoformat() if vel.get("last_sale_at") else None,
            "first_stock_at": vel["first_stock_at"].isoformat() if vel.get("first_stock_at") else None,
            "daily_sales_stddev": round(daily_sales_stddev, 3),
        }
        low_data = (days_observed < 14) or (sales_events_count < 5)

        # 1. Stockout Risk Detector (C2 & C8)
        rop_info = compute_rop_and_order_qty(
            on_hand=on_hand,
            reserved=reserved,
            open_po_qty=open_po_qty,
            ads=ads,
            daily_sales_stddev=daily_sales_stddev,
            lead_time_days=lead_time,
            service_level_z=service_level_z,
            review_period_days=review_period_days,
            moq=moq,
            pack_qty=pack_qty,
            reorder_point_override=p.get("reorder_point"),
            reorder_qty_override=p.get("reorder_qty"),
            ever_sold=ever_sold,
        )

        # Do not propose PO if already pending in inbox or position > ROP (C2)
        if rop_info["trigger"] and p["supplier_id"] and (pid not in products_pending_stockout):
            reorder_qty = rop_info["order_qty"]
            # cost_paise already falls back to GRN cost and supplier cost; None means truly unknown.
            unit_cost = cost_paise
            # never show a fake ₹0
            total_cost = line_total(reorder_qty, unit_cost, cost_unit_qty) if unit_cost is not None else None

            # Autonomy check: low_data, missing cost, or missing lead time blocks auto-execute (C8, C9, C13)
            can_auto = not low_data and (cost_paise is not None) and not lead_time_missing

            bags = ""
            if p.get("purchase_unit_qty") and p.get("purchase_unit_label"):
                n_bags = reorder_qty / float(p["purchase_unit_qty"])
                bags = f" ({int(n_bags) if n_bags.is_integer() else round(n_bags, 1)} {p['purchase_unit_label']})"
            explanation = (
                f"'{p['product_name']}' stock position is {_fmt_qty(rop_info['position'], unit)} "
                f"({_fmt_qty(on_hand, unit)} on hand - {_fmt_qty(reserved, unit)} held for orders + "
                f"{_fmt_qty(open_po_qty, unit)} on order), below the reorder point of {_fmt_qty(rop_info['rop'], unit)}. "
                f"Selling {_rate_text(ads, unit)}. Reorder {_fmt_qty(reorder_qty, unit)}{bags} from {p['supplier_name']}."
            )
            if lead_time_missing:
                explanation += " (Supplier lead time not set — using default 3 days; verify before issuing)."
            if low_data:
                explanation += f" (Low sales data: observed {days_observed} days, {sales_events_count} sales)."

            # Revenue at risk (C12): ADS * max(0, L - days_of_cover) * price.
            # Only meaningful with a real lead time; with the assumed default it would be a made-up figure.
            days_of_cover = rop_info["doc"]
            if lead_time_missing:
                revenue_at_risk_paise = None
            else:
                # ads is in base units (grams for loose) and price is per price_unit_qty (per kg)
                revenue_at_risk_paise = int(math.ceil(
                    ads * max(0.0, float(lead_time) - float(days_of_cover)) * base_price / float(price_unit_qty)
                ))

            proposed_actions.append({
                "detector_type": "stockout_risk",
                "action_type": "draft_po",
                "can_auto_execute": can_auto,
                "payload": {
                    "product_id": pid,
                    "product_name": p["product_name"],
                    "supplier_id": p["supplier_id"],
                    "supplier_name": p["supplier_name"],
                    "order_qty": reorder_qty,
                    "unit": unit,
                    "unit_cost_paise": unit_cost,
                    "cost_unit_qty": cost_unit_qty,
                    "total_cost_paise": total_cost,
                    "current_on_hand": on_hand,
                    "reserved": reserved,
                    "open_po_qty": open_po_qty,
                    "position": rop_info["position"],
                    "ads": round(ads, 2),
                    "rop": rop_info["rop"],
                    "safety_stock": rop_info["safety_stock"],
                    "doc": rop_info["doc"],
                    "missing": missing_fields,
                    "low_data": low_data,
                    "evidence": evidence,
                },
                "explanation": explanation,
                "confidence": None,
                "impact_estimate": {
                    "order_cost_paise": total_cost,
                    "revenue_at_risk_paise": revenue_at_risk_paise,
                },
            })

        # 2. Dead / Slow Stock Detector (C1, C6, C10)
        # Check cooldown and active price changes
        is_in_cooldown = (pid in products_markdown_cooldown) or (pid in products_with_active_markdown)
        effective_no_sale_days = days_since_last_sale if days_since_last_sale is not None else days_in_stock_without_sale

        # "5 units" for packed goods means 5 kg for loose goods, not 5 grams
        min_dead_qty = dead_stock_min_units * (1000 if loose else 1)
        if not is_in_cooldown and on_hand >= min_dead_qty and effective_no_sale_days is not None:
            if effective_no_sale_days >= slow_days_thresh:
                is_dead = effective_no_sale_days >= dead_days_thresh
                stock_value_cost = line_total(on_hand, cost_paise, cost_unit_qty) if cost_paise else None
                stock_value_price = line_total(on_hand, base_price, price_unit_qty)
                qualifying_value = stock_value_cost if stock_value_cost is not None else stock_value_price

                if qualifying_value >= dead_stock_min_value_paise:
                    chosen_discount = dead_markdown_pct if is_dead else slow_markdown_pct
                    discount_pct = min(max_markdown_pct, chosen_discount)

                    # Base Price Rule (C1): Discount ALWAYS calculated from base price_paise
                    raw_new_price = int(round(base_price * (1.0 - (discount_pct / 100.0))))

                    # Margin Floor Check (C6):
                    # min_price_paise = round(cost_paise * (1 + min_margin_pct/100))
                    # For dead/slow stock the evidence IS the long no-sale period (>= slow_days_thresh
                    # of stock on hand), so the generic "few sales events" low_data flag doesn't apply here.
                    can_auto = cost_paise is not None
                    price_floor_blocked = False

                    if cost_per_price_unit is not None:
                        min_price_paise = int(round(cost_per_price_unit * (1.0 + (min_margin_pct / 100.0))))
                        if min_price_paise >= base_price:
                            # Floor is above or equal to current price; cannot markdown without breaking margin
                            price_floor_blocked = True
                        else:
                            # Clamp proposed price to margin floor
                            new_price = max(raw_new_price, min_price_paise)
                    else:
                        new_price = raw_new_price
                        can_auto = False  # Cost unknown => requires human approval

                    # Never propose a "markdown" that raises or keeps the price customers pay online today.
                    current_online = p["online_price_paise"] if p["online_price_paise"] is not None else base_price
                    if not price_floor_blocked and new_price >= current_online:
                        price_floor_blocked = True

                    if not price_floor_blocked:
                        # Report the discount that is actually applied (after the margin-floor clamp).
                        discount_pct = int(math.floor((base_price - new_price) * 100.0 / base_price))
                        if discount_pct < 1:
                            price_floor_blocked = True  # floor leaves <1% room: not a meaningful markdown

                    if not price_floor_blocked:
                        if stock_value_cost is not None:
                            value_text = f"₹{stock_value_cost/100:.2f} at cost"
                        else:
                            value_text = f"₹{stock_value_price/100:.2f} at selling price; cost not set"

                        if days_since_last_sale is not None:
                            sales_context = f"Zero sales in {effective_no_sale_days} days"
                        else:
                            stocked_on = vel["first_stock_at"].strftime('%Y-%m-%d') if vel.get("first_stock_at") else "intake"
                            sales_context = f"Zero sales since stocked on {stocked_on} ({effective_no_sale_days} days without sale)"

                        per = ("/L" if unit == "ml" else "/kg") if loose else ""
                        exp_text = (
                            f"{sales_context} with {_fmt_qty(on_hand, unit)} on hand ({value_text}). "
                            f"Propose {discount_pct}% markdown from base ₹{base_price/100:.2f}{per} to ₹{new_price/100:.2f}{per} "
                            f"for {markdown_duration_days} days to accelerate sell-through."
                        )
                        if cost_paise is None:
                            exp_text += " (Cost price not set — verify margin before approving)."

                        proposed_actions.append({
                            "detector_type": "dead_stock",
                            "action_type": "markdown",
                            "can_auto_execute": can_auto,
                            "payload": {
                                "product_id": pid,
                                "product_name": p["product_name"],
                                "base_price_paise": base_price,
                                "current_price_paise": current_online,
                                "new_price_paise": new_price,
                                "discount_pct": discount_pct,
                                "markdown_duration_days": markdown_duration_days,
                                "on_hand": on_hand,
                                "unit": unit,
                                "price_unit_qty": price_unit_qty,
                                "days_no_sale": effective_no_sale_days,
                                "cost_paise": cost_paise,
                                "cost_unit_qty": cost_unit_qty,
                                "missing": missing_fields,
                                "low_data": low_data,
                                "evidence": evidence,
                            },
                            "explanation": exp_text,
                            "confidence": None,
                            "impact_estimate": {
                                "stock_value_at_cost_paise": stock_value_cost,
                                "stock_value_at_selling_price_paise": stock_value_price,
                                "discount_paise_per_unit": base_price - new_price,
                                # per piece, or per kg/L for loose goods (same basis as the price)
                                "margin_per_unit_after_markdown_paise": (
                                    (new_price - cost_per_price_unit) if cost_per_price_unit is not None else None
                                ),
                            },
                        })

        # 3. Negative Stock Discrepancy Detector (Invariant I4)
        if on_hand < 0:
            proposed_actions.append({
                "detector_type": "negative_stock",
                "action_type": "count_task",
                "can_auto_execute": False,
                "payload": {
                    "product_id": pid,
                    "product_name": p["product_name"],
                    "current_on_hand": on_hand,
                    "evidence": evidence,
                },
                "explanation": (
                    f"Product '{p['product_name']}' has negative stock ({_fmt_qty(on_hand, unit)}). "
                    f"Physical sales exceeded recorded stock. Physical inventory count required."
                ),
                "confidence": None,
                "impact_estimate": {"stock_accuracy_risk": True},
            })

    # --- DETECTOR 4: Expiry Management (C11) ---
    expiry_limit = today + timedelta(days=near_expiry_thresh)
    expiry_final_days = int(policy.get("expiry_final_days", 7))
    expiry_markdown_pct_final = int(policy.get("expiry_markdown_pct_final", 25))
    expiry_markdown_pct_near = int(policy.get("expiry_markdown_pct_near", 15))

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT
                b.*,
                p.name as product_name,
                sp.price_paise,
                sp.online_price_paise,
                sp.cost_paise as sp_cost_paise,
                sp.cost_unit_qty as sp_cost_unit_qty,
                sp.price_unit_qty,
                p.unit,
                COALESCE(sl.on_hand, 0) as total_on_hand
            FROM batches b
            JOIN products p ON p.id = b.product_id
            JOIN store_products sp ON sp.store_id = b.store_id AND sp.product_id = b.product_id
            LEFT JOIN stock_levels sl ON sl.store_id = b.store_id AND sl.product_id = b.product_id
            WHERE b.store_id = %s
              AND b.current_qty > 0
              AND b.expiry_date <= %s
            ORDER BY b.expiry_date ASC;
            """,
            (store_id, expiry_limit),
        )
        expiring_batches = [dict(r) for r in cur.fetchall()]

    for b in expiring_batches:
        pid = b["product_id"]
        days_left = (b["expiry_date"] - today).days
        total_on_hand = int(b["total_on_hand"])
        batch_qty = int(b["current_qty"])
        base_price = int(b["price_paise"])
        unit = b.get("unit") or "piece"
        price_unit_qty = int(b.get("price_unit_qty") or 1)
        if b["cost_paise"]:
            batch_cost, batch_cost_uq = int(b["cost_paise"]), int(b.get("cost_unit_qty") or 1)
        elif b["sp_cost_paise"]:
            batch_cost, batch_cost_uq = int(b["sp_cost_paise"]), int(b.get("sp_cost_unit_qty") or 1)
        else:
            batch_cost, batch_cost_uq = None, 1
        batch_value_at_cost = line_total(batch_qty, batch_cost, batch_cost_uq) if batch_cost else None
        batch_cost_per_price_unit = (
            _cost_per_price_unit(batch_cost, batch_cost_uq, price_unit_qty) if batch_cost else None
        )

        # Expired Batch: Must write off stock (C11)
        if days_left < 0:
            proposed_actions.append({
                "detector_type": "near_expiry",
                "action_type": "write_off_expired",
                "can_auto_execute": False,  # Writing off physical stock requires manager sign-off
                "payload": {
                    "product_id": pid,
                    "product_name": b["product_name"],
                    "batch_id": b["id"],
                    "batch_number": b["batch_number"],
                    "expiry_date": b["expiry_date"].isoformat(),
                    "days_expired": abs(days_left),
                    "current_qty": batch_qty,
                    "cost_paise": batch_cost,
                    "missing": ["cost_paise"] if batch_cost is None else [],
                },
                "explanation": (
                    f"Batch '{b['batch_number']}' of '{b['product_name']}' expired {abs(days_left)} days ago "
                    f"({_fmt_qty(batch_qty, unit)}). Propose write-off to prevent illegal or hazardous sale."
                ),
                "confidence": None,
                "impact_estimate": {
                    "value_at_risk_paise": batch_value_at_cost,
                },
            })
            continue

        # Active Batch Near Expiry: Check batch share of total on-hand (C11)
        batch_share = (batch_qty / float(total_on_hand)) if total_on_hand > 0 else 1.0
        is_cooldown = (pid in products_markdown_cooldown) or (pid in products_with_active_markdown)

        if batch_share >= expiry_markdown_min_share and not is_cooldown:
            discount_pct = expiry_markdown_pct_final if days_left <= expiry_final_days else expiry_markdown_pct_near
            raw_new_price = int(round(base_price * (1.0 - (discount_pct / 100.0))))

            can_auto = batch_cost is not None
            floor_blocked = False
            if batch_cost is not None:
                min_price_paise = int(round(batch_cost_per_price_unit * (1.0 + (min_margin_pct / 100.0))))
                if min_price_paise >= base_price:
                    floor_blocked = True
                else:
                    new_price = max(raw_new_price, min_price_paise)
            else:
                new_price = raw_new_price
                can_auto = False

            # Never "mark down" to a price at or above what customers already pay online.
            current_online = b["online_price_paise"] if b["online_price_paise"] is not None else base_price
            if not floor_blocked and new_price >= current_online:
                floor_blocked = True
            if not floor_blocked:
                # Actual discount after the margin-floor clamp, not the policy target.
                discount_pct = int(math.floor((base_price - new_price) * 100.0 / base_price))
                if discount_pct < 1:
                    floor_blocked = True

            if not floor_blocked:
                proposed_actions.append({
                    "detector_type": "near_expiry",
                    "action_type": "markdown",
                    "can_auto_execute": can_auto,
                    "payload": {
                        "product_id": pid,
                        "product_name": b["product_name"],
                        "batch_id": b["id"],
                        "batch_number": b["batch_number"],
                        "expiry_date": b["expiry_date"].isoformat(),
                        "days_until_expiry": days_left,
                        "current_qty": batch_qty,
                        "base_price_paise": base_price,
                        "current_price_paise": current_online,
                        "new_price_paise": new_price,
                        "discount_pct": discount_pct,
                        "markdown_duration_days": min(markdown_duration_days, max(1, days_left)),
                        "cost_paise": batch_cost,
                        "missing": ["cost_paise"] if batch_cost is None else [],
                    },
                    "explanation": (
                        f"Batch '{b['batch_number']}' of '{b['product_name']}' expires in {days_left} days "
                        f"({_fmt_qty(batch_qty, unit)}, {batch_share*100:.0f}% of store stock). "
                        f"Propose promotional markdown of {discount_pct}% (₹{new_price/100:.2f}) to avoid expiry shrinkage."
                    ),
                    "confidence": None,
                    "impact_estimate": {
                        "value_at_risk_paise": batch_value_at_cost,
                        "discount_paise_per_unit": base_price - new_price,
                        "margin_per_unit_after_markdown_paise": (
                            (new_price - batch_cost_per_price_unit) if batch_cost else None
                        ),
                    },
                })
        elif batch_share < expiry_markdown_min_share:
            # Propose FEFO rotation task instead of discounting entire SKU
            proposed_actions.append({
                "detector_type": "near_expiry",
                "action_type": "fefo_check",
                "can_auto_execute": False,
                "payload": {
                    "product_id": pid,
                    "product_name": b["product_name"],
                    "batch_id": b["id"],
                    "batch_number": b["batch_number"],
                    "expiry_date": b["expiry_date"].isoformat(),
                    "days_until_expiry": days_left,
                    "current_qty": batch_qty,
                    "total_on_hand": total_on_hand,
                    "batch_share_pct": round(batch_share * 100, 1),
                },
                "explanation": (
                    f"Batch '{b['batch_number']}' of '{b['product_name']}' expires in {days_left} days "
                    f"({_fmt_qty(batch_qty, unit)} of {_fmt_qty(total_on_hand, unit)}, {batch_share*100:.0f}%). "
                    f"Rotate stock to front of shelf (FEFO check); markdown not recommended for minority batch."
                ),
                "confidence": None,
                "impact_estimate": {
                    "value_at_risk_paise": batch_value_at_cost,
                },
            })

    return proposed_actions
