"""
services.core.app.storeapp.stock
Catalog Bulk Price endpoints (Spec 17 §4.5 & §5, Track C1)
Stock overview, fix, movements, and batches migrated to services.inventory.app (Port 8006).
"""

from typing import List
from fastapi import APIRouter, Depends, Path
from pydantic import BaseModel, Field

from cartpilot_common.activity import emit as log_activity
from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction
from cartpilot_common.errors import ConflictError, NotFoundError
from cartpilot_common.outbox import emit

router = APIRouter(prefix="/api/stores/{store_id}", tags=["Catalog Bulk Price"])


class BulkPriceRequest(BaseModel):
    product_ids: List[str] = Field(..., min_items=1)
    op: str = Field(..., pattern=r"^(set|add|pct)$")
    value: float  # For 'set' / 'add': in rupees (or paise if int); for 'pct': percentage (e.g. 5 for +5%)
    is_paise: bool = False
    apply_to: str = Field("both", pattern=r"^(counter|online|both)$")


@router.post("/catalog/products/bulk-price")
@router.post("/stock/bulk-price")
def bulk_change_prices(
    req: BulkPriceRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager"})),
):
    """
    Bulk price updates with atomic all-or-nothing MRP validation (Spec 11 §9.2).
    """
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT sp.product_id, sp.price_paise, sp.online_price_paise, sp.mrp_paise, sp.price_unit_qty, p.name
                FROM store_products sp
                JOIN products p ON p.id = sp.product_id
                WHERE sp.store_id = %s AND sp.product_id = ANY(%s)
                FOR UPDATE;
                """,
                (store_id, req.product_ids),
            )
            products = cur.fetchall()
            if not products:
                raise NotFoundError("No matching products found")

            planned_updates = []
            for p in products:
                pid = p["product_id"]
                name = p["name"]
                mrp = p["mrp_paise"]
                curr_counter = p["price_paise"]
                curr_online = p["online_price_paise"] if p["online_price_paise"] is not None else curr_counter

                def _compute_new(curr: int) -> int:
                    if req.op == "set":
                        return int(req.value if req.is_paise else round(req.value * 100))
                    elif req.op == "add":
                        delta = int(req.value if req.is_paise else round(req.value * 100))
                        return max(1, curr + delta)
                    elif req.op == "pct":
                        mult = 1.0 + (req.value / 100.0)
                        return max(1, int(round(curr * mult)))
                    return curr

                new_counter = curr_counter
                new_online = curr_online

                if req.apply_to in ("counter", "both"):
                    new_counter = _compute_new(curr_counter)
                if req.apply_to in ("online", "both"):
                    new_online = _compute_new(curr_online)

                # Validate MRP
                if mrp:
                    if new_counter > mrp:
                        raise ConflictError(
                            f"New counter price ₹{new_counter/100:.2f} exceeds MRP ₹{mrp/100:.2f} for '{name}'",
                            code="PRICE_ABOVE_MRP",
                        )
                    if new_online > mrp:
                        raise ConflictError(
                            f"New online price ₹{new_online/100:.2f} exceeds MRP ₹{mrp/100:.2f} for '{name}'",
                            code="PRICE_ABOVE_MRP",
                        )

                planned_updates.append((pid, name, curr_counter, new_counter, curr_online, new_online))

            # Apply updates
            for pid, name, c_old, c_new, o_old, o_new in planned_updates:
                cur.execute(
                    """
                    UPDATE store_products
                    SET price_paise = %s, online_price_paise = %s, updated_at = now()
                    WHERE store_id = %s AND product_id = %s;
                    """,
                    (c_new, o_new, store_id, pid),
                )
                emit(
                    conn,
                    "listing",
                    f"{store_id}:{pid}",
                    "listing.changed",
                    {"store_id": store_id, "tenant_id": store_ctx.tenant_id, "product_id": pid},
                )

        actor = store_ctx.user_name or ("Owner" if store_ctx.role == "owner" else "Manager")
        log_activity(
            conn,
            store_ctx,
            action="price_change",
            summary=f"{actor} updated prices for {len(planned_updates)} items ({req.op} {req.value})",
            entity_type="bulk_price",
            entity_id=None,
        )

    return {"message": f"Successfully updated prices for {len(planned_updates)} products", "count": len(planned_updates)}
