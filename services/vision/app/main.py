"""
CartPilot Vision Microservice (:8010)
Runs natively on macOS Apple M4 (MPS) for Apache-2.0 RF-DETR/YOLOX detection,
DINOv2 + SigLIP feature extraction, RapidOCR text recognition, and FAISS matching.
"""

from contextlib import asynccontextmanager
import base64
import logging
import sys
from pathlib import Path
from typing import List, Optional

from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from pydantic import BaseModel, Field

_SERVICE_ROOT = str(Path(__file__).resolve().parent.parent)
if _SERVICE_ROOT not in sys.path:
    sys.path.insert(0, _SERVICE_ROOT)

_PROJECT_ROOT = str(Path(__file__).resolve().parent.parent.parent.parent)
if _PROJECT_ROOT not in sys.path:
    sys.path.insert(0, _PROJECT_ROOT)

from .config import get_settings
from .detector import get_detector
from .embedder import get_embedder
from .pipeline import (
    enroll_product_photos,
    rebuild_store_index_from_db,
    scan_counter_photo,
)

logger = logging.getLogger("cartpilot.vision")
settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("CartPilot Vision service ready on port %s (detector=%s)", settings.port, settings.vision_detector)
    try:
        yield
    finally:
        logger.info("CartPilot Vision service stopped")


app = FastAPI(
    title="CartPilot Vision Service",
    description="Apache-2.0 Counter Item Detection & Few-Shot Product Recognition",
    version="0.1.0",
    lifespan=lifespan,
)


def _verify_service_token(x_cp_vision_token: Optional[str]) -> None:
    if settings.vision_service_token and x_cp_vision_token != settings.vision_service_token:
        raise HTTPException(status_code=403, detail="Invalid vision service token")


class Base64EnrollRequest(BaseModel):
    tenant_id: str
    store_id: str
    product_id: str
    product_name: str
    images_b64: List[str] = Field(..., min_items=1, max_items=10)
    angle_tags: Optional[List[str]] = None
    source: str = "manual_enroll"


class Base64ScanRequest(BaseModel):
    store_id: str
    image_b64: str


class RebuildIndexRequest(BaseModel):
    store_id: str


@app.get("/healthz")
def healthz():
    det = get_detector()
    emb = get_embedder()
    return {
        "status": "ok",
        "service": "vision",
        "port": settings.port,
        "detector": settings.vision_detector,
        "detector_device": det.device,
        "embedder_device": emb.device,
    }


@app.post("/internal/vision/enroll")
async def internal_enroll_multipart(
    tenant_id: str = Form(...),
    store_id: str = Form(...),
    product_id: str = Form(...),
    product_name: str = Form(...),
    angle_tags: Optional[str] = Form(None),
    source: str = Form("manual_enroll"),
    files: List[UploadFile] = File(...),
    x_cp_vision_token: Optional[str] = Header(None),
):
    _verify_service_token(x_cp_vision_token)
    raw_list = [await f.read() for f in files[:10]]
    raw_list = [r for r in raw_list if r]
    if not raw_list:
        raise HTTPException(status_code=400, detail="At least one valid image is required")
    parsed_tags = [t.strip() for t in angle_tags.split(",")] if angle_tags else None
    return enroll_product_photos(
        tenant_id=tenant_id,
        store_id=store_id,
        product_id=product_id,
        product_name=product_name,
        images_bytes=raw_list,
        angle_tags=parsed_tags,
        source=source,
    )


@app.post("/internal/vision/enroll-json")
def internal_enroll_json(
    req: Base64EnrollRequest,
    x_cp_vision_token: Optional[str] = Header(None),
):
    _verify_service_token(x_cp_vision_token)
    raw_list: List[bytes] = []
    for item in req.images_b64:
        b64_payload = item.split(",", 1)[1] if "," in item else item
        raw_list.append(base64.b64decode(b64_payload))
    return enroll_product_photos(
        tenant_id=req.tenant_id,
        store_id=req.store_id,
        product_id=req.product_id,
        product_name=req.product_name,
        images_bytes=raw_list,
        angle_tags=req.angle_tags,
        source=req.source,
    )


@app.post("/internal/vision/scan")
async def internal_scan_multipart(
    store_id: str = Form(...),
    file: UploadFile = File(...),
    x_cp_vision_token: Optional[str] = Header(None),
):
    _verify_service_token(x_cp_vision_token)
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Empty image uploaded")
    return scan_counter_photo(store_id=store_id, image_bytes=raw)


@app.post("/internal/vision/scan-json")
def internal_scan_json(
    req: Base64ScanRequest,
    x_cp_vision_token: Optional[str] = Header(None),
):
    _verify_service_token(x_cp_vision_token)
    b64_payload = req.image_b64.split(",", 1)[1] if "," in req.image_b64 else req.image_b64
    raw = base64.b64decode(b64_payload)
    return scan_counter_photo(store_id=req.store_id, image_bytes=raw)


@app.post("/internal/vision/rebuild-index")
def internal_rebuild_index(
    req: RebuildIndexRequest,
    x_cp_vision_token: Optional[str] = Header(None),
):
    _verify_service_token(x_cp_vision_token)
    count = rebuild_store_index_from_db(req.store_id)
    return {"ok": True, "store_id": req.store_id, "vectors": count}
