import json
from typing import Optional, List
from fastapi import APIRouter, Depends, Path
from pydantic import BaseModel, Field

from cartpilot_common.errors import NotFoundError, PlatformError
from cartpilot_common.ids import new_id
from app.auth import CustomerContext, current_customer, get_db_connection

router = APIRouter(prefix="/api/customers/me/addresses", tags=["Customer Addresses"])
customer_me_router = APIRouter(prefix="/api/customers/me", tags=["Customer Profile"])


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
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, customer_id, label, line1, landmark, city, pincode, lat, lng, is_default, created_at
                FROM identity.customer_addresses
                WHERE customer_id = %s
                ORDER BY is_default DESC, created_at DESC;
                """,
                (cust.customer_id,),
            )
            rows = [dict(r) for r in cur.fetchall()]
    return {"addresses": rows}


@router.post("")
def create_address(req: AddressCreateUpdateRequest, cust: CustomerContext = Depends(current_customer)):
    addr_id = new_id("addr")
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            if req.is_default:
                cur.execute(
                    "UPDATE identity.customer_addresses SET is_default = false WHERE customer_id = %s;",
                    (cust.customer_id,),
                )
            cur.execute(
                """
                INSERT INTO identity.customer_addresses (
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

            if req.is_default:
                cur.execute(
                    "UPDATE identity.customers SET default_address = %s, updated_at = now() WHERE id = %s;",
                    (json.dumps(row, default=str), cust.customer_id),
                )
        conn.commit()

    return {"message": "Address added", "address": row}


@router.put("/{address_id}")
def update_address(
    req: AddressCreateUpdateRequest,
    address_id: str = Path(...),
    cust: CustomerContext = Depends(current_customer),
):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            if req.is_default:
                cur.execute(
                    "UPDATE identity.customer_addresses SET is_default = false WHERE customer_id = %s;",
                    (cust.customer_id,),
                )
            cur.execute(
                """
                UPDATE identity.customer_addresses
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
                raise NotFoundError("Address not found")
            row_dict = dict(row)

            if req.is_default:
                cur.execute(
                    "UPDATE identity.customers SET default_address = %s, updated_at = now() WHERE id = %s;",
                    (json.dumps(row_dict, default=str), cust.customer_id),
                )
        conn.commit()

    return {"message": "Address updated", "address": row_dict}


@router.delete("/{address_id}")
def delete_address(address_id: str = Path(...), cust: CustomerContext = Depends(current_customer)):
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "DELETE FROM identity.customer_addresses WHERE id = %s AND customer_id = %s RETURNING id;",
                (address_id, cust.customer_id),
            )
            if not cur.fetchone():
                raise NotFoundError("Address not found")
        conn.commit()
    return {"message": "Address deleted"}


@customer_me_router.get("/regulars")
def get_customer_regulars(cust: CustomerContext = Depends(current_customer)):
    """
    Top 10 products purchased by this customer in completed orders over the last 90 days.
    Reads published view core.v_customer_regulars (Spec 16 §1.3 Invariant 3).
    """
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT product_id, name, brand, images, unit, price_unit_qty, pack_label,
                       unit_price_paise, order_count, total_qty_ordered, last_store_id
                FROM core.v_customer_regulars
                WHERE customer_id = %s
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
    Anonymises customer profile after verifying no open orders exist.
    Checks published view core.v_customer_open_orders_count (Spec 16 §1.3 Invariant 3).
    """
    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT open_count FROM core.v_customer_open_orders_count WHERE customer_id = %s;",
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
                UPDATE identity.customers
                SET phone = CONCAT('deleted:', id), name = NULL, email = NULL, default_address = NULL, updated_at = now()
                WHERE id = %s;
                """,
                (cust.customer_id,),
            )
            cur.execute("DELETE FROM identity.customer_addresses WHERE customer_id = %s;", (cust.customer_id,))
        conn.commit()

    return {"message": "Account deleted successfully"}
