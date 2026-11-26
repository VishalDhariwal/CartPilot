"""
POS Vision Billing Endpoints (Spec: Apache-2.0 Counter Scan + Active Learning).
Routes under /api/stores/{store_id}/pos/vision* call the native vision service
to detect & match counter items, resolve authoritative DB prices & stock,
highlight doubtful/low-confidence boxes, and feed owner corrections back into FAISS.
"""

import base64
import json
import logging
from typing import Any, Dict, List, Optional

import httpx
from fastapi import APIRouter, Depends, Path, Request
from pydantic import BaseModel, Field

from cartpilot_common.auth import StoreContext, require_store_access
from cartpilot_common.db import transaction
from cartpilot_common.errors import NotFoundError, PlatformError
from cartpilot_common.ids import new_id
from services.pos.app.config import get_settings

logger = logging.getLogger("cartpilot.pos.vision")

router = APIRouter(prefix="/api/stores/{store_id}/pos", tags=["Store POS Vision"])


class VisionFeedbackItem(BaseModel):
    box_id: Optional[str] = None
    detected_product_id: Optional[str] = None
    confirmed_product_id: Optional[str] = None
    action: str = Field(..., pattern=r"^(confirm|swap|assign|remove)$")
    crop_b64: Optional[str] = None
    save_crop_as_ref: bool = False


class VisionFeedbackRequest(BaseModel):
    scan_id: Optional[str] = None
    corrections: List[VisionFeedbackItem] = Field(..., min_items=1)


async def _parse_images_from_request(request: Request, single: bool = False) -> Dict[str, Any]:
    """
    Supports both multipart/form-data file upload and application/json base64 payloads.
    Returns { 'images_b64': [...], 'angle_tags': [...] }.
    """
    content_type = (request.headers.get("content-type") or "").lower()
    if "multipart/form-data" in content_type:
        form = await request.form()
        raw_files: List[bytes] = []
        if single:
            up = form.get("file") or form.get("image")
            if up is not None and hasattr(up, "read"):
                raw = await up.read()
                if raw:
                    raw_files.append(raw)
        else:
            for item in form.getlist("files") or form.getlist("file") or []:
                if hasattr(item, "read"):
                    raw = await item.read()
                    if raw:
                        raw_files.append(raw)
        if not raw_files:
            raise PlatformError("No image file uploaded")
        angle_raw = form.get("angle_tags")
        angle_tags = [t.strip() for t in str(angle_raw).split(",") if t.strip()] if angle_raw else None
        return {
            "images_b64": [base64.b64encode(r).decode("ascii") for r in raw_files[:10]],
            "angle_tags": angle_tags,
        }

    try:
        body = await request.json()
    except Exception:
        raise PlatformError("Expected multipart image file or JSON image_b64 payload")

    if single:
        b64 = body.get("image_b64")
        if not b64 or not isinstance(b64, str):
            raise PlatformError("Missing image_b64 in request body")
        return {"images_b64": [b64], "angle_tags": None}

    imgs = body.get("images_b64") or ([] if not body.get("image_b64") else [body["image_b64"]])
    if not imgs:
        raise PlatformError("Missing images_b64 array in request body")
    return {"images_b64": imgs[:10], "angle_tags": body.get("angle_tags")}


def _fetch_store_products_map(conn, store_id: str, product_ids: List[str]) -> Dict[str, Dict[str, Any]]:
    if not product_ids:
        return {}
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT sp.product_id, sp.name, sp.brand, sp.ean, sp.unit,
                   sp.price_paise, sp.mrp_paise, sp.price_unit_qty,
                   sp.quick_weights, sp.pack_options, sp.sku, sp.sku AS store_sku,
                   COALESCE(sl.on_hand, 0) AS on_hand
            FROM catalog.v_store_prices sp
            LEFT JOIN inventory.v_stock_levels sl
              ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
            WHERE sp.store_id = %s AND sp.active = true AND sp.product_id = ANY(%s);
            """,
            (store_id, list(set(product_ids))),
        )
        return {r["product_id"]: dict(r) for r in cur.fetchall()}


@router.get("/vision/status")
async def pos_vision_status(
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """Returns Vision service health and how many store SKUs have enrolled reference photos."""
    settings = get_settings()
    service_online = False
    service_info: Dict[str, Any] = {}
    try:
        async with httpx.AsyncClient(timeout=2.5) as client:
            resp = await client.get(f"{settings.vision_service_url}/healthz")
            if resp.status_code == 200:
                service_online = True
                service_info = resp.json()
    except Exception:
        service_online = False

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT product_id, COUNT(*)::int AS ref_count
                FROM catalog.product_vision_refs
                WHERE store_id = %s
                GROUP BY product_id;
                """,
                (store_id,),
            )
            by_product = {r["product_id"]: r["ref_count"] for r in cur.fetchall()}

    return {
        "service_online": service_online,
        "vision_service_url": settings.vision_service_url,
        "detector": service_info.get("detector"),
        "device": service_info.get("detector_device") or service_info.get("embedder_device"),
        "enrolled_products_count": len(by_product),
        "total_refs_count": sum(by_product.values()),
        "by_product": by_product,
    }


@router.post("/vision/enroll/{product_id}")
async def enroll_product_vision(
    request: Request,
    store_id: str = Path(...),
    product_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Uploads 1-6 reference photos for a store product and indexes them immediately
    in the store's Apache-2.0 DINOv2 + SigLIP + RapidOCR FAISS index.
    """
    settings = get_settings()
    parsed = await _parse_images_from_request(request, single=False)

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        products = _fetch_store_products_map(conn, store_id, [product_id])
        product = products.get(product_id)
        if not product:
            raise NotFoundError("Product not found in this store", code="PRODUCT_NOT_FOUND")

    payload = {
        "tenant_id": store_ctx.tenant_id,
        "store_id": store_id,
        "product_id": product_id,
        "product_name": product["name"],
        "images_b64": parsed["images_b64"],
        "angle_tags": parsed.get("angle_tags"),
        "source": "manual_enroll",
    }

    try:
        async with httpx.AsyncClient(timeout=45.0) as client:
            resp = await client.post(
                f"{settings.vision_service_url}/internal/vision/enroll-json",
                json=payload,
                headers={"X-CP-Vision-Token": settings.vision_service_token},
            )
            if resp.status_code != 200:
                detail = resp.text
                try:
                    detail = resp.json().get("detail", detail)
                except Exception:
                    pass
                raise PlatformError(f"Vision enrollment failed: {detail}")
            return resp.json()
    except httpx.RequestError as exc:
        raise PlatformError(
            f"Vision service unavailable at {settings.vision_service_url}. Start local vision worker first ({exc})."
        )


@router.post("/vision-scan")
async def scan_counter_vision(
    request: Request,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Scans a counter photo -> detects & matches items -> fetches authoritative DB prices & stock ->
    buckets results into high confidence (`matched_items`), low confidence (`doubtful_items`),
    and unrecognized (`unmatched_boxes`) so the POS UI highlights uncertain items for owner review.
    """
    settings = get_settings()
    parsed = await _parse_images_from_request(request, single=True)
    image_b64 = parsed["images_b64"][0]

    try:
        async with httpx.AsyncClient(timeout=35.0) as client:
            resp = await client.post(
                f"{settings.vision_service_url}/internal/vision/scan-json",
                json={"store_id": store_id, "image_b64": image_b64},
                headers={"X-CP-Vision-Token": settings.vision_service_token},
            )
            if resp.status_code != 200:
                detail = resp.text
                try:
                    detail = resp.json().get("detail", detail)
                except Exception:
                    pass
                raise PlatformError(f"Vision scan failed: {detail}")
            vision_res = resp.json()
    except httpx.RequestError as exc:
        raise PlatformError(
            f"Vision service unavailable at {settings.vision_service_url}. Start local vision worker first ({exc})."
        )

    raw_detections = vision_res.get("detections") or []
    candidate_ids: List[str] = []
    for d in raw_detections:
        for c in d.get("candidates") or []:
            if c.get("product_id"):
                candidate_ids.append(c["product_id"])

    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        db_products = _fetch_store_products_map(conn, store_id, candidate_ids)

        enriched_detections: List[Dict[str, Any]] = []
        matched_items: List[Dict[str, Any]] = []
        doubtful_items: List[Dict[str, Any]] = []
        unmatched_boxes: List[Dict[str, Any]] = []

        for d in raw_detections:
            hydrated_cands: List[Dict[str, Any]] = []
            for c in d.get("candidates") or []:
                pid = c.get("product_id")
                prod = db_products.get(pid)
                if not prod:
                    continue
                hydrated_cands.append({
                    **prod,
                    "score": c.get("score", 0.0),
                    "visual_score": c.get("visual_score", 0.0),
                    "ocr_matched": c.get("ocr_matched") or [],
                })

            tier = d.get("confidence_tier", "unmatched")
            doubt_reason = d.get("doubt_reason")
            if not hydrated_cands:
                tier = "unmatched"
                doubt_reason = doubt_reason or "No matching active store product found"

            primary = hydrated_cands[0] if (hydrated_cands and tier != "unmatched") else None
            # Loose goods (dal, sugar, loose spices) cannot know gram weight purely from a pouch camera photo
            is_loose_item = bool(primary and str(primary.get("unit") or "").lower() in ("g", "ml"))
            if is_loose_item and tier == "high":
                tier = "low_confidence"
                doubt_reason = "Loose weighed item — confirm gram/ml quantity"

            entry = {
                "box_id": d.get("box_id"),
                "box": d.get("box"),
                "box_norm": d.get("box_norm"),
                "det_score": d.get("det_score"),
                "det_source": d.get("det_source"),
                "crop_b64": d.get("crop_b64"),
                "ocr_tokens": d.get("ocr_tokens") or [],
                "confidence": d.get("confidence", 0.0),
                "confidence_tier": tier,
                "needs_review": tier != "high",
                "doubt_reason": doubt_reason,
                "primary": primary,
                "candidates": hydrated_cands,
            }
            enriched_detections.append(entry)

            if tier == "high" and primary is not None:
                matched_items.append(entry)
            elif tier == "low_confidence" and primary is not None:
                doubtful_items.append(entry)
            else:
                unmatched_boxes.append(entry)

        scan_id = new_id("vscan")
        # Persist compact audit log (strip crop_b64 thumbnails before storing JSONB)
        def _compact(lst: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
            return [
                {
                    "box_id": x["box_id"],
                    "box_norm": x["box_norm"],
                    "confidence": x["confidence"],
                    "confidence_tier": x["confidence_tier"],
                    "doubt_reason": x["doubt_reason"],
                    "primary_product_id": x["primary"]["product_id"] if x.get("primary") else None,
                    "candidate_ids": [c["product_id"] for c in x.get("candidates") or []],
                }
                for x in lst
            ]

        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO pos.vision_scan_logs (
                    id, tenant_id, store_id, scanned_by_user_id,
                    detected_boxes_count, matched_items, doubtful_items, unmatched_boxes, latency_ms
                )
                VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s::jsonb, %s::jsonb, %s);
                """,
                (
                    scan_id,
                    store_ctx.tenant_id,
                    store_id,
                    store_ctx.user_id,
                    len(enriched_detections),
                    json.dumps(_compact(matched_items)),
                    json.dumps(_compact(doubtful_items)),
                    json.dumps(_compact(unmatched_boxes)),
                    int(vision_res.get("latency_ms", 0)),
                ),
            )

    return {
        "scan_id": scan_id,
        "detector_backend": vision_res.get("detector_backend"),
        "latency_ms": vision_res.get("latency_ms", 0),
        "image_width": vision_res.get("image_width"),
        "image_height": vision_res.get("image_height"),
        "detections": enriched_detections,
        "matched_items": matched_items,
        "doubtful_items": doubtful_items,
        "unmatched_boxes": unmatched_boxes,
        "summary": {
            "total_boxes": len(enriched_detections),
            "high_count": len(matched_items),
            "doubt_count": len(doubtful_items),
            "unmatched_count": len(unmatched_boxes),
        },
    }


@router.post("/vision/feedback")
async def submit_vision_feedback(
    req: VisionFeedbackRequest,
    store_id: str = Path(...),
    store_ctx: StoreContext = Depends(require_store_access({"owner", "manager", "staff"})),
):
    """
    Persists cashier/owner confirmations and corrections for doubtful scans,
    and optionally enrolls corrected crop photos straight back into the store's FAISS index.
    """
    settings = get_settings()
    enrolled_updates = 0

    confirm_ids = [c.confirmed_product_id for c in req.corrections if c.confirmed_product_id]
    with transaction(tenant_id=store_ctx.tenant_id, store_id=store_ctx.store_id) as conn:
        products_map = _fetch_store_products_map(conn, store_id, confirm_ids)
        if req.scan_id:
            compact_confirmed = [
                {
                    "box_id": c.box_id,
                    "detected_product_id": c.detected_product_id,
                    "confirmed_product_id": c.confirmed_product_id,
                    "action": c.action,
                    "saved_as_ref": bool(c.save_crop_as_ref and c.crop_b64 and c.confirmed_product_id),
                }
                for c in req.corrections
            ]
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE pos.vision_scan_logs
                    SET confirmed_items = %s::jsonb
                    WHERE id = %s AND store_id = %s;
                    """,
                    (json.dumps(compact_confirmed), req.scan_id, store_id),
                )

    for c in req.corrections:
        if c.save_crop_as_ref and c.crop_b64 and c.confirmed_product_id and c.action in ("swap", "assign"):
            prod = products_map.get(c.confirmed_product_id)
            if not prod:
                continue
            try:
                async with httpx.AsyncClient(timeout=20.0) as client:
                    r = await client.post(
                        f"{settings.vision_service_url}/internal/vision/enroll-json",
                        json={
                            "tenant_id": store_ctx.tenant_id,
                            "store_id": store_id,
                            "product_id": prod["product_id"],
                            "product_name": prod["name"],
                            "images_b64": [c.crop_b64],
                            "angle_tags": ["counter_feedback"],
                            "source": "owner_correction",
                        },
                        headers={"X-CP-Vision-Token": settings.vision_service_token},
                    )
                    if r.status_code == 200:
                        enrolled_updates += 1
            except Exception as exc:
                logger.warning("Active learning enroll failed cleanly (%s)", exc)

    return {"ok": True, "saved_corrections": len(req.corrections), "enrolled_updates": enrolled_updates}
