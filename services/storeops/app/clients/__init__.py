"""
services.storeops.app.clients: Cross-service internal API clients (Spec 17 §4, Track C6).
"""

from .inventory_client import inventory_client
from .catalog_client import catalog_client
from .pos_client import pos_client
from .procurement_client import procurement_client

__all__ = ["inventory_client", "catalog_client", "pos_client", "procurement_client"]
