import re
from pathlib import Path

FORBIDDEN_PATTERNS = [
    re.compile(r"INSERT\s+INTO\s+stock_movements", re.IGNORECASE),
    re.compile(r"UPDATE\s+stock_levels", re.IGNORECASE),
    re.compile(r"INSERT\s+INTO\s+stock_levels", re.IGNORECASE),
    re.compile(r"UPDATE\s+reservations", re.IGNORECASE),
    re.compile(r"INSERT\s+INTO\s+reservations", re.IGNORECASE),
]


def test_inventory_single_writer_enforcement():
    """
    Enforces Ground Rule 7 and Spec §7.6:
    Every stock change goes through backend/inventory/service.py.
    No other file outside backend/inventory/ may write to stock_levels,
    stock_movements, or reservations.
    """
    backend_dir = Path(__file__).resolve().parent.parent.parent / "backend"
    inventory_dir = backend_dir / "inventory"

    violations = []

    for py_file in backend_dir.rglob("*.py"):
        # Allow files in backend/inventory/
        if inventory_dir in py_file.parents or py_file.parent == inventory_dir:
            continue

        content = py_file.read_text(encoding="utf-8")
        # Collapse whitespace for robust regex matching
        collapsed_content = " ".join(content.split())

        for pattern in FORBIDDEN_PATTERNS:
            if pattern.search(collapsed_content):
                violations.append(f"{py_file.relative_to(backend_dir)} matches '{pattern.pattern}'")

    assert not violations, (
        f"Inventory single writer invariant violated! Direct writes detected outside backend/inventory:\n"
        + "\n".join(violations)
    )
