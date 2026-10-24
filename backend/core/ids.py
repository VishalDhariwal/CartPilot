import uuid


def new_id(prefix: str) -> str:
    """
    Generate a typed, prefixed unique identifier.
    Uses UUIDv7 (time-ordered random ID) when available, falling back to UUIDv4.
    Example: new_id("tnt") -> "tnt_0192a5b8..."
    """
    clean_prefix = prefix.rstrip("_")
    generator = getattr(uuid, "uuid7", uuid.uuid4)
    return f"{clean_prefix}_{generator().hex}"
