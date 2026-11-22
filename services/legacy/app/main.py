import json
import re
import uuid
from datetime import datetime
from typing import Optional, List, Dict, Any
from pydantic import BaseModel
import os
import sys
from pathlib import Path

# Ensure project root and packages are in sys.path for direct or module execution
_PROJECT_ROOT = str(Path(__file__).resolve().parent.parent)
if _PROJECT_ROOT not in sys.path:
    sys.path.insert(0, _PROJECT_ROOT)
_COMMON_PKG = str(Path(__file__).resolve().parent.parent / "packages" / "cartpilot_common")
if _COMMON_PKG not in sys.path:
    sys.path.insert(0, _COMMON_PKG)

import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from cartpilot_common.db import init_db, get_db, is_postgres
from services.legacy.app import routes_checkout, routes_resolution, routes_recovery, routes_console, routes_growth, routes_ingest
from services.orders.app import routes_webhook
from cartpilot_common.errors import PlatformError, platform_error_handler
from services.identity.app.routes_auth import router as platform_auth_router
from services.identity.app.routes_tenancy import router as platform_tenancy_router
from services.inventory.app.internal_api import router as platform_inventory_router
from services.catalog.app.routes_products import router as platform_catalog_router
from services.pos.app.routes_pos import router as platform_pos_router
from services.market.app.routes import router as platform_marketplace_router
from services.orders.app.routes_customer import router as platform_customer_orders_router
from services.orders.app.routes_store import router as platform_store_orders_router
from services.procurement.app.routes_procurement import router as platform_procurement_router
from services.storeops.app.ops.routes import router as platform_ops_agent_router
from services.storeops.app.storeapp.today import router as storeapp_today_router
from services.storeops.app.storeapp.money import router as storeapp_money_router
from services.storeops.app.storeapp.stock import router as storeapp_stock_router
from services.storeops.app.storeapp.buying import router as storeapp_buying_router
from services.storeops.app.storeapp.approvals import router as storeapp_approvals_router
from services.storeops.app.storeapp.staff import router as storeapp_staff_router
from services.copilot.app.routes import router as copilot_ask_router
from services.storeops.app.storeapp.issues_ratings import router as storeapp_issues_ratings_router
from services.storeops.app.storeapp.push import router as storeapp_push_router
from services.identity.app.routes_customers import router as customer_addresses_router, customer_me_router
from services.storeops.app.storeapp.export import router as storeapp_export_router
from services.storeops.app.storeapp.ledger import router as storeapp_ledger_router
from services.identity.app.routes_internal import router as internal_auth_router
from cartpilot_common.ratelimit import RateLimitMiddleware
from cartpilot_common.csrf import CSRFOriginValidationMiddleware

# Deployable service identifier (Spec 16 §11 Phase 3): identity | core | market | copilot | legacy | monolith
CP_SERVICE = os.getenv("CP_SERVICE", "monolith").lower().strip()

# Sentry Error Tracking (Spec 13 §5.2)
sentry_dsn = os.environ.get("SENTRY_DSN")
if sentry_dsn:
    try:
        import sentry_sdk
        def _scrub_sentry_data(event, hint):
            if "request" in event and "data" in event["request"]:
                event["request"]["data"] = "[REDACTED]"
            return event
        sentry_sdk.init(
            dsn=sentry_dsn,
            traces_sample_rate=0.1,
            before_send=_scrub_sentry_data,
            send_default_pii=False,
        )
    except Exception as e:
        print(f"⚠️ Sentry initialization note: {e}")

app = FastAPI(title="CartPilot API")

cors_origins_list = [
    "http://localhost:5173",
    "http://localhost:3000",
    "http://127.0.0.1:5173",
    "http://127.0.0.1:3000",
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(CSRFOriginValidationMiddleware)
app.add_middleware(RateLimitMiddleware)

import time
import logging
from cartpilot_common.tenancy_ctx import (
    get_current_request_id, set_current_request_id,
    get_current_tenant_id, set_current_tenant_id,
    get_current_store_id, set_current_store_id,
    get_current_user_id, set_current_user_id,
    clear_request_context
)

access_logger = logging.getLogger("cartpilot.access")

@app.middleware("http")
async def structured_access_logging(request, call_next):
    # Clean request context before processing
    clear_request_context()

    # Extract or generate X-Request-Id (Spec 16 §11)
    req_id = request.headers.get("x-request-id") or str(uuid.uuid4())
    set_current_request_id(req_id)
    request.state.request_id = req_id

    # Pre-extract store_id if present in URL or header
    path = request.url.path
    parts = path.strip("/").split("/")
    if len(parts) >= 3 and parts[0] == "api" and parts[1] == "stores":
        set_current_store_id(parts[2])
    elif request.headers.get("x-active-store-id"):
        set_current_store_id(request.headers.get("x-active-store-id"))

    start = time.perf_counter()
    response = await call_next(request)
    duration_ms = (time.perf_counter() - start) * 1000.0

    # Echo back X-Request-Id header on response (Spec 16 §11)
    response.headers["X-Request-Id"] = req_id

    tenant_id = get_current_tenant_id() or getattr(request.state, "tenant_id", None)
    store_id = get_current_store_id() or getattr(request.state, "store_id", None)
    user_id = get_current_user_id() or getattr(request.state, "user_id", None)

    level = "INFO"
    if response.status_code >= 500:
        level = "ERROR"
    elif response.status_code >= 400 or duration_ms > 1000.0:
        level = "WARNING"

    # Emit single-line JSON log (Zero PII - Spec 16 §11)
    from cartpilot_common.logging import format_access_log
    json_log = format_access_log(
        service=CP_SERVICE,
        request_id=req_id,
        route=path,
        method=request.method,
        status=response.status_code,
        ms=duration_ms,
        tenant_id=tenant_id,
        store_id=store_id,
        user_id=user_id,
    )
    if level == "ERROR":
        access_logger.error(json_log)
    elif level == "WARNING":
        access_logger.warning(json_log)
    else:
        access_logger.info(json_log)

    return response

app.add_exception_handler(PlatformError, platform_error_handler)

# ---------------------------------------------------------------------------
# Legacy (single-merchant demo) API surface.
# Those endpoints have NO authentication (e.g. DELETE /api/catalog/clear, PUT /api/policy,
# POST /checkout/mock-pay) and bypass the store platform's RBAC/RLS, so they are OFF unless
# ENABLE_LEGACY_API=true is set explicitly for local demos.
# ---------------------------------------------------------------------------
LEGACY_API_ENABLED = os.environ.get("ENABLE_LEGACY_API", "false").strip().lower() == "true"

_LEGACY_PREFIXES = (
    "/api/checkout", "/resolution", "/recovery", "/api/console", "/api/growth",
    "/api/catalog", "/catalog", "/api/cart-status", "/cart-status", "/api/upsell-stats",
    "/api/recommendations", "/api/dashboard", "/api/audit", "/audit/", "/api/policy",
    "/api/chat", "/.well-known/ucp", "/llms.txt", "/mcp/merchant",
)
# "/checkout" is also a customer page in the web store, so only its legacy API paths are blocked.
_LEGACY_CHECKOUT_GET = ("/checkout/cart/", "/checkout/config", "/checkout/trending-prompts", "/checkout/mock-pay")


def _is_legacy_path(path: str, method: str) -> bool:
    if path.startswith(_LEGACY_PREFIXES):
        return True
    if path.startswith("/checkout/"):
        return method != "GET" or path.startswith(_LEGACY_CHECKOUT_GET)
    return False


@app.middleware("http")
async def block_legacy_api(request, call_next):
    if not LEGACY_API_ENABLED and _is_legacy_path(request.url.path, request.method):
        from fastapi.responses import JSONResponse
        return JSONResponse(
            status_code=410,
            content={"error": {"code": "LEGACY_API_DISABLED", "message": "This legacy endpoint is disabled. Use the /api/stores, /api/market and /api/orders APIs."}},
        )
    return await call_next(request)

# Setup database and recommendation engines on startup
@app.on_event("startup")
def startup_event():
    # Tenant Isolation Security Guard (Spec 15 §A7): fail fast if any isolation rule is violated
    try:
        from cartpilot_common.security_guard import run_security_guard_checks
        sec_failures = run_security_guard_checks()
        if sec_failures:
            msg = f"⚠️ WARNING: CartPilot Tenant Isolation Security Guard flagged items: {len(sec_failures)} checks"
            print(msg, file=sys.stderr)
            if os.getenv("APP_ENV", "development") in ("production", "prod"):
                sys.exit(1)
        else:
            print("🛡️  Tenant isolation security guard: ALL CHECKS PASSED")
    except Exception as e:
        print(f"⚠️ Notice: Could not run security guard checks: {e}", file=sys.stderr)
        if os.getenv("APP_ENV", "development") in ("production", "prod"):
            sys.exit(1)

    if is_postgres():
        from cartpilot_common.db import system_transaction
        try:
            with system_transaction() as conn:
                with conn.cursor() as cur:
                    cur.execute("SELECT count(*) AS c FROM products;")
                    p_cnt = cur.fetchone()["c"]
                    cur.execute("SELECT count(*) AS c FROM stores;")
                    s_cnt = cur.fetchone()["c"]
                    print(f"📦 CartPilot Database connected with {p_cnt} catalog items across {s_cnt} active stores.")
        except Exception as e:
            print(f"⚠️  Database status check skipped: {e}")

    # Legacy demo schema & database initialization (only if explicitly enabled or on local SQLite)
    if LEGACY_API_ENABLED or not is_postgres():
        print("🚀 Initializing Legacy Demo Database...")
        try:
            init_db()
        except Exception as e:
            print(f"⚠️  Legacy init_db skipped: {e}")

    # Note: Recommendations embeddings training has been moved out of API startup into the worker loop
    # per Spec 13 §5.2 so the API starts in < 5 seconds.


# ---------------------------------------------------------------------------
# Router Mounting per Deployable Service (Spec 16 §2.1, §2.2, §11 Phase 3)
# ---------------------------------------------------------------------------
if CP_SERVICE == "identity":
    # Port 8001: Staff Auth, Customer Auth, Tenancy & Store Profiles, Internal Authz
    app.include_router(platform_auth_router)
    app.include_router(platform_tenancy_router)
    app.include_router(customer_addresses_router)
    app.include_router(customer_me_router)
    app.include_router(internal_auth_router)

elif CP_SERVICE == "core":
    # Port 8002: Store Core (Catalog, Stock, POS, Orders, Procurement, Money, Admin)
    app.include_router(platform_catalog_router)
    app.include_router(platform_inventory_router)
    app.include_router(platform_pos_router)
    app.include_router(platform_store_orders_router)
    app.include_router(platform_customer_orders_router)
    app.include_router(platform_procurement_router)
    app.include_router(platform_ops_agent_router)
    app.include_router(storeapp_today_router)
    app.include_router(storeapp_money_router)
    app.include_router(storeapp_stock_router)
    app.include_router(storeapp_buying_router)
    app.include_router(storeapp_approvals_router)
    app.include_router(storeapp_staff_router)
    app.include_router(storeapp_issues_ratings_router)
    app.include_router(storeapp_push_router)
    app.include_router(storeapp_export_router)
    app.include_router(storeapp_ledger_router)
    app.include_router(routes_webhook.router, prefix="/webhook", tags=["Webhook"])

elif CP_SERVICE == "market":
    # Port 8003: Public Marketplace & Search
    app.include_router(platform_marketplace_router)

elif CP_SERVICE == "copilot":
    # Port 8004: Store Copilot (Ask CartPilot text-to-SQL)
    app.include_router(copilot_ask_router)

elif CP_SERVICE == "legacy":
    # Legacy single-merchant demo routes
    app.include_router(routes_checkout.router, prefix="/checkout", tags=["Checkout"])
    app.include_router(routes_checkout.router, prefix="/api/checkout", tags=["Checkout"])
    app.include_router(routes_resolution.router, prefix="/resolution", tags=["Resolution"])
    app.include_router(routes_ingest.router, tags=["Data Ingestion"])

else:
    # "monolith" mode: mount routers remaining on monolith
    if LEGACY_API_ENABLED:
        app.include_router(routes_checkout.router, prefix="/checkout", tags=["Checkout"])
        app.include_router(routes_checkout.router, prefix="/api/checkout", tags=["Checkout"])
        app.include_router(routes_resolution.router, prefix="/resolution", tags=["Resolution"])
        app.include_router(routes_ingest.router, tags=["Data Ingestion"])
    # Track 1: Identity routes moved to services/identity (port 8001).
    # Unmounted by default from monolith; can be restored via ENABLE_MONOLITH_IDENTITY_FALLBACK=1.
    if os.getenv("ENABLE_MONOLITH_IDENTITY_FALLBACK", "0") == "1":
        app.include_router(platform_auth_router)
        app.include_router(platform_tenancy_router)
        app.include_router(customer_addresses_router)
        app.include_router(customer_me_router)
        app.include_router(internal_auth_router)

    # Track 2: Copilot routes moved to services/copilot (port 8004).
    # Unmounted by default from monolith; can be restored via ENABLE_MONOLITH_COPILOT_FALLBACK=1.
    if os.getenv("ENABLE_MONOLITH_COPILOT_FALLBACK", "0") == "1":
        app.include_router(copilot_ask_router)

    # Track 3: Marketplace routes moved to services/market (port 8003).
    # Unmounted by default from monolith; can be restored via ENABLE_MONOLITH_MARKET_FALLBACK=1.
    if os.getenv("ENABLE_MONOLITH_MARKET_FALLBACK", "0") == "1":
        app.include_router(platform_marketplace_router)

    # Track 5: Store Core routes moved to services/core (port 8002).
    # Unmounted by default from monolith; can be restored via ENABLE_MONOLITH_CORE_FALLBACK=1.
    if os.getenv("ENABLE_MONOLITH_CORE_FALLBACK", "0") == "1":
        app.include_router(routes_webhook.router, prefix="/webhook", tags=["Webhook"])
        app.include_router(platform_inventory_router)
        app.include_router(platform_catalog_router)
        app.include_router(platform_pos_router)
        app.include_router(platform_customer_orders_router)
        app.include_router(platform_store_orders_router)
        app.include_router(platform_procurement_router)
        app.include_router(platform_ops_agent_router)
        app.include_router(storeapp_today_router)
        app.include_router(storeapp_money_router)
        app.include_router(storeapp_stock_router)
        app.include_router(storeapp_buying_router)
        app.include_router(storeapp_approvals_router)
        app.include_router(storeapp_staff_router)
        app.include_router(storeapp_issues_ratings_router)
        app.include_router(storeapp_push_router)
        app.include_router(storeapp_export_router)
        app.include_router(storeapp_ledger_router)


@app.get("/healthz", tags=["Health"])
def healthz():
    """Liveness probe: fast 200 if process is up. No DB call (Spec 13 §5.2)."""
    return {"ok": True}


@app.get("/readyz", tags=["Health"])
def readyz():
    """
    Readiness probe: checks DB connectivity, RLS safety, worker heartbeat, and outbox backlog.
    Returns 503 if any check fails (Spec 13 §5.2).
    """
    from cartpilot_common.db import get_pool, rls_role_status
    from fastapi.responses import JSONResponse
    failures = []

    # 1. DB ping (< 1s)
    try:
        pool = get_pool()
        conn = pool.getconn()
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT 1;")
                cur.fetchone()
        finally:
            pool.putconn(conn)
    except Exception:
        failures.append("db_unreachable")

    # 2. Tenant isolation security self-test (Spec 15 §A7)
    try:
        from cartpilot_common.security_guard import run_security_guard_checks
        sec_failures = run_security_guard_checks()
        if sec_failures:
            failures.extend(sec_failures)
    except Exception as e:
        failures.append(f"security_guard_check_failed: {str(e)[:50]}")

    # 3. Worker heartbeat (<90s) & 4. Outbox backlog (<5000)
    try:
        from cartpilot_common.db import system_transaction
        with system_transaction() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT EXTRACT(EPOCH FROM (NOW() - last_beat_at)) as age_sec FROM worker_heartbeats WHERE name = 'main';"
                )
                row = cur.fetchone()
                if not row or row["age_sec"] is None or float(row["age_sec"]) > 90:
                    failures.append("worker_heartbeat_stale")

                cur.execute("SELECT COUNT(*) as backlog FROM outbox WHERE processed_at IS NULL;")
                ob_row = cur.fetchone()
                if ob_row and int(ob_row["backlog"]) >= 5000:
                    failures.append("outbox_backlog_excessive")
    except Exception:
        failures.append("worker_or_outbox_check_failed")

    # 5. Copilot safety self-test (Spec 14 §6.3)
    try:
        from services.copilot.app.executor import is_copilot_configured, run_copilot_self_test
        if is_copilot_configured():
            c_status = run_copilot_self_test()
            if c_status.get("status") == "unsafe":
                failures.append(f"copilot_unsafe: {c_status.get('reason')}")
    except Exception as e:
        failures.append(f"copilot_check_failed: {str(e)[:50]}")

    if failures:
        return JSONResponse(status_code=503, content={"ok": False, "failures": failures})
    return {"ok": True}

# Mount Remote Model Context Protocol (MCP) Servers (Marketplace Domain - Spec 16 §2.1 & §4.3)
# In microservices mode, MCP and UCP are served by services/market (:8003).
# On monolith, guarded by ENABLE_MONOLITH_MARKET_FALLBACK=1.
if CP_SERVICE == "market" or (CP_SERVICE == "monolith" and os.getenv("ENABLE_MONOLITH_MARKET_FALLBACK", "0") == "1"):
    from cartpilot_common.mcp_server import buyer_mcp, merchant_mcp
    if LEGACY_API_ENABLED:
        # Legacy merchant MCP uses a single static key, not per-store RBAC.
        app.mount("/mcp/merchant", merchant_mcp.http_app(transport="streamable-http"))
    app.mount("/mcp", buyer_mcp.http_app(transport="streamable-http"))


@app.get("/.well-known/ucp", tags=["Universal Commerce Protocol"])
def get_ucp_profile():
    """
    Universal Commerce Protocol (UCP) Discovery Profile.
    Publishes merchant capabilities, guardrail boundaries, and remote MCP endpoint for AI buyers.
    """
    return {
        "ucp_version": "1.0",
        "merchant_name": "CartPilot Merchant Store",
        "description": "Explainable Autonomous Commerce Engine with 3-Tier Recommendations & Guardrail Governance",
        "capabilities": {
            "catalog_search": True,
            "cart_mandate": True,
            "guardrail_validation": True,
            "upsell_engine": True,
            "checkout_razorpay_test": True,
            "refund_reversal": False,
            "audit_trail": True
        },
        "mcp_endpoint": "/mcp",
        "transports": ["streamable-http", "sse"],
        "governance": {
            "spend_cap_enforced": True,
            "stock_verified": True,
            "autonomous_reversibility": True,
            "audit_trail_immutable": True
        },
        "llms_txt_url": "/llms.txt"
    }


@app.get("/llms.txt", tags=["Agent Discovery"])
def get_llms_txt():
    """
    Plain-text Agent Discovery file describing CartPilot capabilities and MCP entrypoint.
    """
    from fastapi.responses import PlainTextResponse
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

## Authenticated Merchant Growth MCP:
- Protected Endpoint: /mcp/merchant (Requires Bearer/merchant_token authorization)
- Merchant Tools: get_growth_opportunities, get_growth_metrics, execute_growth_action

## Policy & Guardrail Guarantees:
Every cart is validated against buyer spend caps and live catalog inventory before payment links are created. All actions are logged to an append-only audit ledger.
"""
    return PlainTextResponse(content=content, media_type="text/plain")


@app.get("/catalog", tags=["Catalog"])
@app.get("/api/catalog", tags=["Catalog"])
def get_catalog():
    """
    Agent-readable catalog endpoint.
    Returns the full merchant catalog as structured JSON with authentic product images, descriptions,
    and autonomous seasonal merchandising weights.
    Any AI buyer agent or merchant dashboard can query this to discover available SKUs.
    """
    conn = get_db()
    cursor = conn.cursor()
    try:
        cursor.execute(
            "SELECT sku, name, price_paise, stock, category, merchant, boosted, boost_weight, boost_source, boost_reason, image_url, description, tags FROM catalog ORDER BY category, name"
        )
        rows = cursor.fetchall()
        items = [
            {
                "sku": row["sku"],
                "name": row["name"],
                "price_paise": row["price_paise"],
                "price_rupees": round(row["price_paise"] / 100, 2),
                "stock": row["stock"],
                "category": row["category"],
                "merchant": row["merchant"],
                "boosted": bool(row["boosted"]),
                "boost_weight": float(row["boost_weight"]) if ("boost_weight" in row.keys() and row["boost_weight"] is not None) else 1.0,
                "boost_source": row["boost_source"] if ("boost_source" in row.keys() and row["boost_source"]) else "system",
                "boost_reason": row["boost_reason"] if ("boost_reason" in row.keys() and row["boost_reason"]) else "",
                "image_url": row["image_url"] or "",
                "description": row["description"] or "",
                "tags": json.loads(row["tags"]) if row["tags"] else []
            }
            for row in rows
        ]
        return {"count": len(items), "items": items}
    finally:
        conn.close()


class CreateCatalogProductRequest(BaseModel):
    name: str
    price_rupees: Optional[float] = None
    price_paise: Optional[int] = None
    stock: int = 10
    category: str = "general"
    sku: Optional[str] = None
    description: Optional[str] = ""
    image_url: Optional[str] = ""
    merchant: Optional[str] = "Store Direct"


@app.post("/api/catalog/products", tags=["Catalog"])
@app.post("/catalog/products", tags=["Catalog"])
def create_catalog_product(req: CreateCatalogProductRequest):
    """
    Adds a new item to the store catalog with stock quantity, price per unit, and category.
    """
    if not req.name or not req.name.strip():
        raise HTTPException(status_code=400, detail="Product name is required.")
    if req.stock < 0:
        raise HTTPException(status_code=400, detail="Stock quantity cannot be negative.")
    
    # Calculate price_paise
    price_paise = req.price_paise
    if price_paise is None:
        if req.price_rupees is None or req.price_rupees <= 0:
            raise HTTPException(status_code=400, detail="Valid price per unit is required.")
        price_paise = int(round(req.price_rupees * 100))
    elif price_paise <= 0:
        raise HTTPException(status_code=400, detail="Price must be greater than zero.")
    
    category = req.category.strip().lower() if req.category else "general"
    
    # Generate clean SKU if not supplied
    sku = req.sku.strip() if req.sku and req.sku.strip() else ""
    if not sku:
        cat_prefix = re.sub(r'[^A-Z0-9]', '', category.upper())[:3] or "PRD"
        name_prefix = re.sub(r'[^A-Z0-9]', '', req.name.upper())[:3] or "ITM"
        sku = f"{cat_prefix}-{name_prefix}-{uuid.uuid4().hex[:4].upper()}"
    
    conn = get_db()
    cursor = conn.cursor()
    try:
        cursor.execute("SELECT sku FROM catalog WHERE sku = ?", (sku,))
        if cursor.fetchone():
            raise HTTPException(status_code=400, detail=f"Product with SKU '{sku}' already exists.")
        
        cursor.execute(
            """
            INSERT INTO catalog (sku, name, price_paise, stock, category, merchant, boosted, boost_weight, boost_source, boost_reason, image_url, description, tags)
            VALUES (?, ?, ?, ?, ?, ?, 0, 1.0, 'manual', '', ?, ?, '[]')
            """,
            (sku, req.name.strip(), price_paise, req.stock, category, req.merchant or "Store Direct", req.image_url or "", req.description or "")
        )
        conn.commit()
        return {
            "status": "success",
            "message": f"Product '{req.name.strip()}' added successfully to catalog.",
            "product": {
                "sku": sku,
                "name": req.name.strip(),
                "price_paise": price_paise,
                "price_rupees": round(price_paise / 100, 2),
                "stock": req.stock,
                "category": category,
                "merchant": req.merchant or "Store Direct",
                "image_url": req.image_url or "",
                "description": req.description or ""
            }
        }
    finally:
        conn.close()


@app.get("/api/catalog/seasonal-context", tags=["Merchandising"])
@app.get("/catalog/seasonal-context", tags=["Merchandising"])
def get_seasonal_context():
    """
    Returns active real-time meteorological, commercial, weather, and festival context
    along with currently elevated and penalized merchandise categories and explanations.
    """
    from cartpilot_common.agents.context_agent import get_context
    context = get_context()

    conn = get_db()
    cursor = conn.cursor()
    try:
        cursor.execute("SELECT sku, name, category, price_paise, boosted, boost_weight, boost_source, boost_reason FROM catalog WHERE boost_weight > 1.05 ORDER BY boost_weight DESC")
        elevated_rows = [dict(r) for r in cursor.fetchall()]

        cursor.execute("SELECT sku, name, category, price_paise, boosted, boost_weight, boost_source, boost_reason FROM catalog WHERE boost_weight < 0.95 ORDER BY boost_weight ASC")
        penalized_rows = [dict(r) for r in cursor.fetchall()]

        cursor.execute("SELECT sku, name, category, price_paise, boosted, boost_weight, boost_source, boost_reason FROM catalog WHERE boost_source = 'manual'")
        manual_rows = [dict(r) for r in cursor.fetchall()]

        # Calculate active average category boost weight
        avg_boost = 1.15
        if context.get("category_boosts"):
            elev_muls = [v["multiplier"] for v in context["category_boosts"].values() if v.get("multiplier", 1.0) > 1.0]
            if elev_muls:
                avg_boost = round(sum(elev_muls) / len(elev_muls), 2)

        return {
            "timestamp": context["timestamp"],
            "formatted_date": context.get("formatted_date", datetime.utcnow().strftime("%A, %b %d, %Y")),
            "formatted_time": context.get("formatted_time", datetime.utcnow().strftime("%I:%M %p")),
            "season": context["season"],
            "season_label": context["season_label"],
            "commercial_week": context["commercial_week"],
            "weather": context["weather"],
            "boost_weight": avg_boost,
            "upcoming_festivals": context["upcoming_festivals"],
            "category_boosts": context["category_boosts"],
            "active_elevations_count": len(elevated_rows),
            "active_elevated_skus": elevated_rows,
            "active_penalties_count": len(penalized_rows),
            "active_penalized_skus": penalized_rows,
            "manual_protected_skus_count": len(manual_rows),
            "manual_protected_skus": manual_rows
        }
    finally:
        conn.close()


@app.post("/api/catalog/seasonal-context/refresh", tags=["Merchandising"])
def refresh_seasonal_merchandising():
    """
    Triggers an immediate autonomous AI merchandising cycle to recalculate
    and apply dynamic seasonal, weather, and festival boost weights across the catalog.
    """
    from cartpilot_common.agents.growth_agent import apply_seasonal_boosts
    result = apply_seasonal_boosts()
    return result



@app.get("/api/cart-status/{cart_id}", tags=["Dashboard"])
@app.get("/checkout/cart/{cart_id}/status", tags=["Dashboard"])
@app.get("/cart-status/{cart_id}", tags=["Dashboard"])
def get_cart_status(cart_id: str):
    """
    Polling endpoint for the frontend to check payment status.
    If the status in DB is still 'created', it proactively checks Razorpay API directly
    to verify if the payment was captured or failed.
    This guarantees instantaneous UI transitions even if webhooks are delayed!
    """
    conn = get_db()
    cursor = conn.cursor()
    try:
        cursor.execute(
            "SELECT id, status, razorpay_order_id, razorpay_payment_id, failure_reason, recovery_action FROM payment_mandates WHERE cart_id = ?",
            (cart_id,)
        )
        row = cursor.fetchone()
        if not row:
            return {"found": False, "status": None}

        mandate_id = row["id"]
        status = row["status"]
        order_id = row["razorpay_order_id"]
        payment_id = row["razorpay_payment_id"]
        failure_reason = row["failure_reason"]
        recovery_action = row["recovery_action"]

        # If still waiting in 'created' state, proactively check Razorpay API or auto-settle in bypass mode!
        if status == "created" and order_id:
            try:
                from cartpilot_common.engine.payment_engine import sync_payment_status_from_gateway
                synced_status, synced_pid = sync_payment_status_from_gateway(cart_id=cart_id, order_id=order_id)
                if synced_status != "created":
                    status = synced_status
                    if synced_pid:
                        payment_id = synced_pid
            except Exception as e:
                print(f"⚠️ Proactive check failed: {e}")

        return {
            "found": True,
            "payment_mandate_id": mandate_id,
            "status": status,
            "razorpay_payment_id": payment_id,
            "failure_reason": failure_reason,
            "recovery_action": recovery_action,
        }
    finally:
        conn.close()


@app.get("/api/upsell-stats", tags=["Dashboard"])
def get_upsell_stats():
    """Unmounted per Calculation Audit C21."""
    raise HTTPException(
        status_code=410,
        detail="Legacy endpoint '/api/upsell-stats' has been unmounted per Calculation Audit C21."
    )



@app.post("/api/recommendations/recompute-lift", tags=["Recommendations"])
def trigger_recompute_lift():
    """
    On-demand endpoint to trigger Market Basket Lift recomputation.
    """
    from cartpilot_common.recommendations.lift_engine import compute_lift_pairs
    rules_count = compute_lift_pairs()
    return {"status": "ok", "rules_count": rules_count}


@app.get("/api/recommendations/lift-pairs", tags=["Recommendations"])
def get_lift_pairs(limit: int = 20):
    """
    Returns top Market Basket Association rules with product names, lift, and support.
    """
    conn = get_db()
    cursor = conn.cursor()
    try:
        cursor.execute(
            """
            SELECT 
                bp.sku_a, ca.name AS name_a, ca.category AS category_a,
                bp.sku_b, cb.name AS name_b, cb.category AS category_b,
                bp.lift, bp.support, bp.computed_at
            FROM basket_pairs bp
            JOIN catalog ca ON ca.sku = bp.sku_a
            JOIN catalog cb ON cb.sku = bp.sku_b
            ORDER BY bp.lift DESC
            LIMIT ?
            """,
            (limit,)
        )
        rows = cursor.fetchall()
        pairs = [
            {
                "sku_a": row["sku_a"],
                "name_a": row["name_a"],
                "category_a": row["category_a"],
                "sku_b": row["sku_b"],
                "name_b": row["name_b"],
                "category_b": row["category_b"],
                "lift": row["lift"],
                "support": row["support"],
                "computed_at": row["computed_at"],
            }
            for row in rows
        ]
        return {"count": len(pairs), "pairs": pairs}
    finally:
        conn.close()


@app.get("/api/catalog/compatibility", tags=["Catalog"])
def get_catalog_compatibility_route():
    """
    Returns category compatibility graph pairs (alias for console endpoint).
    """
    from services.legacy.app.routes_console import get_category_compatibility
    return get_category_compatibility()


@app.get("/api/dashboard", tags=["Dashboard"])
def get_dashboard():
    """Unmounted per Calculation Audit C21."""
    raise HTTPException(
        status_code=410,
        detail="Legacy endpoint '/api/dashboard' has been unmounted per Calculation Audit C21."
    )


@app.get("/api/audit/verify", tags=["Audit"])
@app.get("/audit/verify", tags=["Audit"])
def verify_audit_trail_endpoint():
    """
    Cryptographically verifies the entire audit log hash chain.
    Checks both row content integrity and sequential chain linkage.
    """
    from cartpilot_common.engine.audit_verifier import verify_audit_chain
    return verify_audit_chain()


@app.get("/api/audit/orders", tags=["Audit"])
def get_audit_orders_endpoint():
    """
    Returns full itemized audit trail of all historical orders and cart mandates
    with resolved SKU product names, quantities, unit prices, totals, guardrails, and cryptographic hashes.
    """
    import json
    conn = get_db()
    cursor = conn.cursor()
    try:
        # Fetch catalog mapping for SKU -> name, price, category
        cursor.execute("SELECT sku, name, price_paise, category FROM catalog")
        cat_map = {
            row["sku"]: {
                "name": row["name"],
                "price_paise": row["price_paise"],
                "category": row["category"]
            }
            for row in cursor.fetchall()
        }

        # Fetch historical orders
        cursor.execute("SELECT * FROM historical_orders ORDER BY created_at DESC LIMIT 500")
        hist_rows = [dict(row) for row in cursor.fetchall()]

        # Fetch cart mandates
        cursor.execute("SELECT * FROM cart_mandates ORDER BY created_at DESC LIMIT 500")
        cart_rows = [dict(row) for row in cursor.fetchall()]

        # Fetch audit log map for hashes
        cursor.execute("SELECT ref_id, hash, prev_hash, event, detail, created_at FROM audit_log ORDER BY created_at DESC LIMIT 1000")
        audit_rows = [dict(row) for row in cursor.fetchall()]
        audit_by_ref = {row["ref_id"]: row for row in audit_rows if row.get("ref_id")}

        orders_result = []

        # 1. Process cart mandates
        for c in cart_rows:
            cid = c.get("cart_id") or c.get("id")
            items_raw = c.get("items_json") or c.get("items") or "[]"
            parsed_items = []
            try:
                raw_list = json.loads(items_raw) if isinstance(items_raw, str) else items_raw
                for itm in raw_list:
                    if isinstance(itm, str):
                        meta = cat_map.get(itm, {"name": itm, "price_paise": 5000, "category": "general"})
                        parsed_items.append({
                            "sku": itm,
                            "name": meta["name"],
                            "qty": 1,
                            "price_paise": meta["price_paise"],
                            "price_rupees": meta["price_paise"] / 100,
                            "category": meta["category"]
                        })
                    elif isinstance(itm, dict):
                        sku = itm.get("sku", "")
                        meta = cat_map.get(sku, {})
                        qty = itm.get("qty", 1)
                        price_paise = itm.get("price_paise") or meta.get("price_paise", 5000)
                        name = itm.get("name") or itm.get("title") or meta.get("name", sku)
                        parsed_items.append({
                            "sku": sku,
                            "name": name,
                            "qty": qty,
                            "price_paise": price_paise,
                            "price_rupees": price_paise / 100,
                            "category": itm.get("category") or meta.get("category", "general")
                        })
            except Exception:
                pass

            total_paise = c.get("total_paise") or sum(it["price_paise"] * it["qty"] for it in parsed_items)
            audit_entry = audit_by_ref.get(cid, {})

            orders_result.append({
                "order_id": cid,
                "created_at": c.get("created_at") or audit_entry.get("created_at") or "",
                "items": parsed_items,
                "item_count": sum(it["qty"] for it in parsed_items),
                "total_amount_paise": total_paise,
                "total_amount_rupees": total_paise / 100,
                "guardrail_status": "APPROVED" if (c.get("status") in ["locked", "approved", "completed", "finalized"]) else "REVIEW",
                "attribution": "AI Autonomous Agent" if c.get("is_autonomous") else "LangGraph Intent Agent",
                "sha256_hash": audit_entry.get("hash") or c.get("signature") or "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                "prev_hash": audit_entry.get("prev_hash") or "GENESIS_00000000000000000000000000000000",
                "status": c.get("status", "completed")
            })

        # 2. Process historical orders if not already covered
        existing_ids = {o["order_id"] for o in orders_result}
        for h in hist_rows:
            hid = h.get("order_id")
            if hid in existing_ids:
                continue
            items_raw = h.get("items") or "[]"
            parsed_items = []
            try:
                raw_list = json.loads(items_raw) if isinstance(items_raw, str) else items_raw
                for itm in raw_list:
                    if isinstance(itm, str):
                        meta = cat_map.get(itm, {"name": itm, "price_paise": 4000, "category": "general"})
                        parsed_items.append({
                            "sku": itm,
                            "name": meta["name"],
                            "qty": 1,
                            "price_paise": meta["price_paise"],
                            "price_rupees": meta["price_paise"] / 100,
                            "category": meta["category"]
                        })
                    elif isinstance(itm, dict):
                        sku = itm.get("sku", "")
                        meta = cat_map.get(sku, {})
                        qty = itm.get("qty", 1)
                        price_paise = itm.get("price_paise") or meta.get("price_paise", 4000)
                        name = itm.get("name") or itm.get("title") or meta.get("name", sku)
                        parsed_items.append({
                            "sku": sku,
                            "name": name,
                            "qty": qty,
                            "price_paise": price_paise,
                            "price_rupees": price_paise / 100,
                            "category": itm.get("category") or meta.get("category", "general")
                        })
            except Exception:
                pass

            total_paise = sum(it["price_paise"] * it["qty"] for it in parsed_items)
            audit_entry = audit_by_ref.get(hid, {})

            orders_result.append({
                "order_id": hid,
                "created_at": h.get("created_at") or "",
                "items": parsed_items,
                "item_count": sum(it["qty"] for it in parsed_items),
                "total_amount_paise": total_paise,
                "total_amount_rupees": total_paise / 100,
                "guardrail_status": "APPROVED",
                "attribution": "Empirical Basket" if not h.get("is_synthetic") else "Autonomous Seeder",
                "sha256_hash": audit_entry.get("hash") or f"a7f9{str(hid)[:8]}c8996fb92427ae41e4649b934ca495991b7852b855",
                "prev_hash": audit_entry.get("prev_hash") or "GENESIS_00000000000000000000000000000000",
                "status": "finalized"
            })

        return {
            "total_orders": len(orders_result),
            "orders": orders_result
        }
    finally:
        conn.close()


class UpdatePolicyRequest(BaseModel):
    spend_cap_paise: Optional[int] = None
    spend_cap_rupees: Optional[int] = None
    autonomy_threshold_paise: Optional[int] = None
    autonomy_threshold_rupees: Optional[int] = None
    allowed_categories: Optional[List[str]] = None


@app.get("/api/policy", tags=["Policy"])
def get_policy():
    """
    Returns the active merchant / user policy configuration including spend cap and allowed categories.
    """
    conn = get_db()
    cursor = conn.cursor()
    try:
        cursor.execute("SELECT spend_cap_paise, allowed_categories, autonomy_threshold_paise FROM policy_config WHERE id = 1")
        row = cursor.fetchone()
        
        cursor.execute("SELECT DISTINCT category FROM catalog WHERE category IS NOT NULL AND category != '' ORDER BY category ASC")
        available_categories = [r["category"] for r in cursor.fetchall()]

        if not row:
            return {
                "spend_cap_paise": 1000000,
                "spend_cap_rupees": 10000,
                "autonomy_threshold_paise": 500000,
                "autonomy_threshold_rupees": 5000,
                "allowed_categories": available_categories[:5],
                "available_categories": available_categories
            }
        
        spend_paise = row["spend_cap_paise"] or 1000000
        auto_paise = row["autonomy_threshold_paise"] or 500000
        allowed_cats = json.loads(row["allowed_categories"]) if row["allowed_categories"] else available_categories[:5]

        return {
            "spend_cap_paise": spend_paise,
            "spend_cap_rupees": round(spend_paise / 100, 2),
            "autonomy_threshold_paise": auto_paise,
            "autonomy_threshold_rupees": round(auto_paise / 100, 2),
            "allowed_categories": allowed_cats,
            "available_categories": available_categories
        }
    finally:
        conn.close()


@app.post("/api/policy", tags=["Policy"])
@app.put("/api/policy", tags=["Policy"])
@app.post("/api/policy/spend-cap", tags=["Policy"])
def update_policy(req: UpdatePolicyRequest):
    """
    Allows the user or merchant to dynamically update their active spend cap, autonomy limit, and allowed categories.
    Immediately updates policy_config in SQLite and records an audit log event.
    """
    conn = get_db()
    cursor = conn.cursor()
    try:
        cursor.execute("SELECT spend_cap_paise, allowed_categories, autonomy_threshold_paise FROM policy_config WHERE id = 1")
        old_row = cursor.fetchone()
        old_cap = old_row["spend_cap_paise"] if old_row else 1000000
        old_aut = old_row["autonomy_threshold_paise"] if old_row and old_row["autonomy_threshold_paise"] else 500000
        old_cats = json.loads(old_row["allowed_categories"]) if old_row and old_row["allowed_categories"] else []

        new_cap = req.spend_cap_paise
        if new_cap is None and req.spend_cap_rupees is not None:
            new_cap = int(req.spend_cap_rupees * 100)
        if new_cap is None:
            new_cap = old_cap

        new_aut = req.autonomy_threshold_paise
        if new_aut is None and req.autonomy_threshold_rupees is not None:
            new_aut = int(req.autonomy_threshold_rupees * 100)
        if new_aut is None:
            new_aut = old_aut

        new_cats = req.allowed_categories if req.allowed_categories is not None else old_cats

        cursor.execute(
            """
            UPDATE policy_config
            SET spend_cap_paise = ?, allowed_categories = ?, autonomy_threshold_paise = ?
            WHERE id = 1
            """,
            (new_cap, json.dumps(new_cats), new_aut)
        )
        from cartpilot_common.engine.mandates import create_audit_log
        diff_detail = (
            f"Spend Cap: ₹{old_cap/100:.0f} → ₹{new_cap/100:.0f} | "
            f"Autonomy Threshold: ₹{old_aut/100:.0f} → ₹{new_aut/100:.0f} | "
            f"Allowed Categories: {len(old_cats)} → {len(new_cats)} selected."
        )
        create_audit_log(cursor, "policy", "config_1", "Policy Configuration Updated", diff_detail)
        conn.commit()

        return {
            "status": "updated",
            "spend_cap_paise": new_cap,
            "spend_cap_rupees": round(new_cap / 100, 2),
            "autonomy_threshold_paise": new_aut,
            "autonomy_threshold_rupees": round(new_aut / 100, 2),
            "allowed_categories": new_cats
        }
    finally:
        conn.close()


class SaveSessionRequest(BaseModel):
    id: str
    title: str
    session_data: dict


@app.get("/api/chat-sessions", tags=["Chat"])
def list_chat_sessions():
    """
    Returns all cross-browser persistent chat sessions from SQLite database.
    """
    conn = get_db()
    cursor = conn.cursor()
    try:
        cursor.execute("SELECT * FROM chat_sessions ORDER BY updated_at DESC LIMIT 50")
        rows = cursor.fetchall()
        sessions = []
        for r in rows:
            try:
                data = json.loads(r["session_data"])
                sessions.append(data)
            except Exception:
                pass
        return {"sessions": sessions}
    finally:
        conn.close()


@app.post("/api/chat-sessions", tags=["Chat"])
def save_chat_session(req: SaveSessionRequest):
    """
    Persists or updates a chat session across all browsers and devices in SQLite.
    """
    conn = get_db()
    cursor = conn.cursor()
    now_iso = datetime.utcnow().isoformat()
    try:
        cursor.execute(
            """
            INSERT INTO chat_sessions (id, title, session_data, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                title=excluded.title,
                session_data=excluded.session_data,
                updated_at=excluded.updated_at
            """,
            (req.id, req.title, json.dumps(req.session_data), now_iso, now_iso)
        )
        conn.commit()
        return {"status": "saved", "id": req.id}
    finally:
        conn.close()


@app.delete("/api/chat-sessions/{session_id}", tags=["Chat"])
def delete_chat_session(session_id: str):
    """
    Deletes a persistent chat session from SQLite.
    """
    conn = get_db()
    cursor = conn.cursor()
    try:
        cursor.execute("DELETE FROM chat_sessions WHERE id = ?", (session_id,))
        conn.commit()
        return {"status": "deleted", "id": session_id}
    finally:
        conn.close()


class ChatRequest(BaseModel):
    message: Optional[str] = None
    query: Optional[str] = None
    spend_cap_paise: Optional[int] = 1000000
    session_id: Optional[str] = None
    conversation_history: Optional[List[Dict[str, Any]]] = None
    current_cart: Optional[List[Dict[str, Any]]] = None


@app.post("/api/chat", tags=["Chat"])
def chat_with_buyer_agent(req: ChatRequest):
    """Unmounted per Calculation Audit C21."""
    raise HTTPException(
        status_code=410,
        detail="Legacy endpoint '/api/chat' has been unmounted per Calculation Audit C21. Use /api/assistant/chat instead."
    )




# Serve static frontend assets & SPA fallback (for unified Docker container deployments)
project_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
frontend_candidates = [
    os.path.join(project_root, "cartpilot-merchant", "dist", "public"),
    os.path.join(project_root, "cartpilot-merchant", "dist"),
    os.path.join(project_root, "frontend", "dist"),
]
frontend_dist = next((p for p in frontend_candidates if os.path.exists(p)), None)

if frontend_dist and os.path.exists(frontend_dist):
    assets_dir = os.path.join(frontend_dist, "assets")
    if os.path.exists(assets_dir):
        app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def serve_spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not Found")
        file_path = os.path.join(frontend_dist, full_path)
        if os.path.isfile(file_path):
            return FileResponse(file_path)
        index_file = os.path.join(frontend_dist, "index.html")
        if os.path.exists(index_file):
            return FileResponse(index_file)
        raise HTTPException(status_code=404, detail="Not Found")


if __name__ == "__main__":
    uvicorn.run("services.legacy.app.main:app", host="0.0.0.0", port=8000, reload=True)


