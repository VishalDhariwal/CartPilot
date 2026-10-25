"""
services.core.app.clients.catalog_client (Spec 17 §4.5, Track C0)
Branch-by-abstraction client for Catalog service operations:
- get_prices: Read price/cost/MRP/unit attributes
- apply_price_change: Markdown or bulk price adjustment
Modes:
- "local": Direct SQL or in-process execution
- "remote": HTTP call to Catalog microservice (Port 8005, Track C2)
"""

import os
import logging
from typing import Any, Dict, List, Optional

logger = logging.getLogger("cartpilot.clients.catalog")


class CatalogClient:
    def __init__(self):
        self.mode = os.getenv("CATALOG_CLIENT_MODE", "local").lower().strip()
        self.base_url = os.getenv("CATALOG_SERVICE_URL", "http://catalog:8005").rstrip("/")

    def get_prices(
        self,
        conn,
        *,
        store_id: str,
        product_ids: List[str],
    ) -> Dict[str, Dict[str, Any]]:
        """Fetch real-time store pricing and product metadata."""
        if not product_ids:
            return {}

        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT sp.product_id, sp.price_paise, sp.online_price_paise, sp.mrp_paise,
                       sp.cost_paise, sp.cost_unit_qty, sp.tax_rate, sp.listed, sp.active,
                       sp.pack_options, p.name, p.brand, p.unit, p.ean, p.sku
                FROM store_products sp
                JOIN products p ON p.id = sp.product_id
                WHERE sp.store_id = %s AND sp.product_id = ANY(%s);
                """,
                (store_id, product_ids),
            )
            rows = cur.fetchall()
            return {
                r["product_id"]: dict(r) for r in rows
            }

    def apply_price_change(
        self,
        conn,
        *,
        store_id: str,
        action_id: str,
        product_id: str,
        new_price_paise: int,
        reason: Optional[str] = None,
    ) -> None:
        """Apply a price change (idempotent by action_id)."""
        if self.mode == "local":
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE store_products
                    SET price_paise = %s, updated_at = now()
                    WHERE store_id = %s AND product_id = %s;
                    """,
                    (new_price_paise, store_id, product_id),
                )
        else:
            import httpx
            from cartpilot_common.context import get_current_request_id
            payload = {
                "action_id": action_id,
                "product_id": product_id,
                "new_price_paise": new_price_paise,
                "reason": reason,
            }
            headers = {"X-Request-Id": get_current_request_id() or "req_client"}
            res = httpx.post(f"{self.base_url}/internal/price-changes", json=payload, headers=headers, timeout=2.0)
            res.raise_for_status()


# Global singleton instance
catalog_client = CatalogClient()
