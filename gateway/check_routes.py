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

    # Regex to match Path(`/abc`) or PathPrefix(`/xyz`)
    rule_regex = re.compile(r"(Path|PathPrefix)\(`([^`]+)`\)")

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
    return matched_routers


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

    try:
        from backend.main import app
    except Exception as e:
        print(f"❌ Failed to import backend.main:app: {e}", file=sys.stderr)
        sys.exit(1)

    # Collect all FastAPI route paths
    fastapi_routes: Set[str] = set()
    for route in app.routes:
        if hasattr(route, "path"):
            fastapi_routes.add(route.path)

    print(f"   Discovered {len(fastapi_routes)} FastAPI route paths.")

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
