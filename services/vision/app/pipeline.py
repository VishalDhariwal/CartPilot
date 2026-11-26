"""
Vision Counter Billing Pipeline:
- Image decode + EXIF auto-orient + resize
- Enrollment of 5-6 reference photos per SKU (persisted + indexed in FAISS)
- Counter scan: detect bounding boxes, crop thumbnails, match against FAISS + OCR
- Index hydration from Postgres on demand
"""

import base64
import io
import json
import logging
import os
import re
import time
from typing import Any, Dict, List, Optional

import psycopg2
import psycopg2.extras
from PIL import Image, ImageOps

from cartpilot_common.ids import new_id
from .config import get_settings
from .detector import get_detector
from .embedder import get_embedder

logger = logging.getLogger("cartpilot.vision.pipeline")


def decode_image_bytes(raw_bytes: bytes, max_dim: Optional[int] = None) -> Image.Image:
    settings = get_settings()
    limit = max_dim or settings.max_image_dim
    img = Image.open(io.BytesIO(raw_bytes))
    img = ImageOps.exif_transpose(img).convert("RGB")
    if max(img.size) > limit:
        img.thumbnail((limit, limit), Image.Resampling.LANCZOS)
    return img


def _crop_to_b64_jpeg(crop: Image.Image, max_size: int = 160) -> str:
    thumb = crop.copy()
    thumb.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    thumb.save(buf, format="JPEG", quality=78)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _get_db_conn():
    settings = get_settings()
    return psycopg2.connect(settings.database_url, cursor_factory=psycopg2.extras.RealDictCursor)


def _save_ref_image(store_id: str, product_id: str, ref_id: str, img: Image.Image) -> str:
    settings = get_settings()
    safe_store = re.sub(r"[^a-zA-Z0-9_-]", "_", store_id)
    safe_prod = re.sub(r"[^a-zA-Z0-9_-]", "_", product_id)
    out_dir = os.path.join(settings.data_dir, "refs", safe_store, safe_prod)
    os.makedirs(out_dir, exist_ok=True)
    out_path = os.path.join(out_dir, f"{ref_id}.jpg")
    img.save(out_path, format="JPEG", quality=90)
    return out_path


def ensure_store_index_loaded(store_id: str) -> None:
    embedder = get_embedder()
    faiss_path, meta_path = embedder._index_paths(store_id)
    if store_id in embedder._indexes or (os.path.isfile(faiss_path) and os.path.isfile(meta_path)):
        return
    rebuild_store_index_from_db(store_id)


def rebuild_store_index_from_db(store_id: str) -> int:
    with _get_db_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT r.id, r.product_id, r.angle_tag, r.ocr_tokens, r.embedding_json,
                       p.name AS product_name
                FROM catalog.product_vision_refs r
                JOIN catalog.products p ON p.id = r.product_id
                WHERE r.store_id = %s
                ORDER BY r.created_at ASC;
                """,
                (store_id,),
            )
            rows = [dict(r) for r in cur.fetchall()]
    embedder = get_embedder()
    return embedder.rebuild_store_index(store_id, rows)


def enroll_product_photos(
    *,
    tenant_id: str,
    store_id: str,
    product_id: str,
    product_name: str,
    images_bytes: List[bytes],
    angle_tags: Optional[List[str]] = None,
    source: str = "manual_enroll",
) -> Dict[str, Any]:
    """
    Processes 1-6 uploaded product photos:
    - Tight-crops the foreground product if a detector box is clear (or uses clean image)
    - Computes DINOv2 + SigLIP embedding & RapidOCR pack tokens
    - Stores ref in catalog.product_vision_refs + appends immediately to FAISS index
    """
    t0 = time.perf_counter()
    detector = get_detector()
    embedder = get_embedder()
    ensure_store_index_loaded(store_id)

    enrolled_refs: List[Dict[str, Any]] = []
    tags = angle_tags or []

    with _get_db_conn() as conn:
        with conn.cursor() as cur:
            for idx, raw in enumerate(images_bytes):
                img = decode_image_bytes(raw, max_dim=800)
                w, h = img.size

                # Focus on primary box if photo has background clutter
                crop_img = img
                try:
                    dets = detector.detect_objects(img, allow_proposals=False)
                    if dets:
                        best = max(dets, key=lambda d: (d["box"][2] - d["box"][0]) * (d["box"][3] - d["box"][1]))
                        bx = best["box"]
                        area_ratio = ((bx[2] - bx[0]) * (bx[3] - bx[1])) / max(1.0, float(w * h))
                        if 0.12 <= area_ratio <= 0.96:
                            crop_img = img.crop((bx[0], bx[1], bx[2], bx[3]))
                except Exception as exc:
                    logger.debug("Enrollment auto-crop skipped (%s); using full frame", exc)

                emb = embedder.encode_image(crop_img)
                ocr_tokens = embedder.extract_ocr_tokens(crop_img)
                ref_id = new_id("vref")
                tag = tags[idx] if idx < len(tags) and tags[idx] else f"angle_{idx + 1}"
                saved_path = _save_ref_image(store_id, product_id, ref_id, crop_img)
                emb_list = [round(float(x), 6) for x in emb.tolist()]

                cur.execute(
                    """
                    INSERT INTO catalog.product_vision_refs (
                        id, tenant_id, store_id, product_id, angle_tag,
                        image_path, ocr_tokens, embedding_json, model_version, source
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb, %s::jsonb, %s, %s);
                    """,
                    (
                        ref_id,
                        tenant_id,
                        store_id,
                        product_id,
                        tag,
                        saved_path,
                        json.dumps(ocr_tokens),
                        json.dumps(emb_list),
                        "dinov2_siglip_v1",
                        source,
                    ),
                )
                total_vecs = embedder.add_reference(
                    store_id=store_id,
                    ref_id=ref_id,
                    product_id=product_id,
                    product_name=product_name,
                    embedding=emb,
                    ocr_tokens=ocr_tokens,
                    angle_tag=tag,
                )
                enrolled_refs.append({
                    "ref_id": ref_id,
                    "angle_tag": tag,
                    "ocr_tokens": ocr_tokens,
                    "index_size": total_vecs,
                })
        conn.commit()

    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    return {
        "ok": True,
        "product_id": product_id,
        "enrolled_count": len(enrolled_refs),
        "refs": enrolled_refs,
        "latency_ms": elapsed_ms,
    }


def scan_counter_photo(*, store_id: str, image_bytes: bytes) -> Dict[str, Any]:
    """
    Runs Stage 1 object detection + Stage 2 DINOv2/SigLIP/OCR FAISS matching on a counter image.
    """
    t0 = time.perf_counter()
    detector = get_detector()
    embedder = get_embedder()
    ensure_store_index_loaded(store_id)

    img = decode_image_bytes(image_bytes)
    img_w, img_h = img.size
    boxes = detector.detect_objects(img, allow_proposals=True)

    detections: List[Dict[str, Any]] = []
    for idx, b in enumerate(boxes):
        x1, y1, x2, y2 = b["box"]
        det_source = b.get("source", "rfdetr")
        crop = img.crop((x1, y1, x2, y2))
        match_res = embedder.match_crop(store_id, crop, top_k_products=3)

        # Heuristic OpenCV contour proposals are ONLY kept when they strongly match a real SKU or packaging text;
        # empty countertop textures / shadows that fall below threshold are discarded cleanly.
        if det_source == "opencv_proposal":
            top_cand = (match_res.get("candidates") or [None])[0]
            has_ocr_hit = bool(top_cand and top_cand.get("ocr_matched"))
            if match_res["confidence_tier"] == "unmatched":
                continue
            if match_res["confidence_tier"] == "low_confidence" and match_res["confidence"] < 0.66 and not has_ocr_hit:
                continue

        detections.append({
            "box_id": f"box_{len(detections) + 1}",
            "box": [x1, y1, x2, y2],
            "box_norm": [
                round(x1 / max(1, img_w), 4),
                round(y1 / max(1, img_h), 4),
                round(x2 / max(1, img_w), 4),
                round(y2 / max(1, img_h), 4),
            ],
            "det_score": b.get("det_score", 0.5),
            "det_source": det_source,
            "crop_b64": _crop_to_b64_jpeg(crop),
            "ocr_tokens": match_res["ocr_tokens"],
            "confidence": match_res["confidence"],
            "confidence_tier": match_res["confidence_tier"],
            "doubt_reason": match_res["doubt_reason"],
            "candidates": match_res["candidates"],
        })

    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    return {
        "image_width": img_w,
        "image_height": img_h,
        "detector_backend": detector.backend_name,
        "detections": detections,
        "latency_ms": elapsed_ms,
    }
