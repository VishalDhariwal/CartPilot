#!/usr/bin/env python3
"""
CartPilot Unified Service Entrypoint (Spec 16 §6)
Starts the matching FastAPI application or background worker based on CP_SERVICE.
One single Docker image (cartpilot:<git-sha>) runs every service container.
"""

import os
import sys
from pathlib import Path

# Add project root and packages to sys.path
PROJECT_ROOT = Path(__file__).resolve().parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))
packages_path = PROJECT_ROOT / "packages" / "cartpilot_common"
if packages_path.exists() and str(packages_path) not in sys.path:
    sys.path.insert(0, str(packages_path))

VALID_SERVICES = {
    "identity": {"default_port": 8001, "kind": "web"},
    "storeops": {"default_port": 8002, "kind": "web"},
    "core": {"default_port": 8002, "kind": "web"},
    "market": {"default_port": 8003, "kind": "web"},
    "copilot": {"default_port": 8004, "kind": "web"},
    "catalog": {"default_port": 8005, "kind": "web"},
    "inventory": {"default_port": 8006, "kind": "web"},
    "pos": {"default_port": 8007, "kind": "web"},
    "procurement": {"default_port": 8009, "kind": "web"},
    "orders": {"default_port": 8008, "kind": "web"},
    "vision": {"default_port": 8010, "kind": "web"},
    "frontend": {"default_port": 3000, "kind": "web"},
    "legacy": {"default_port": 8000, "kind": "web"},
    "monolith": {"default_port": 8000, "kind": "web"},
    "worker": {"default_port": None, "kind": "worker"},
    "worker-dispatcher": {"default_port": None, "kind": "worker"},
    "worker-core": {"default_port": None, "kind": "worker"},
    "worker-market": {"default_port": None, "kind": "worker"},
    "worker-notifier": {"default_port": None, "kind": "worker"},
    "worker-inventory": {"default_port": None, "kind": "worker"},
    "worker-catalog": {"default_port": None, "kind": "worker"},
}


def main():
    service = os.getenv("CP_SERVICE", "monolith").lower().strip()
    if service not in VALID_SERVICES:
        print(f"❌ Error: Unknown CP_SERVICE '{service}'", file=sys.stderr)
        print(f"Valid CP_SERVICE values are: {', '.join(sorted(VALID_SERVICES.keys()))}", file=sys.stderr)
        sys.exit(1)

    info = VALID_SERVICES[service]
    kind = info["kind"]
    port = int(os.getenv("PORT", info["default_port"] or 8000))

    print(f"🚀 CartPilot Booting [{service}] (Kind: {kind}, Port: {port if kind == 'web' else 'N/A'})...")

    if kind == "worker":
        # Run background worker loop
        import runpy
        worker_file = PROJECT_ROOT / "services" / "workers" / f"{service.replace('-', '_')}.py"
        if worker_file.exists():
            runpy.run_path(str(worker_file), run_name="__main__")
        else:
                        runpy.run_path(str(PROJECT_ROOT / "services" / "workers" / "worker.py"), run_name="__main__")
        return

    # Web services
    import uvicorn

    if service == "identity":
        identity_path = PROJECT_ROOT / "services" / "identity"
        if str(identity_path) not in sys.path:
            sys.path.insert(0, str(identity_path))
        uvicorn.run("services.identity.app.main:app", host="0.0.0.0", port=port, log_level="info")

    elif service in ("storeops", "core"):
        storeops_path = PROJECT_ROOT / "services" / "storeops"
        if (storeops_path / "app" / "main.py").exists():
            if str(storeops_path) not in sys.path:
                sys.path.insert(0, str(storeops_path))
            uvicorn.run("services.storeops.app.main:app", host="0.0.0.0", port=port, log_level="info")
        else:
            core_path = PROJECT_ROOT / "services" / "core"
            if str(core_path) not in sys.path:
                sys.path.insert(0, str(core_path))
            uvicorn.run("services.core.app.main:app", host="0.0.0.0", port=port, log_level="info")

    elif service == "market":
        market_path = PROJECT_ROOT / "services" / "market"
        if (market_path / "app" / "main.py").exists():
            if str(market_path) not in sys.path:
                sys.path.insert(0, str(market_path))
            uvicorn.run("services.market.app.main:app", host="0.0.0.0", port=port, log_level="info")
        else:
            uvicorn.run("services.legacy.app.main:app", host="0.0.0.0", port=port, log_level="info")

    elif service == "copilot":
        copilot_path = PROJECT_ROOT / "services" / "copilot"
        if (copilot_path / "app" / "main.py").exists():
            if str(copilot_path) not in sys.path:
                sys.path.insert(0, str(copilot_path))
            uvicorn.run("services.copilot.app.main:app", host="0.0.0.0", port=port, log_level="info")
        else:
            uvicorn.run("services.legacy.app.main:app", host="0.0.0.0", port=port, log_level="info")

    elif service == "catalog":
        catalog_path = PROJECT_ROOT / "services" / "catalog"
        if (catalog_path / "app" / "main.py").exists():
            if str(catalog_path) not in sys.path:
                sys.path.insert(0, str(catalog_path))
            uvicorn.run("services.catalog.app.main:app", host="0.0.0.0", port=port, log_level="info")
        else:
            uvicorn.run("services.legacy.app.main:app", host="0.0.0.0", port=port, log_level="info")

    elif service == "inventory":
        inv_path = PROJECT_ROOT / "services" / "inventory"
        if (inv_path / "app" / "main.py").exists():
            if str(inv_path) not in sys.path:
                sys.path.insert(0, str(inv_path))
            uvicorn.run("services.inventory.app.main:app", host="0.0.0.0", port=port, log_level="info")
        else:
            uvicorn.run("services.legacy.app.main:app", host="0.0.0.0", port=port, log_level="info")

    elif service == "procurement":
        proc_path = PROJECT_ROOT / "services" / "procurement"
        if (proc_path / "app" / "main.py").exists():
            if str(proc_path) not in sys.path:
                sys.path.insert(0, str(proc_path))
            uvicorn.run("services.procurement.app.main:app", host="0.0.0.0", port=port, log_level="info")
        else:
            uvicorn.run("services.legacy.app.main:app", host="0.0.0.0", port=port, log_level="info")

    elif service == "orders":
        orders_path = PROJECT_ROOT / "services" / "orders"
        if (orders_path / "app" / "main.py").exists():
            if str(orders_path) not in sys.path:
                sys.path.insert(0, str(orders_path))
            uvicorn.run("services.orders.app.main:app", host="0.0.0.0", port=port, log_level="info")
        else:
            uvicorn.run("services.legacy.app.main:app", host="0.0.0.0", port=port, log_level="info")

    elif service == "pos":
        pos_path = PROJECT_ROOT / "services" / "pos"
        if (pos_path / "app" / "main.py").exists():
            if str(pos_path) not in sys.path:
                sys.path.insert(0, str(pos_path))
            uvicorn.run("services.pos.app.main:app", host="0.0.0.0", port=port, log_level="info")

    elif service == "vision":
        vision_path = PROJECT_ROOT / "services" / "vision"
        if str(vision_path) not in sys.path:
            sys.path.insert(0, str(vision_path))
        uvicorn.run("services.vision.app.main:app", host="0.0.0.0", port=port, log_level="info")

    elif service == "frontend":
        from fastapi import FastAPI, Request
        from fastapi.middleware.gzip import GZipMiddleware
        from fastapi.staticfiles import StaticFiles
        from fastapi.responses import FileResponse

        static_root = PROJECT_ROOT / "cartpilot-merchant" / "dist" / "public"
        if not static_root.exists():
            static_root = PROJECT_ROOT / "cartpilot-merchant" / "dist"

        frontend_app = FastAPI(title="CartPilot Merchant Frontend")
        frontend_app.add_middleware(GZipMiddleware, minimum_size=500)

        @frontend_app.middleware("http")
        async def cache_control_headers(request: Request, call_next):
            response = await call_next(request)
            path = request.url.path
            if path.startswith("/assets/"):
                response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
            elif path.startswith("/brand/") or path.startswith("/sounds/"):
                response.headers["Cache-Control"] = "public, max-age=86400"
            elif path == "/sw.js" or path == "/" or "." not in path.rsplit("/", 1)[-1]:
                response.headers["Cache-Control"] = "no-cache"
            return response

        if (static_root / "assets").exists():
            frontend_app.mount("/assets", StaticFiles(directory=str(static_root / "assets")), name="assets")

        @frontend_app.get("/healthz")
        async def frontend_healthz():
            return {"status": "ok", "service": "frontend"}

        @frontend_app.api_route("/{full_path:path}", methods=["GET", "HEAD"])
        async def serve_spa(full_path: str):
            fpath = static_root / full_path
            if full_path and fpath.is_file():
                return FileResponse(str(fpath))
            return FileResponse(
                str(static_root / "index.html"),
                headers={"Cache-Control": "no-cache"},
            )

        uvicorn.run(frontend_app, host="0.0.0.0", port=port, log_level="info")

    else:
        # monolith / legacy
        uvicorn.run("services.legacy.app.main:app", host="0.0.0.0", port=port, log_level="info")


if __name__ == "__main__":
    main()
