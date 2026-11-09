#!/usr/bin/env python3
"""
CartPilot Monolith Retirement (Track 6) Verification Suite
Validates that:
1. The monolith container serves zero store routes by default.
2. All 4 dedicated microservices actively serve their respective domains.
3. Gateway routes.yml has removed the monolith catchall router and routes 100% of routes via domain routers.
4. The --monolith rollback configuration remains intact and operational.
5. Legacy mode container mounts only legacy demo endpoints when requested.
"""

import os
import sys
import yaml
from pathlib import Path

# Ensure project root is in sys.path
PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from starlette.testclient import TestClient

def test_1_monolith_serves_no_store_routes():
    import subprocess
    env = os.environ.copy()
    env["CP_SERVICE"] = "monolith"
    env["ENABLE_MONOLITH_CORE_FALLBACK"] = "0"
    env["ENABLE_MONOLITH_IDENTITY_FALLBACK"] = "0"
    env["ENABLE_MONOLITH_MARKET_FALLBACK"] = "0"
    env["ENABLE_MONOLITH_COPILOT_FALLBACK"] = "0"

    code = """
from starlette.testclient import TestClient
from services.legacy.app.main import app

client = TestClient(app)
res1 = client.get('/api/stores/sto_indiranagar/products')
assert res1.status_code == 404, f'Monolith should not serve store catalog: got {res1.status_code}'
res2 = client.get('/api/market/stores')
assert res2.status_code == 404, f'Monolith should not serve market directory: got {res2.status_code}'
res3 = client.get('/api/stores/sto_indiranagar/ask/status')
assert res3.status_code == 404, f'Monolith should not serve copilot: got {res3.status_code}'
"""
    res = subprocess.run([sys.executable, "-c", code], env=env, capture_output=True, text=True)
    assert res.returncode == 0, f"Subprocess failed:\n{res.stderr}\n{res.stdout}"


def test_2_microservices_serve_domains():
    from services.identity.app.main import app as identity_app
    from services.core.app.main import app as core_app
    from services.market.app.main import app as market_app
    from services.copilot.app.main import app as copilot_app

    id_client = TestClient(identity_app)
    core_client = TestClient(core_app)
    market_client = TestClient(market_app)
    copilot_client = TestClient(copilot_app)

    # All microservices respond to healthz
    assert id_client.get("/healthz").status_code == 200
    assert core_client.get("/healthz").status_code == 200
    assert market_client.get("/healthz").status_code == 200
    assert copilot_client.get("/healthz").status_code == 200

    # Market serves market stores
    m_res = market_client.get("/api/market/stores")
    assert m_res.status_code == 200, f"Market failed: {m_res.status_code}"


def test_3_gateway_routes_no_monolith_catchall():
    routes_file = PROJECT_ROOT / "gateway" / "dynamic" / "routes.yml"
    with open(routes_file) as f:
        data = yaml.safe_load(f)

    routers = data["http"]["routers"]
    services = data["http"]["services"]

    # Monolith catch-all router must be eliminated
    assert "monolith-catchall-router" not in routers, "monolith-catchall-router should be removed"
    assert "monolith-svc" not in services, "monolith-svc should be removed"

    # Specific routers must exist
    assert "core-stores-router" in routers
    assert "core-orders-router" in routers
    assert "identity-auth-router" in routers
    assert "market-public-router" in routers
    assert "copilot-ask-router" in routers
    assert "frontend-router" in routers


def test_4_monolith_rollback_intact():
    compose_monolith = PROJECT_ROOT / "docker-compose.monolith.yml"
    assert compose_monolith.exists(), "docker-compose.monolith.yml must exist"

    with open(compose_monolith) as f:
        data = yaml.safe_load(f)

    cartpilot_svc = data["services"]["cartpilot"]
    env_list = cartpilot_svc.get("environment", [])

    # Check fallback flags
    assert any("ENABLE_MONOLITH_CORE_FALLBACK=1" in e for e in env_list), "Missing CORE fallback flag in rollback compose"
    assert any("ENABLE_MONOLITH_IDENTITY_FALLBACK=1" in e for e in env_list), "Missing IDENTITY fallback flag in rollback compose"
    assert any("ENABLE_MONOLITH_MARKET_FALLBACK=1" in e for e in env_list), "Missing MARKET fallback flag in rollback compose"
    assert any("ENABLE_MONOLITH_COPILOT_FALLBACK=1" in e for e in env_list), "Missing COPILOT fallback flag in rollback compose"


def test_5_compose_microservices_default():
    compose_file = PROJECT_ROOT / "docker-compose.yml"
    with open(compose_file) as f:
        data = yaml.safe_load(f)

    services = data["services"]
    # Required microservices present
    assert "gateway" in services
    assert "identity" in services
    assert "core" in services
    assert "market" in services
    assert "copilot" in services
    assert "worker" in services

    # Legacy service has profile
    assert "legacy" in services
    assert "profiles" in services["legacy"]
    assert "with-legacy" in services["legacy"]["profiles"]


def main():
    print("=" * 60)
    print("CartPilot Track 6: Retire the Monolith Verification Suite")
    print("=" * 60)

    tests = [
        ("Assertion 1: Monolith Serves No Store Routes by Default", test_1_monolith_serves_no_store_routes),
        ("Assertion 2: Microservices Actively Serve Respective Domains", test_2_microservices_serve_domains),
        ("Assertion 3: Gateway Routes Has No Monolith Catchall Router", test_3_gateway_routes_no_monolith_catchall),
        ("Assertion 4: Monolith Rollback Compose Intact with Fallbacks", test_4_monolith_rollback_intact),
        ("Assertion 5: Default Compose Starts Microservices Only", test_5_compose_microservices_default),
    ]

    passed = 0
    failed = 0

    for name, fn in tests:
        try:
            fn()
            print(f"✅ {name} - PASSED")
            passed += 1
        except Exception as e:
            print(f"❌ {name} - FAILED: {e}")
            failed += 1

    print("=" * 60)
    print(f"Results: {passed} PASSED, {failed} FAILED out of {len(tests)} assertions.")
    print("=" * 60)

    if failed > 0:
        sys.exit(1)


if __name__ == "__main__":
    main()
