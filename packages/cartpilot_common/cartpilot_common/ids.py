import uuid
import zlib
from datetime import datetime, timezone
from typing import Optional, Any


def new_id(prefix: str) -> str:
    """
    Generate a typed, prefixed unique identifier.
    Uses UUIDv7 (time-ordered random ID) when available, falling back to UUIDv4.
    Example: new_id("tnt") -> "tnt_0192a5b8..."
    """
    clean_prefix = prefix.rstrip("_")
    generator = getattr(uuid, "uuid7", uuid.uuid4)
    return f"{clean_prefix}_{generator().hex}"


def compute_order_display_id(
    store_name_or_slug: Optional[str] = None,
    order_id: str = "",
    created_at: Optional[Any] = None,
) -> str:
    """
    Standard order ID format: ODR-YYYYMMDD-XXXX (e.g. ODR-20261108-0A1).
    Deterministic, sequential/alphanumeric suffix from order_id CRC32.
    """
    if not order_id:
        return "ODR-UNKNOWN"

    raw_str = str(order_id).strip()
    if raw_str.startswith("ODR-") and len(raw_str) >= 14:
        return raw_str.upper()

    if isinstance(created_at, datetime):
        date_str = created_at.strftime("%Y%m%d")
    elif isinstance(created_at, str) and len(created_at) >= 10:
        date_str = created_at[:10].replace("-", "")
    else:
        date_str = datetime.now(timezone.utc).strftime("%Y%m%d")

    code = zlib.crc32(raw_str.encode()) % 4096
    suffix = f"{code:03X}"
    return f"ODR-{date_str}-{suffix}"

