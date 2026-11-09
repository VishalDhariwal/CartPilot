"""
Marketplace MCP & Universal Commerce Protocol (UCP) Discovery (Spec 16 §2.2, §4.3 & Track 3).
"""

from typing import Any, Dict
from fastapi.responses import PlainTextResponse
from cartpilot_common.mcp_server import buyer_mcp


def get_ucp_profile() -> Dict[str, Any]:
    """
    Universal Commerce Protocol (UCP) Discovery Profile.
    Publishes marketplace capabilities, guardrail boundaries, and remote MCP endpoint for AI buyers.
    """
    return {
        "ucp_version": "1.0",
        "merchant_name": "CartPilot Marketplace",
        "description": "Explainable Autonomous Commerce Engine with 3-Tier Recommendations & Guardrail Governance",
        "capabilities": {
            "catalog_search": True,
            "cart_mandate": True,
            "guardrail_validation": True,
            "upsell_engine": True,
            "checkout_razorpay_test": True,
            "refund_reversal": False,
            "audit_trail": True,
        },
        "mcp_endpoint": "/mcp",
        "transports": ["streamable-http", "sse"],
        "governance": {
            "spend_cap_enforced": True,
            "stock_verified": True,
            "autonomous_reversibility": True,
            "audit_trail_immutable": True,
        },
        "llms_txt_url": "/llms.txt",
    }


def get_llms_txt() -> PlainTextResponse:
    """
    Plain-text Agent Discovery file describing CartPilot capabilities and MCP entrypoint.
    """
    content = """# CartPilot — Agentic Commerce Server

CartPilot enables autonomous AI buyers to discover products, itemize carts within budget spend caps, receive grounded recommendations, and execute Razorpay test-mode transactions with complete explainability.

## MCP Server Endpoint (Public Buyer Tools)
- Remote MCP Endpoint: /mcp (Streamable HTTP & SSE)
- Transport: streamable-http

## Available MCP Buyer Tools:
- search_catalog(query, category, max_price_paise): Discover in-stock catalog products.
- get_product(sku): Fetch full product specs, pricing, and live inventory.
- propose_cart(intent_text, spend_cap_paise): Build a cart from natural language with strict spend cap & stock verification.
- get_upsell_suggestions(cart_id): Retrieve ranked 3-tier cross-sells (Data-Verified, Item2Vec, Live Scoped).
- add_item_to_cart(cart_id, sku, qty): Add items to cart with mandatory guardrail re-validation.
- checkout(cart_id): Generate real Razorpay test-mode order and checkout payment link.
- check_payment_status(cart_id): Poll live webhook-driven payment status.
- get_order_audit_trail(cart_id): Inspect full explainable mandate chain & audit ledger.

## Policy & Guardrail Guarantees:
Every cart is validated against buyer spend caps and live catalog inventory before payment links are created. All actions are logged to an append-only audit ledger.
"""
    return PlainTextResponse(content=content, media_type="text/plain")
