from typing import Optional, List
from fastapi import APIRouter, Depends, Path
from pydantic import BaseModel, Field

from backend.core.auth import CustomerContext, current_customer
from backend.core.db import customer_transaction
from backend.core.errors import NotFoundError
from backend.core.ids import new_id

router = APIRouter(prefix="/api/customers/me/addresses", tags=["Customer Addresses"])


class AddressCreateUpdateRequest(BaseModel):
    label: str = Field(default="Home", max_length=50)
    line1: str = Field(..., min_length=3, max_length=300)
    landmark: Optional[str] = Field(default=None, max_length=200)
    city: str = Field(..., min_length=2, max_length=100)
    pincode: str = Field(..., min_length=5, max_length=10)
    lat: Optional[float] = None
    lng: Optional[float] = None
    is_default: bool = False


@router.get("")
def list_addresses(cust: CustomerContext = Depends(current_customer)):
    """List all saved delivery addresses for the logged-in customer."""
    with customer_transaction(cust.customer_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, customer_id, label, line1, landmark, city, pincode, lat, lng, is_default, created_at
                FROM customer_addresses
                WHERE customer_id = %s
                ORDER BY is_default DESC, created_at DESC;
                """,
                (cust.customer_id,),
            )
            rows = [dict(r) for r in cur.fetchall()]
    return {"addresses": rows}


@router.post("")
def create_address(req: AddressCreateUpdateRequest, cust: CustomerContext = Depends(current_customer)):
    """Add a new delivery address."""
    addr_id = new_id("addr")
    with customer_transaction(cust.customer_id) as conn:
        with conn.cursor() as cur:
            if req.is_default:
                cur.execute(
                    "UPDATE customer_addresses SET is_default = false WHERE customer_id = %s;",
                    (cust.customer_id,),
                )
            cur.execute(
                """
                INSERT INTO customer_addresses (
                    id, customer_id, label, line1, landmark, city, pincode, lat, lng, is_default, created_at, updated_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now(), now())
                RETURNING *;
                """,
                (
                    addr_id,
                    cust.customer_id,
                    req.label,
                    req.line1,
                    req.landmark,
                    req.city,
                    req.pincode,
                    req.lat,
                    req.lng,
                    req.is_default,
                ),
            )
            row = dict(cur.fetchone())

            # Also update customer's default_address JSON if is_default
            if req.is_default:
                import json
                cur.execute(
                    "UPDATE customers SET default_address = %s, updated_at = now() WHERE id = %s;",
                    (json.dumps(row), cust.customer_id),
                )

    return {"message": "Address added", "address": row}


@router.put("/{address_id}")
def update_address(
    req: AddressCreateUpdateRequest,
    address_id: str = Path(...),
    cust: CustomerContext = Depends(current_customer),
):
    """Update an existing delivery address."""
    with customer_transaction(cust.customer_id) as conn:
        with conn.cursor() as cur:
            if req.is_default:
                cur.execute(
                    "UPDATE customer_addresses SET is_default = false WHERE customer_id = %s;",
                    (cust.customer_id,),
                )
            cur.execute(
                """
                UPDATE customer_addresses
                SET label = %s, line1 = %s, landmark = %s, city = %s, pincode = %s,
                    lat = %s, lng = %s, is_default = %s, updated_at = now()
                WHERE id = %s AND customer_id = %s
                RETURNING *;
                """,
                (
                    req.label,
                    req.line1,
                    req.landmark,
                    req.city,
                    req.pincode,
                    req.lat,
                    req.lng,
                    req.is_default,
                    address_id,
                    cust.customer_id,
                ),
            )
            row = cur.fetchone()
            if not row:
                raise NotFoundError("Address not found", code="ADDRESS_NOT_FOUND")

            res = dict(row)
            if req.is_default:
                import json
                cur.execute(
                    "UPDATE customers SET default_address = %s, updated_at = now() WHERE id = %s;",
                    (json.dumps(res), cust.customer_id),
                )

    return {"message": "Address updated", "address": res}


@router.delete("/{address_id}")
def delete_address(address_id: str = Path(...), cust: CustomerContext = Depends(current_customer)):
    """Delete a saved delivery address."""
    with customer_transaction(cust.customer_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "DELETE FROM customer_addresses WHERE id = %s AND customer_id = %s RETURNING id;",
                (address_id, cust.customer_id),
            )
            if not cur.fetchone():
                raise NotFoundError("Address not found", code="ADDRESS_NOT_FOUND")
    return {"message": "Address deleted"}


customer_me_router = APIRouter(prefix="/api/customers/me", tags=["Customer Profile"])


@customer_me_router.get("/regulars")
def get_customer_regulars(cust: CustomerContext = Depends(current_customer)):
    """
    Top 10 products purchased by this customer in completed orders over the last 90 days (Spec 13 §10.1).
    """
    with customer_transaction(cust.customer_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT 
                    oi.product_id,
                    COALESCE(p.name, oi.name_snapshot) AS name,
                    p.brand,
                    p.images,
                    p.unit,
                    oi.price_unit_qty,
                    oi.pack_label,
                    oi.unit_price_paise,
                    COUNT(DISTINCT o.id) AS order_count,
                    SUM(oi.qty) AS total_qty_ordered,
                    MAX(o.store_id) AS last_store_id
                FROM orders o
                JOIN order_items oi ON oi.order_id = o.id
                LEFT JOIN products p ON p.id = oi.product_id
                WHERE o.customer_id = %s
                  AND o.status = 'COMPLETED'
                  AND o.created_at >= now() - interval '90 days'
                GROUP BY oi.product_id, p.name, oi.name_snapshot, p.brand, p.images, p.unit, oi.price_unit_qty, oi.pack_label, oi.unit_price_paise
                ORDER BY order_count DESC, total_qty_ordered DESC
                LIMIT 10;
                """,
                (cust.customer_id,),
            )
            rows = [dict(r) for r in cur.fetchall()]
    return {"items": rows}


@customer_me_router.delete("")
def delete_customer_profile(cust: CustomerContext = Depends(current_customer)):
    """
    Anonymises customer profile after verifying no open orders exist (Spec 13 §10.4).
    """
    from backend.core.errors import PlatformError
    with customer_transaction(cust.customer_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT count(*) as open_count FROM orders
                WHERE customer_id = %s AND status NOT IN ('COMPLETED', 'CANCELLED', 'EXPIRED', 'VOIDED');
                """,
                (cust.customer_id,),
            )
            row = cur.fetchone()
            if row and row["open_count"] > 0:
                raise PlatformError(
                    "Cannot delete account while you have active orders in progress",
                    code="ACTIVE_ORDERS_EXIST",
                )

            cur.execute(
                """
                UPDATE customers
                SET phone = CONCAT('deleted:', id), name = NULL, email = NULL, default_address = NULL, updated_at = now()
                WHERE id = %s;
                """,
                (cust.customer_id,),
            )
            cur.execute("DELETE FROM customer_addresses WHERE customer_id = %s;", (cust.customer_id,))

    return {"message": "Account deleted successfully"}
