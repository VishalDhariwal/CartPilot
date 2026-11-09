import json
import logging
import re
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from cartpilot_common.auth import StoreContext
from cartpilot_common.errors import ConflictError, ForbiddenError, NotFoundError, PlatformError
from cartpilot_common.ids import new_id
from cartpilot_common.pricing import (
    allocate_discount,
    calculate_tax_breakdown,
    line_total as calc_line_total,
    qty_from_amount,
    round_to_rupee,
)
from cartpilot_common.activity import emit as log_activity
from cartpilot_common.outbox import emit
from services.pos.app.config import OUTBOX_SCHEMA

logger = logging.getLogger("cartpilot.pos.service")

MAX_LINE_QTY = 1_000_000
OFFLINE_REVIEW_AGE = timedelta(days=14)
UPI_VPA_RE = re.compile(r"^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$")


def price_at(cur, store_id: str, product_id: str, at: datetime) -> Optional[Dict[str, int]]:
    """Fetches historical price at sold_at from catalog.v_price_history."""
    cur.execute(
        """
        SELECT price_paise, price_unit_qty FROM catalog.v_price_history
        WHERE store_id = %s AND product_id = %s AND valid_from <= %s
        ORDER BY valid_from DESC LIMIT 1;
        """,
        (store_id, product_id, at),
    )
    r = cur.fetchone()
    return dict(r) if r else None


def price_bill(
    cur,
    store_ctx: StoreContext,
    items: List[Any],
    discount_paise: int,
    *,
    offline: bool = False,
    sold_at: Optional[datetime] = None,
    allow_staff_discount: bool = False,
) -> Dict[str, Any]:
    """
    Computes authoritative bill:
      line_total   = round_half_up(qty × price / price_unit_qty)
      items_total  = sum(line_total)
      discount     = split across lines in proportion to line totals
      total        = round_to_rupee(items_total - discount)
      round_off    = total - (items_total - discount)
    Live bills read prices from catalog.v_store_prices.
    Offline bills preserve the price used at the counter, recording review notes on mismatch.
    """
    store_id = store_ctx.store_id
    settings = store_ctx.store.get("settings") or {}
    is_manager = store_ctx.role in ("owner", "manager")
    review: List[str] = []

    product_ids = list({(it.product_id if hasattr(it, "product_id") else it["product_id"]) for it in items})
    cur.execute(
        """
        SELECT product_id, price_paise, mrp_paise, cost_paise, cost_unit_qty,
               tax_rate_bps, price_unit_qty, name, unit
        FROM catalog.v_store_prices
        WHERE store_id = %s AND product_id = ANY(%s);
        """,
        (store_id, product_ids),
    )
    meta_map = {r["product_id"]: dict(r) for r in cur.fetchall()}

    lines: List[Dict[str, Any]] = []
    for idx, item in enumerate(items):
        pid = item.product_id if hasattr(item, "product_id") else item["product_id"]
        qty_val = item.qty if hasattr(item, "qty") else item.get("qty")
        unit_price_val = item.unit_price_paise if hasattr(item, "unit_price_paise") else item.get("unit_price_paise")
        price_override_val = item.price_override if hasattr(item, "price_override") else item.get("price_override", False)
        entered_as_val = (item.entered_as if hasattr(item, "entered_as") else item.get("entered_as")) or "qty"
        requested_amount_val = item.requested_amount_paise if hasattr(item, "requested_amount_paise") else item.get("requested_amount_paise")

        meta = meta_map.get(pid)
        if not meta:
            raise NotFoundError(f"Product {pid} is not set up in this store", code="PRODUCT_NOT_IN_STORE")
        is_piece = meta["unit"] == "piece"
        if is_piece and entered_as_val != "qty":
            raise PlatformError(f"'{meta['name']}' is sold per piece, so it cannot be sold by weight or amount", code="INVALID_ENTRY_MODE")

        price_unit_qty = int(meta["price_unit_qty"] or 1)
        unit_price = int(meta["price_paise"])

        if price_override_val:
            if unit_price_val is None:
                raise PlatformError("A price override needs the new price", code="OVERRIDE_PRICE_MISSING")
            if not is_manager:
                if offline:
                    review.append(f"{meta['name']}: price changed at the counter by a staff member while offline")
                else:
                    raise ForbiddenError("Only a manager can change a price at the counter", code="OVERRIDE_REQUIRES_MANAGER")
            unit_price = int(unit_price_val)
        elif offline and unit_price_val is not None:
            unit_price = int(unit_price_val)
            at = sold_at or datetime.now(timezone.utc)
            listed = price_at(cur, store_id, pid, at)
            if listed and (listed["price_paise"] != unit_price or listed["price_unit_qty"] != price_unit_qty):
                review.append(
                    f"{meta['name']}: offline bill used ₹{unit_price/100:.2f} but the price list at that time was "
                    f"₹{listed['price_paise']/100:.2f}"
                )

        if is_piece and meta.get("mrp_paise") and unit_price > meta["mrp_paise"]:
            msg = f"{meta['name']}: ₹{unit_price/100:.2f} is above the MRP ₹{meta['mrp_paise']/100:.2f}"
            if offline:
                review.append(msg)
            else:
                raise ConflictError(msg, code="PRICE_ABOVE_MRP")

        requested = None
        if entered_as_val == "amount":
            if not requested_amount_val:
                raise PlatformError(f"Enter the amount for '{meta['name']}'", code="AMOUNT_MISSING")
            requested = int(requested_amount_val)
            qty = qty_from_amount(requested, unit_price, price_unit_qty)
            if qty <= 0:
                raise PlatformError(f"₹{requested/100:.2f} buys less than 1 g of '{meta['name']}'", code="AMOUNT_TOO_SMALL")
            formula_total = calc_line_total(qty, unit_price, price_unit_qty)
            total = requested if abs(requested - formula_total) <= 1 else formula_total
        else:
            if not qty_val:
                raise PlatformError(f"Enter the quantity for '{meta['name']}'", code="QTY_MISSING")
            qty = int(qty_val)
            total = calc_line_total(qty, unit_price, price_unit_qty)

        if qty > MAX_LINE_QTY:
            raise PlatformError(f"Quantity for '{meta['name']}' looks wrong ({qty}). Check the entry.", code="QTY_TOO_LARGE")

        lines.append({
            "line_no": idx + 1,
            "product_id": pid,
            "name": meta["name"],
            "unit": meta["unit"],
            "qty": qty,
            "price_unit_qty": price_unit_qty,
            "unit_price_paise": unit_price,
            "price_overridden": bool(price_override_val),
            "entered_as": entered_as_val,
            "requested_amount_paise": requested,
            "line_total_paise": total,
            "cost_paise": meta["cost_paise"],
            "cost_unit_qty": int(meta["cost_unit_qty"] or 1),
            "tax_rate_bps": int(meta["tax_rate_bps"] or 0),
        })

    items_total = sum(l["line_total_paise"] for l in lines)

    if discount_paise > items_total:
        raise PlatformError("Discount cannot be more than the bill", code="DISCOUNT_TOO_LARGE")
    staff_limit = int(settings.get("max_staff_discount_paise", 500))
    if discount_paise and not is_manager and not allow_staff_discount and discount_paise > staff_limit:
        if offline:
            review.append(f"Staff discount ₹{discount_paise/100:.2f} is above the store limit ₹{staff_limit/100:.2f}")
        else:
            raise ForbiddenError(
                f"Staff can give up to ₹{staff_limit/100:.0f} off a bill. Ask a manager for more.",
                code="DISCOUNT_REQUIRES_MANAGER",
            )
    shares = allocate_discount([l["line_total_paise"] for l in lines], discount_paise)

    tax_total = cgst_total = sgst_total = 0
    for l, d in zip(lines, shares):
        l["discount_paise"] = d
        net = l["line_total_paise"] - d
        taxable, tax, cgst, sgst = calculate_tax_breakdown(net, l["tax_rate_bps"])
        l.update({"taxable_amount_paise": taxable, "tax_paise": tax, "cgst_paise": cgst, "sgst_paise": sgst})
        tax_total += tax
        cgst_total += cgst
        sgst_total += sgst

    net_total = items_total - discount_paise
    total = round_to_rupee(net_total)
    return {
        "lines": lines,
        "items_total_paise": items_total,
        "discount_paise": discount_paise,
        "round_off_paise": total - net_total,
        "total_paise": total,
        "tax_summary": {"total_tax_paise": tax_total, "cgst_paise": cgst_total, "sgst_paise": sgst_total},
        "review": review,
    }


def sale_with_items(cur, sale_id: str) -> Dict[str, Any]:
    """Fetches a sale record with full item details from contract views."""
    cur.execute("SELECT * FROM pos.pos_sales WHERE id = %s;", (sale_id,))
    row = cur.fetchone()
    if not row:
        raise NotFoundError("Sale not found")
    sale = dict(row)
    cur.execute(
        """
        SELECT psi.*, p.name AS product_name, p.unit
        FROM pos.pos_sale_items psi 
        LEFT JOIN catalog.v_items p ON p.id = psi.product_id
        WHERE psi.pos_sale_id = %s
        ORDER BY psi.line_no NULLS LAST, psi.id;
        """,
        (sale_id,),
    )
    sale["items"] = [dict(r) for r in cur.fetchall()]
    return sale
