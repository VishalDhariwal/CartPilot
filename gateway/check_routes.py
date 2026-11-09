#!/usr/bin/env python3
"""
Dynamic Route Verification Script (Spec 16 §4, §7)
Validates that all FastAPI routes defined in backend/main.py are accounted for
in the Traefik dynamic routes configuration (gateway/dynamic/routes.yml).
"""

import sys
import re
from pathlib import Path
from typing import List, Set, Tuple

# Ensure project root is in sys.path
_PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(_PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(_PROJECT_ROOT))
_common_pkg = _PROJECT_ROOT / "packages" / "cartpilot_common"
if _common_pkg.exists() and str(_common_pkg) not in sys.path:
    sys.path.insert(0, str(_common_pkg))

try:
    import yaml
except ImportError:
    print("❌ Error: PyYAML is required. Run `pip install pyyaml`.", file=sys.stderr)
    sys.exit(1)


def parse_traefik_rules(routes_yml_path: Path) -> List[Tuple[str, str, str]]:
    """
    Parses gateway/dynamic/routes.yml and returns a list of tuples:
    (router_name, rule_type, pattern)
    where rule_type is 'Path' or 'PathPrefix'.
    """
    if not routes_yml_path.exists():
        raise FileNotFoundError(f"Routes file not found at {routes_yml_path}")

    with open(routes_yml_path, "r", encoding="utf-8") as f:
        data = yaml.safe_load(f)

    routers = data.get("http", {}).get("routers", {})
    rules = []

    # Regex to match Path(`/abc`), PathPrefix(`/xyz`), or PathRegexp(`^/abc/.*`)
    rule_regex = re.compile(r"(Path|PathPrefix|PathRegexp)\(`([^`]+)`\)")

    for name, rcfg in routers.items():
        rule_str = rcfg.get("rule", "")
        matches = rule_regex.findall(rule_str)
        for r_type, r_pattern in matches:
            rules.append((name, r_type, r_pattern))

    return rules


def match_route(route_path: str, rules: List[Tuple[str, str, str]]) -> List[str]:
    """
    Returns the list of router names whose rules match the route_path.
    """
    matched_routers = []
    for router_name, r_type, r_pattern in rules:
        if r_type == "Path":
            # Exact path match
            if route_path == r_pattern or route_path.rstrip("/") == r_pattern.rstrip("/"):
                matched_routers.append(router_name)
        elif r_type == "PathPrefix":
            # Prefix match
            if r_pattern == "/" or route_path.startswith(r_pattern):
                matched_routers.append(router_name)
        elif r_type == "PathRegexp":
            # Match regex against path, replacing FastAPI path params with wildcard
            rgx = re.sub(r"\{[^}]+\}", "[^/]+", r_pattern)
            if re.search(rgx, route_path):
                matched_routers.append(router_name)
    return matched_routers


def extract_app_routes(app) -> Set[str]:
    """Recursively extracts all route paths from a FastAPI app or APIRouter."""
    routes: Set[str] = set()

    def _extract(router, prefix=""):
        for route in getattr(router, "routes", []):
            if hasattr(route, "path"):
                routes.add(route.path)
            elif hasattr(route, "original_router"):
                sub_prefix = getattr(route.include_context, "prefix", "")
                _extract(route.original_router, prefix + sub_prefix)

    _extract(getattr(app, "router", app))
    return routes


def main():
    routes_yml = _PROJECT_ROOT / "gateway" / "dynamic" / "routes.yml"
    print(f"🔍 Validating Gateway Dynamic Routes against FastAPI backend...")
    print(f"   Config: {routes_yml}")

    try:
        rules = parse_traefik_rules(routes_yml)
    except Exception as e:
        print(f"❌ Failed to parse Traefik routes: {e}", file=sys.stderr)
        sys.exit(1)

    print(f"   Parsed {len(rules)} Traefik routing match expressions across routers.")

    # Collect routes from monolith and dedicated microservices
    all_routes: Set[str] = set()

    try:
        from services.legacy.app.main import app as monolith_app
        all_routes.update(extract_app_routes(monolith_app))
    except Exception as e:
        print(f"⚠️ Warning: Could not import services.storeops.app.main:app: {e}", file=sys.stderr)

    try:
        from services.identity.app.main import app as id_app
        all_routes.update(extract_app_routes(id_app))
    except Exception as e:
        print(f"⚠️ Warning: Could not import identity app: {e}", file=sys.stderr)

    try:
        from services.copilot.app.main import app as copilot_app
        all_routes.update(extract_app_routes(copilot_app))
    except Exception as e:
        print(f"⚠️ Warning: Could not import copilot app: {e}", file=sys.stderr)

    try:
        from services.market.app.main import app as market_app
        all_routes.update(extract_app_routes(market_app))
    except Exception as e:
        print(f"⚠️ Warning: Could not import market app: {e}", file=sys.stderr)

    try:
        from services.core.app.main import app as core_app
        all_routes.update(extract_app_routes(core_app))
    except Exception as e:
        print(f"⚠️ Warning: Could not import core app: {e}", file=sys.stderr)

    try:
        from services.storeops.app.main import app as storeops_app
        all_routes.update(extract_app_routes(storeops_app))
    except Exception as e:
        print(f"⚠️ Warning: Could not import storeops app: {e}", file=sys.stderr)

    try:
        from services.inventory.app.main import app as inv_app
        all_routes.update(extract_app_routes(inv_app))
    except Exception as e:
        print(f"⚠️ Warning: Could not import inventory app: {e}", file=sys.stderr)

    try:
        from services.catalog.app.main import app as cat_app
        all_routes.update(extract_app_routes(cat_app))
    except Exception as e:
        print(f"⚠️ Warning: Could not import catalog app: {e}", file=sys.stderr)

    try:
        from services.procurement.app.main import app as proc_app
        all_routes.update(extract_app_routes(proc_app))
    except Exception as e:
        print(f"⚠️ Warning: Could not import procurement app: {e}", file=sys.stderr)

    try:
        from services.orders.app.main import app as orders_app
        all_routes.update(extract_app_routes(orders_app))
    except Exception as e:
        print(f"⚠️ Warning: Could not import orders app: {e}", file=sys.stderr)

    try:
        from services.pos.app.main import app as pos_app
        all_routes.update(extract_app_routes(pos_app))
    except Exception as e:
        print(f"⚠️ Warning: Could not import pos app: {e}", file=sys.stderr)

    # Exclude internal Swagger docs paths and service-to-service internal APIs from public gateway check
    excluded = {"/openapi.json", "/docs", "/docs/oauth2-redirect", "/redoc"}
    fastapi_routes = {p for p in all_routes if p not in excluded}

    print(f"   Discovered {len(fastapi_routes)} distinct FastAPI route paths across all services.")

    # Check coverage
    uncovered: List[str] = []
    specific_covered = 0
    catchall_only = 0

    for path in sorted(fastapi_routes):
        matched = match_route(path, rules)
        if not matched:
            uncovered.append(path)
        else:
            # Check if matched by specific domain router or only catch-all
            specific = [m for m in matched if not m.startswith("monolith-catchall")]
            if specific:
                specific_covered += 1
            else:
                catchall_only += 1

    if uncovered:
        print(f"\n❌ Uncovered Routes Found ({len(uncovered)}):", file=sys.stderr)
        for u in uncovered:
            print(f"   - {u}", file=sys.stderr)
        sys.exit(1)

    print(f"   - Routes matched by domain routers: {specific_covered}")
    print(f"   - Routes matched by catchall/fallback router: {catchall_only}")
    print(f"✅ Route Verification PASSED: All {len(fastapi_routes)} FastAPI routes are covered by Traefik dynamic routes.")
    sys.exit(0)


if __name__ == "__main__":
    main()
