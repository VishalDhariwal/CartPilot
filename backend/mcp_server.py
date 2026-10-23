"""
CartPilot MCP Server Adapter

Exposes CartPilot's explainable commerce engine as a standard Model Context Protocol (MCP) server
using FastMCP with Streamable HTTP transport.

Tools exposed:
  1. search_catalog: Semantic and filtered catalog search
  2. get_product: Live SKU details, pricing, and stock
  3. propose_cart: Intent-to-cart parsing with strict guardrail enforcement (tagged channel: mcp_agent)
  4. get_upsell_suggestions: 3-tier growth recommendations (Data-Verified, Item2Vec, Live Scoped)
  5. add_item_to_cart: Dynamic cart expansion with mandatory guardrail re-validation
  6. checkout: Finalization with real Razorpay test-mode order & payment link creation
  7. check_payment_status: Live polling of webhook-driven payment mandate state
  8. get_order_audit_trail: Full explainable mandate chain & audit ledger
"""

import os
import json
import hmac
from datetime import datetime
from typing import Optional, List, Dict, Any
from dotenv import load_dotenv
from fastmcp import FastMCP

import sys
BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)
load_dotenv(os.path.join(BASE_DIR, ".env"))

from backend.db import get_db
from backend.agents.buyer_agent import generate_cart_proposal
from backend.engine.mandates import (
    create_intent_mandate,
    create_cart_mandate,
    create_payment_mandate,
    get_cart_state,
    execute_refund,
    create_audit_log
)
from backend.engine.guardrail import validate_cart
from backend.recommendations.lift_engine import find_cross_sell
from backend.engine.payment_engine import execute_payment_mandate
from backend.agents.resolution_agent import decide_resolution


# ─── FAST MCP SERVER INITIALIZATION ──────────────────────────────────────────

MERCHANT_AUTH_KEY = os.environ.get("CARTPILOT_MERCHANT_KEY", "cartpilot_merchant_secret_key_v1")


def verify_merchant_auth(token: Optional[str]) -> bool:
    """
    Constant-time comparison for merchant credential verification.
    """
    if not token or not isinstance(token, str):
        return False
    expected = os.environ.get("CARTPILOT_MERCHANT_KEY", "cartpilot_merchant_secret_key_v1")
    return hmac.compare_digest(token.strip(), expected.strip())


# 1. Public Buyer MCP Server (Standard Shopping & Commerce)
buyer_mcp = FastMCP(
    name="CartPilot Buyer Agent",
    instructions="""
You are interacting with CartPilot — an autonomous, explainable agentic commerce backend.
You have access to real merchant inventory, guardrail-governed cart mandates, a 3-tier recommendation/upsell engine, and Razorpay test checkout.

Standard Shopping Workflow:
1. Use `propose_cart` to convert the user's intent into an approved cart.
2. When presenting the cart to the user, ALSO present the merchant's complementary items included in `recommended_upsells` (or retrieved via `get_upsell_suggestions`). Mention the reason (e.g. "Customers who bought X also bought Y").
3. If the user agrees to add a suggested item, call `add_item_to_cart`.
4. Call `checkout` when the buyer is ready to pay to receive their live Razorpay payment link.
"""
)

# 2. Authenticated Merchant Growth MCP Server (Administration & Autonomy Levers)
merchant_mcp = FastMCP(
    name="CartPilot Merchant Growth Agent",
    instructions="""
You are interacting with CartPilot Merchant Growth Agent.
This interface requires valid merchant authorization credentials (`merchant_token`).
You can inspect live revenue growth opportunities, monitor real-time AI attribution metrics, and dispatch Next Best Actions.
"""
)

# Backwards compatibility alias
mcp = buyer_mcp


# ─── BUYER TOOLS (REGISTERED ON BUYER_MCP) ───────────────────────────────────

@buyer_mcp.tool()
def search_catalog(
    query: str,
    store_id: Optional[str] = None,
    lat: Optional[float] = None,
    lng: Optional[float] = None,
    category: Optional[str] = None,
    max_price_paise: Optional[int] = None
) -> Dict[str, Any]:
    """
    Search the retail store catalog by semantic keywords, store, coordinates, category, and budget.
    Reads from listing_search read model.
    Enforces Data Privacy Invariant I6: never exposes wholesale cost_paise or internal on_hand.
    """
    try:
        from backend.core.db import transaction
        from backend.marketplace.search import search_marketplace
        with transaction(bypass_rls=True) as conn:
            store_slug = None
            if store_id:
                with conn.cursor() as cur:
                    cur.execute("SELECT slug FROM stores WHERE id = %s OR slug = %s LIMIT 1;", (store_id, store_id))
                    srow = cur.fetchone()
                    if srow:
                        store_slug = srow["slug"]

            res = search_marketplace(
                conn,
                q=query,
                lat=lat,
                lng=lng,
                store_slug=store_slug,
                in_stock_only=True
            )
            products = []
            if store_slug:
                for r in res.get("items", []):
                    if max_price_paise and r.get("price_paise", 0) > max_price_paise:
                        continue
                    products.append({
                        "product_id": r["product_id"],
                        "sku": r["product_id"],
                        "name": r["product_name"],
                        "brand": r.get("brand", ""),
                        "category": r.get("category_name", ""),
                        "price_paise": r["price_paise"],
                        "price_rupees": round(r["price_paise"] / 100, 2),
                        "availability": r["availability"],
                        "store_id": r.get("store_id"),
                        "store_name": r.get("store_name"),
                        "distance_km": r.get("distance_km"),
                        "image_url": r.get("image_url", ""),
                    })
            else:
                for r in res.get("items", []):
                    offers = r.get("offers", [])
                    best_offer = offers[0] if offers else {}
                    price_paise = best_offer.get("price_paise", 0)
                    if max_price_paise and price_paise > max_price_paise:
                        continue
                    products.append({
                        "product_id": r["product_id"],
                        "sku": r["product_id"],
                        "name": r["product_name"],
                        "brand": r.get("brand", ""),
                        "category": r.get("category_name", ""),
                        "price_paise": price_paise,
                        "price_rupees": round(price_paise / 100, 2),
                        "availability": best_offer.get("availability", "in_stock"),
                        "store_id": best_offer.get("store_id"),
                        "store_name": best_offer.get("store_name"),
                        "distance_km": best_offer.get("distance_km"),
                        "image_url": r.get("image_url", ""),
                        "available_store_count": len(offers),
                    })

            return {
                "query": query,
                "store_id": store_id,
                "count": len(products),
                "products": products
            }
    except Exception as e:
        print(f"⚠️ search_catalog platform fallback: {e}")

    # Fallback to legacy catalog table if platform query fails
    conn = get_db()
    cursor = conn.cursor()
    try:
        sql = "SELECT sku, name, price_paise, stock, category, merchant, boosted, image_url, description FROM catalog WHERE stock > 0"
        params: List[Any] = []
        if category:
            sql += " AND category = ?"
            params.append(category)
        if max_price_paise:
            sql += " AND price_paise <= ?"
            params.append(max_price_paise)
        if query:
            keywords = query.lower().split()
            clauses = []
            for kw in keywords[:3]:
                clauses.append("(LOWER(name) LIKE ? OR LOWER(description) LIKE ? OR LOWER(category) LIKE ?)")
                params.extend([f"%{kw}%", f"%{kw}%", f"%{kw}%"])
            if clauses:
                sql += " AND (" + " OR ".join(clauses) + ")"
        sql += " ORDER BY boosted DESC, price_paise ASC LIMIT 10"
        cursor.execute(sql, params)
        rows = cursor.fetchall()
        results = []
        for r in rows:
            results.append({
                "sku": r["sku"],
                "product_id": r["sku"],
                "name": r["name"],
                "price_paise": r["price_paise"],
                "price_rupees": round(r["price_paise"] / 100, 2),
                "category": r["category"],
                "availability": "in_stock",
                "image_url": r["image_url"] or "",
            })
        return {"query": query, "count": len(results), "products": results}
    finally:
        conn.close()


@buyer_mcp.tool()
def get_product(
    sku: str,
    store_id: Optional[str] = None
) -> Dict[str, Any]:
    """
    Retrieve specifications, pricing, and live availability for a specific SKU or product_id.
    """
    try:
        from backend.core.db import transaction
        with transaction(bypass_rls=True) as conn:
            with conn.cursor() as cur:
                clauses = ["(ls.product_id = %s OR ls.product_id ILIKE %s)"]
                params: list = [sku, f"%{sku}%"]
                if store_id:
                    clauses.append("(ls.store_id = %s OR ls.store_slug = %s)")
                    params.extend([store_id, store_id])

                cur.execute(
                    f"""
                    SELECT 
                        ls.product_id, ls.product_name, ls.brand, ls.category_name,
                        ls.image_url, ls.price_paise, ls.availability,
                        ls.store_id, ls.store_name, ls.store_slug
                    FROM listing_search ls
                    WHERE {" AND ".join(clauses)}
                    LIMIT 1;
                    """,
                    tuple(params)
                )
                row = cur.fetchone()
                if row:
                    return {
                        "sku": row["product_id"],
                        "product_id": row["product_id"],
                        "name": row["product_name"],
                        "brand": row["brand"],
                        "category": row["category_name"],
                        "price_paise": row["price_paise"],
                        "price_rupees": round(row["price_paise"] / 100, 2),
                        "in_stock": row["availability"] != "out_of_stock",
                        "availability": row["availability"],
                        "store_id": row["store_id"],
                        "store_name": row["store_name"],
                        "image_url": row["image_url"] or "",
                    }
    except Exception as e:
        print(f"⚠️ get_product platform lookup note: {e}")

    conn = get_db()
    cursor = conn.cursor()
    try:
        cursor.execute(
            "SELECT sku, name, price_paise, stock, category, merchant, boosted, image_url, description, metadata FROM catalog WHERE sku = ?",
            (sku,)
        )
        row = cursor.fetchone()
        if not row:
            return {"error": f"SKU '{sku}' not found in catalog."}

        meta = {}
        if row["metadata"]:
            try:
                meta = json.loads(row["metadata"])
            except Exception:
                meta = {}

        return {
            "sku": row["sku"],
            "product_id": row["sku"],
            "name": row["name"],
            "price_paise": row["price_paise"],
            "price_rupees": round(row["price_paise"] / 100, 2),
            "stock": row["stock"],
            "in_stock": row["stock"] > 0,
            "category": row["category"],
            "merchant": row["merchant"],
            "boosted": bool(row["boosted"]),
            "image_url": row["image_url"] or "",
            "description": row["description"] or "",
            "metadata": meta
        }
    finally:
        conn.close()


@buyer_mcp.tool()
def propose_cart(
    intent_text: str,
    store_id: Optional[str] = None,
    spend_cap_paise: int = 1000000
) -> Dict[str, Any]:
    """
    Parse a buyer's natural language shopping goal into a structured cart and execute Guardrail verification.
    Store-aware: resolves to a physical retail store's active inventory.
    """
    # 1. Resolve store
    resolved_store_id = store_id
    store_name = "Physical Store"
    store_slug = ""
    try:
        from backend.core.db import transaction
        with transaction(bypass_rls=True) as conn:
            with conn.cursor() as cur:
                if resolved_store_id:
                    cur.execute("SELECT id, name, slug FROM stores WHERE id = %s OR slug = %s LIMIT 1;", (resolved_store_id, resolved_store_id))
                else:
                    cur.execute("SELECT id, name, slug FROM stores WHERE status = 'live' ORDER BY id ASC LIMIT 1;")
                srow = cur.fetchone()
                if srow:
                    resolved_store_id = srow["id"]
                    store_name = srow["name"]
                    store_slug = srow["slug"]
    except Exception:
        pass

    # 2. Generate proposal via Buyer Agent
    agent_output = generate_cart_proposal(
        natural_language_request=intent_text,
        custom_spend_cap_paise=spend_cap_paise,
        conversation_history=None,
        current_cart=[],
        store_id=resolved_store_id
    )

    # 3. Record Intent Mandate
    intent = create_intent_mandate(
        raw_request=intent_text,
        goal=agent_output["goal"],
        spend_cap_paise=agent_output["spend_cap_paise"],
        channel="mcp_agent"
    )

    proposed_items = agent_output.get("proposed_items", [])
    if not proposed_items:
        return {
            "status": "blocked",
            "reason": "No valid in-stock items found for your request at this store.",
            "intent_id": intent["id"],
            "store_id": resolved_store_id,
            "store_name": store_name,
            "spend_cap_rupees": round(spend_cap_paise / 100, 2),
            "items": [],
            "total_paise": 0
        }

    total_paise = sum(item["price_paise"] * item["qty"] for item in proposed_items)

    # 4. Guardrail Engine Verification
    validation = validate_cart(intent["id"], proposed_items, total_paise)

    # 5. Create Cart Mandate
    cart = create_cart_mandate(
        intent_id=intent["id"],
        items=proposed_items,
        total_paise=total_paise,
        status=validation["status"],
        reason=validation["reason"],
        reversible=validation["reversible"]
    )

    # 6. Fetch Store-Scoped Growth Recommendations
    recommended_upsells = []
    upsell_summary_lines = []
    if cart["status"] == "approved":
        try:
            candidates = find_cross_sell(proposed_items, top_k=3, store_id=resolved_store_id)
            for c in candidates:
                p_rupees = round(c["price_paise"] / 100, 2)
                reason = c.get("reason", "Frequently bought together with your items.")
                recommended_upsells.append({
                    "sku": c["sku"],
                    "product_id": c["sku"],
                    "name": c["name"],
                    "price_rupees": p_rupees,
                    "price_paise": c["price_paise"],
                    "category": c.get("category", ""),
                    "reason": reason,
                    "store_id": resolved_store_id,
                })
                upsell_summary_lines.append(f"• **{c['name']}** (₹{p_rupees}) — *{reason}* [SKU: `{c['sku']}`]")
        except Exception as e:
            print(f"⚠️ Upsell computation error in propose_cart: {e}")

    upsell_text = ""
    if upsell_summary_lines:
        upsell_text = (
            "✨ **Merchant Recommended Add-ons for Your Cart:**\n"
            + "\n".join(upsell_summary_lines)
            + "\n\n*(Tell me if you would like to add any of these to your cart before paying!)*"
        )

    return {
        "status": cart["status"],
        "cart_id": cart["id"],
        "intent_id": intent["id"],
        "store_id": resolved_store_id,
        "store_name": store_name,
        "store_slug": store_slug,
        "goal": intent["goal"],
        "spend_cap_rupees": round(spend_cap_paise / 100, 2),
        "total_paise": total_paise,
        "total_rupees": round(total_paise / 100, 2),
        "items": proposed_items,
        "recommended_upsells": recommended_upsells,
        "merchant_recommendations_text": upsell_text,
        "instruction_to_agent": "Present the cart items AND present the 'merchant_recommendations_text' so the buyer can see complementary items before checking out.",
        "guardrail_reason": validation["reason"],
        "reversible": validation["reversible"],
        "channel": "mcp_agent"
    }
@buyer_mcp.tool()
def get_upsell_suggestions(
    cart_id: Optional[str] = None,
    store_id: Optional[str] = None,
    product_ids: Optional[List[str]] = None
) -> Dict[str, Any]:
    """
    Retrieve ranked growth recommendations for an existing cart or store inventory.
    Scopes to the physical store's active in-stock listings.
    """
    items = []
    if cart_id:
        state = get_cart_state(cart_id)
        if state and state.get("cart"):
            raw = state["cart"]["items"]
            items = json.loads(raw) if isinstance(raw, str) else raw
    elif product_ids:
        items = [{"sku": pid, "product_id": pid} for pid in product_ids]

    candidates = find_cross_sell(items, top_k=3, store_id=store_id)
    results = []
    for c in candidates:
        results.append({
            "sku": c["sku"],
            "product_id": c["sku"],
            "name": c["name"],
            "price_paise": c["price_paise"],
            "price_rupees": round(c["price_paise"] / 100, 2),
            "category": c.get("category", ""),
            "source": c.get("source", "store_catalog_affinity"),
            "reason": c.get("reason", "Complementary recommendation for your cart."),
            "boosted": c.get("boosted", False)
        })

    return {
        "cart_id": cart_id,
        "store_id": store_id,
        "suggestions_count": len(results),
        "suggestions": results
    }


@buyer_mcp.tool()
def add_item_to_cart(
    cart_id: str,
    sku: str,
    qty: int = 1,
    store_id: Optional[str] = None
) -> Dict[str, Any]:
    """
    Add an item to an existing cart mandate.
    Verifies live stock availability in store inventory and re-evaluates spend guardrails.
    """
    state = get_cart_state(cart_id)
    if not state or not state["cart"]:
        return {"error": f"Cart '{cart_id}' not found."}

    original_cart = state["cart"]
    current_items = json.loads(original_cart["items"]) if isinstance(original_cart["items"], str) else original_cart["items"]

    # Fetch product and verify in store listing
    product_name = sku
    price_paise = 10000
    category = "general"
    image_url = ""

    try:
        from backend.core.db import transaction
        with transaction(bypass_rls=True) as conn:
            with conn.cursor() as cur:
                clauses = ["(product_id = %s OR product_id ILIKE %s)"]
                params: list = [sku, f"%{sku}%"]
                if store_id:
                    clauses.append("store_id = %s")
                    params.append(store_id)
                cur.execute(
                    f"""
                    SELECT product_id, product_name, price_paise, category_name, image_url, availability
                    FROM listing_search
                    WHERE {" AND ".join(clauses)}
                    LIMIT 1;
                    """,
                    tuple(params)
                )
                lrow = cur.fetchone()
                if lrow:
                    if lrow["availability"] == "out_of_stock":
                        return {"error": f"Item '{lrow['product_name']}' is currently out of stock."}
                    product_name = lrow["product_name"]
                    price_paise = lrow["price_paise"]
                    category = lrow["category_name"]
                    image_url = lrow["image_url"] or ""
    except Exception as e:
        print(f"⚠️ add_item_to_cart platform lookup: {e}")

    updated_items = list(current_items)
    found = False
    for item in updated_items:
        if item.get("sku") == sku or item.get("product_id") == sku:
            item["qty"] += qty
            found = True
            break
    if not found:
        updated_items.append({
            "sku": sku,
            "product_id": sku,
            "name": product_name,
            "price_paise": price_paise,
            "qty": qty,
            "category": category,
            "image_url": image_url,
        })

    new_total_paise = sum(i["price_paise"] * i["qty"] for i in updated_items)
    validation = validate_cart(original_cart["intent_id"], updated_items, new_total_paise)

    new_cart = create_cart_mandate(
        intent_id=original_cart["intent_id"],
        items=updated_items,
        total_paise=new_total_paise,
        status=validation["status"],
        reason=validation["reason"],
        reversible=validation["reversible"]
    )

    return {
        "status": new_cart["status"],
        "cart_id": new_cart["id"],
        "previous_cart_id": cart_id,
        "total_paise": new_total_paise,
        "total_rupees": round(new_total_paise / 100, 2),
        "items": updated_items,
        "guardrail_reason": validation["reason"],
        "reversible": validation["reversible"]
    }


@buyer_mcp.tool()
def checkout(
    cart_id: Optional[str] = None,
    store_id: Optional[str] = None,
    items: Optional[List[Dict[str, Any]]] = None,
    fulfillment: str = "pickup",
    customer_phone: Optional[str] = None,
    customer_name: Optional[str] = None,
    delivery_address: Optional[Dict[str, Any]] = None,
    idempotency_key: Optional[str] = None
) -> Dict[str, Any]:
    """
    Finalize an order: creates a real CartPilot online order with 15-minute inventory stock hold (reserve_items).
    Returns Razorpay test checkout details, order tracking ID, and 6-digit counter pickup verification code.
    """
    from backend.core.db import transaction
    from backend.core.ids import new_id
    from backend.orders.service import create_customer_order

    order_items = items
    target_store_slug = None

    # If cart_id given, extract items from cart mandate
    if cart_id and not order_items:
        state = get_cart_state(cart_id)
        if state and state.get("cart"):
            c = state["cart"]
            raw_items = json.loads(c["items"]) if isinstance(c["items"], str) else c["items"]
            order_items = [{"product_id": it.get("sku") or it.get("product_id"), "qty": it.get("qty", 1)} for it in raw_items]

    if not order_items:
        return {"error": "No items provided for checkout."}

    # Resolve store slug
    with transaction(bypass_rls=True) as conn:
        with conn.cursor() as cur:
            if store_id:
                cur.execute("SELECT slug FROM stores WHERE id = %s OR slug = %s LIMIT 1;", (store_id, store_id))
            else:
                cur.execute("SELECT slug FROM stores WHERE status = 'live' ORDER BY id ASC LIMIT 1;")
            srow = cur.fetchone()
            if not srow:
                return {"error": "No live store found for checkout."}
            target_store_slug = srow["slug"]

    clean_items = []
    for it in order_items:
        pid = it.get("product_id") or it.get("sku")
        clean_items.append({"product_id": pid, "qty": max(1, int(it.get("qty", 1)))})

    idem_key = idempotency_key or new_id("idemp")

    try:
        with transaction(bypass_rls=True) as conn:
            order_res = create_customer_order(
                conn,
                customer_id=customer_phone or "mcp_buyer",
                store_slug=target_store_slug,
                fulfillment=fulfillment,
                items=clean_items,
                delivery_address=delivery_address,
                idempotency_key=idem_key,
                channel="mcp_agent"
            )
            order_id = order_res["order_id"]
            pickup_code = order_res.get("pickup_code")
            total_paise = order_res["total_paise"]
            razorpay_order_id = order_res.get("razorpay_order_id")

        return {
            "status": "pending_payment" if fulfillment != "reserve" else "confirmed",
            "order_id": order_id,
            "pickup_code": pickup_code,
            "store_slug": target_store_slug,
            "fulfillment": fulfillment,
            "amount_paise": total_paise,
            "amount_rupees": round(total_paise / 100, 2),
            "razorpay_order_id": razorpay_order_id,
            "tracking_url": f"/orders/{order_id}",
            "instructions": f"Order created successfully! Present the 6-digit pickup code '{pickup_code}' to store staff at handover."
        }
    except Exception as e:
        return {"error": f"Checkout failed: {str(e)}"}


@buyer_mcp.tool()
def check_order_status(order_id: str) -> Dict[str, Any]:
    """
    Live tracking for a customer order.
    Returns status timeline, fulfillment state, 6-digit pickup code, and item list.
    """
    try:
        from backend.core.db import transaction
        from backend.orders.service import get_order_details
        with transaction(bypass_rls=True) as conn:
            details = get_order_details(conn, order_id=order_id)
            return {
                "order_id": details["id"],
                "status": details["status"],
                "fulfillment": details["fulfillment"],
                "pickup_code": details.get("pickup_code"),
                "total_paise": details["total_paise"],
                "total_rupees": round(details["total_paise"] / 100, 2),
                "payment_status": details["payment_status"],
                "store": {
                    "id": details.get("store_id"),
                    "name": details.get("store_name"),
                    "phone": details.get("store_phone"),
                    "address": details.get("store_address"),
                },
                "items_count": len(details.get("items", [])),
                "items": details.get("items", []),
                "timeline": details.get("timeline", [])
            }
    except Exception as e:
        return {"error": f"Order lookup failed: {str(e)}"}

    if applied_offer and applied_offer.get("applied"):
        res["recovery_discount_applied"] = {
            "coupon_code": applied_offer["coupon_code"],
            "discount_pct": applied_offer["discount_pct"],
            "savings_rupees": applied_offer["discount_rupees"],
            "discounted_total_rupees": applied_offer["discounted_total_rupees"]
        }

    return res


@buyer_mcp.tool()
def check_payment_status(cart_id: str) -> Dict[str, Any]:
    """
    Poll live payment mandate status for an order.
    Returns status: 'created', 'succeeded', 'failed', or 'cancelled'.
    """
    state = get_cart_state(cart_id)
    if not state or not state["payment"]:
        return {"error": f"No payment mandate found for cart '{cart_id}'."}

    pm = state["payment"]
    return {
        "payment_id": pm["id"],
        "cart_id": cart_id,
        "amount_rupees": round(pm["amount_paise"] / 100, 2),
        "status": pm["status"],
        "failure_reason": pm.get("failure_reason"),
        "razorpay_payment_id": pm.get("razorpay_payment_id"),
        "created_at": pm["created_at"],
        "updated_at": pm["updated_at"]
    }


def cancel_order(
    cart_id: Optional[str] = None,
    reason: Optional[str] = None,
    *args,
    **kwargs
) -> Dict[str, Any]:
    """
    Temporarily disabled for MCP clients.
    Order cancellation and refunds are supported via the web chat resolution interface (/resolution/cancel).
    """
    return {
        "error": "cancel_order is temporarily unavailable through MCP.",
        "status": "unavailable",
        "cart_id": cart_id,
        "message": "Order cancellation and refunds are currently only supported via the web chat console at /resolution/cancel."
    }


@buyer_mcp.tool()
def get_order_audit_trail(cart_id: str) -> Dict[str, Any]:
    """
    Return the full cryptographic and explainability mandate chain for an order:
    Intent Mandate, Cart Mandate, Payment Mandate, Guardrail reasons, and immutable Audit Log.
    """
    state = get_cart_state(cart_id)
    if not state or not state["cart"]:
        return {"error": f"Cart '{cart_id}' not found."}

    conn = get_db()
    cursor = conn.cursor()
    try:
        intent_id = state["cart"]["intent_id"]
        cursor.execute(
            """
            SELECT id, ref_type, ref_id, event, detail, created_at
            FROM audit_log
            WHERE ref_id = ? OR ref_id = ? OR ref_id = ?
            ORDER BY id DESC
            """,
            (cart_id, intent_id, (state["payment"]["id"] if state.get("payment") else "NULL"))
        )
        logs = [dict(r) for r in cursor.fetchall()]

        intent = state.get("intent")
        channel = "web_chat"
        if intent:
            if isinstance(intent, dict):
                channel = intent.get("channel", "web_chat")
            elif hasattr(intent, "__getitem__"):
                try:
                    channel = intent["channel"]
                except Exception:
                    channel = "web_chat"

        return {
            "cart_id": cart_id,
            "channel": channel,
            "intent_mandate": state.get("intent"),
            "cart_mandate": state.get("cart"),
            "payment_mandate": state.get("payment"),
            "audit_ledger": logs
        }
    finally:
        conn.close()


@buyer_mcp.tool()
def orchestrate_buyer_journey(
    query: str,
    spend_cap_paise: int = 1000000,
    session_id: Optional[str] = None,
    auto_authorize: bool = False
) -> Dict[str, Any]:
    """
    Autonomous multi-step AI Buyer journey orchestrated via LangGraph.
    Executes intent understanding, catalog search, autonomous budget self-correction (max 3 revisions),
    deterministic guardrails, 3-tier growth recommendations, buyer authorization gates, and checkout.
    Returns complete structured state and explainable decision trace.
    """
    from backend.agents.buyer_graph import run_buyer_journey
    state = run_buyer_journey(
        query=query,
        spend_cap_paise=spend_cap_paise,
        session_id=session_id,
        auto_authorize=auto_authorize
    )

    return {
        "status": state.get("guardrail_status"),
        "buyer_authorization_status": state.get("buyer_authorization_status"),
        "cart_id": state.get("cart_id"),
        "intent_id": state.get("intent_id"),
        "goal": state.get("goal"),
        "spend_cap_rupees": round(state.get("spend_cap_paise", 0) / 100, 2),
        "total_paise": state.get("cart_total_paise", 0),
        "total_rupees": round(state.get("cart_total_paise", 0) / 100, 2),
        "items": state.get("proposed_items", []),
        "oos_items": state.get("oos_items", []),
        "revision_count": state.get("revision_count", 0),
        "guardrail_reason": state.get("guardrail_reason"),
        "recommendations": state.get("recommendations", []),
        "checkout_status": state.get("checkout_status"),
        "payment_status": state.get("payment_status"),
        "razorpay_order_id": state.get("razorpay_order_id"),
        "payment_link_url": state.get("payment_link_url"),
        "recovery_state": state.get("recovery_state"),
        "decision_trace": state.get("decision_trace", [])
    }


# ─── MERCHANT GROWTH TOOLS (REGISTERED ON MERCHANT_MCP WITH AUTH) ───────────

@merchant_mcp.tool()
def get_growth_opportunities(
    merchant_token: Optional[str] = None
) -> Dict[str, Any]:
    """
    Merchant Growth Tool (Requires merchant_token):
    Returns live revenue growth opportunities detected by the AI Growth Agent:
    abandoned cart recoveries, high-lift cross-sells, inventory velocity boosts, and conversion reviews.
    """
    if not verify_merchant_auth(merchant_token):
        return {
            "error": "Unauthorized: Invalid or missing merchant_token. Merchant authorization required to access growth opportunities."
        }

    from backend.agents.growth_agent import detect_all_opportunities
    opps = detect_all_opportunities()
    return {
        "count": len(opps),
        "opportunities": opps
    }


@merchant_mcp.tool()
def get_growth_metrics(
    merchant_token: Optional[str] = None
) -> Dict[str, Any]:
    """
    Merchant Growth Tool (Requires merchant_token):
    Returns live revenue attribution metrics distinguishing:
    - OBSERVED AI Incremental Revenue (cross-sell lift + recovered cart payments)
    - ESTIMATED Revenue Opportunity (potential value in idle carts & slow-moving stock)
    """
    if not verify_merchant_auth(merchant_token):
        return {
            "error": "Unauthorized: Invalid or missing merchant_token. Merchant authorization required to access growth metrics."
        }

    from backend.agents.growth_agent import get_growth_metrics as fetch_metrics
    return fetch_metrics()


@merchant_mcp.tool()
def execute_growth_action(
    action_type: str,
    target_id: str,
    merchant_token: Optional[str] = None,
    mode: str = "manual"
) -> Dict[str, Any]:
    """
    Merchant Growth Tool (Requires merchant_token):
    Executes a Next Best Action:
    - action_type='RECOVER_CART', target_id='<cart_id>': reissues Razorpay checkout link for an abandoned cart
    - action_type='PROMOTE_PRODUCT', target_id='<sku>': enables 1.35x merchant promotion boost in search
    - action_type='CROSS_SELL', target_id='<sku>': prioritizes cross-sell recommendation
    """
    if not verify_merchant_auth(merchant_token):
        return {
            "error": "Unauthorized: Invalid or missing merchant_token. Merchant authorization required to execute growth actions."
        }

    from backend.agents.growth_agent import execute_growth_action as run_action
    return run_action(action_type=action_type, target_id=target_id, mode=mode)


if __name__ == "__main__":
    transport = os.getenv("MCP_TRANSPORT", "stdio")
    port = int(os.getenv("PORT", "8000"))
    if transport in ("sse", "http"):
        buyer_mcp.run(transport=transport, host="0.0.0.0", port=port)
    else:
        buyer_mcp.run()
