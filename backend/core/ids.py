import uuid


def new_id(prefix: str) -> str:
    """
    Generate a typed, prefixed unique identifier.
    Example: new_id("sto") -> "sto_1a2b3c4d5e6f..." or "sto_" + uuid4().hex
    If prefix already includes trailing underscore, avoid double underscore.
    """
    clean_prefix = prefix.rstrip("_")
    return f"{clean_prefix}_{uuid.uuid4().hex}"
