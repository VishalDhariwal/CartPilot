"""
services.storeops.app.clients.catalog_client (Spec 17 §4.5, Track C6)
Communicates with Catalog microservice (port 8005) for pricing and metadata.
"""

import os
import logging
from typing import Any, Dict, List, Optional

logger = logging.getLogger("cartpilot.storeops.clients.catalog")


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
        reason: Optional[str] = None,
        duration_days: Optional[int] = None,
    ) -> Dict[str, Any]:
        """Applies a markdown price adjustment by calling the Catalog service."""
        if self.mode == "remote":
            try:
                import httpx
                from cartpilot_common.context import get_current_request_id
                headers = {"X-Request-Id": get_current_request_id() or "req_client"}
                payload = {
                    "action_id": action_id,
                    "tenant_id": tenant_id,
                    "store_id": store_id,
                    "product_id": product_id,
                    "new_price_paise": new_price_paise,
                    "detector_type": detector_type,
                    "revert": revert,
                    "reason": reason,
                    "duration_days": duration_days,
                }
                res = httpx.post(f"{self.base_url}/internal/catalog/prices/apply", json=payload, headers=headers, timeout=3.0)
                if res.status_code == 200:
                    return res.json()
            except Exception as e:
                logger.warning("Remote catalog apply_price_change failed, falling back to local: %s", e)

        from services.catalog.app.service import apply_price_change as local_apply
        return local_apply(
            conn,
            store_id=store_id,
            action_id=action_id,
            product_id=product_id,
            new_price_paise=new_price_paise,
            tenant_id=tenant_id,
            detector_type=detector_type,
            revert=revert,
            reason=reason,
            duration_days=duration_days,
        )


catalog_client = CatalogClient()
