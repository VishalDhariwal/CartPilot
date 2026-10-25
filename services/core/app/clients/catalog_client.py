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
        self.mode = os.getenv("CATALOG_CLIENT_MODE", "remote").lower().strip()
        self.base_url = os.getenv("CATALOG_SERVICE_URL", "http://catalog:8005").rstrip("/")

    def get_prices(
        self,
        conn,
        *,
        store_id: str,
        product_ids: List[str],
    ) -> Dict[str, Dict[str, Any]]:
        """Fetch real-time store pricing and product metadata from published contract view."""
        if not product_ids:
            return {}

        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT product_id, store_id, tenant_id, price_paise, online_price_paise, mrp_paise,
                       cost_paise, cost_unit_qty, tax_rate_bps, price_unit_qty, listed, active,
                       pack_options, quick_weights, name, brand, unit, ean, sku
                FROM catalog.v_store_prices
                WHERE store_id = %s AND product_id = ANY(%s);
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
        tenant_id: str = "ten_default",
        detector_type: str = "ops_markdown",
        revert: bool = False,
    ) -> None:
        """Apply or revert a price change (idempotent by action_id)."""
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
                "tenant_id": tenant_id,
                "store_id": store_id,
                "product_id": product_id,
                "new_price_paise": new_price_paise,
                "detector_type": detector_type,
                "revert": revert,
            }
            headers = {"X-Request-Id": get_current_request_id() or "req_client"}
            res = httpx.post(f"{self.base_url}/internal/price-changes", json=payload, headers=headers, timeout=2.0)
            res.raise_for_status()


# Global singleton instance
catalog_client = CatalogClient()
