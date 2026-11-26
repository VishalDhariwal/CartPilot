"""
Apache-2.0 Counter Object Detector (RF-DETR Nano/Small or YOLOX-S)
with OpenCV foreground contour proposal fallback for zero-shot kirana packets.
"""

import logging
import os
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np
from PIL import Image
import torch

from .config import get_settings

logger = logging.getLogger("cartpilot.vision.detector")

# Non-merchandise COCO classes (tables, furniture, electronics, people) that appear on counters
_IGNORED_COCO_LABELS = {
    "person",
    "dining table",
    "chair",
    "couch",
    "bed",
    "bench",
    "laptop",
    "tv",
    "keyboard",
    "mouse",
    "remote",
    "cell phone",
    "refrigerator",
    "sink",
    "oven",
    "microwave",
    "toaster",
    "toilet",
    "car",
    "truck",
    "bus",
    "bicycle",
    "motorcycle",
    "cat",
    "dog",
    "potted plant",
    "clock",
    "backpack",
    "handbag",
}


def _select_device() -> str:
    if torch.cuda.is_available():
        return "cuda"
    if torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def _iou(a: List[int], b: List[int]) -> float:
    x1 = max(a[0], b[0])
    y1 = max(a[1], b[1])
    x2 = min(a[2], b[2])
    y2 = min(a[3], b[3])
    inter = max(0, x2 - x1) * max(0, y2 - y1)
    if inter <= 0:
        return 0.0
    area_a = max(1, (a[2] - a[0]) * (a[3] - a[1]))
    area_b = max(1, (b[2] - b[0]) * (b[3] - b[1]))
    return inter / float(area_a + area_b - inter)


def _dedupe_boxes(boxes: List[Dict], iou_threshold: float = 0.55) -> List[Dict]:
    ordered = sorted(boxes, key=lambda b: float(b.get("det_score", 0.0)), reverse=True)
    kept: List[Dict] = []
    for cand in ordered:
        cbox = cand["box"]
        if any(_iou(cbox, k["box"]) >= iou_threshold for k in kept):
            continue
        kept.append(cand)
    return kept


def _opencv_counter_proposals(
    image_rgb: np.ndarray,
    existing_boxes: List[Dict],
    max_proposals: int = 5,
) -> List[Dict]:
    """
    Conservative OpenCV contour proposal generator for packaged pouches missed by COCO classes.
    Filters out flat/empty desk textures, shadows, and wall/table edges.
    """
    h, w = image_rgb.shape[:2]
    img_area = float(h * w)
    if img_area <= 0:
        return []

    gray = cv2.cvtColor(image_rgb, cv2.COLOR_RGB2GRAY)
    blurred = cv2.GaussianBlur(gray, (5, 5), 0)
    edges = cv2.Canny(blurred, 75, 185)
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (9, 9))
    closed = cv2.morphologyEx(edges, cv2.MORPH_CLOSE, kernel, iterations=2)
    dilated = cv2.dilate(closed, kernel, iterations=1)

    contours, _ = cv2.findContours(dilated, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    proposals: List[Dict] = []
    for cnt in contours:
        x, y, bw, bh = cv2.boundingRect(cnt)
        area = float(bw * bh)
        # Skip small speckles and huge empty counter patches
        if area < 0.025 * img_area or area > 0.45 * img_area:
            continue
        if bw < 48 or bh < 48:
            continue
        # Reject elongated desk-edge / shelf borders spanning almost the entire frame
        if bw > 0.85 * w or bh > 0.85 * h:
            continue

        x1, y1, x2, y2 = int(x), int(y), int(min(w, x + bw)), int(min(h, y + bh))
        box = [x1, y1, x2, y2]
        if any(_iou(box, ex["box"]) >= 0.30 for ex in existing_boxes):
            continue

        # Reject flat empty tabletop/wall patches by checking texture contrast & edge richness
        crop_gray = gray[y1:y2, x1:x2]
        crop_edges = edges[y1:y2, x1:x2]
        std_dev = float(np.std(crop_gray))
        edge_density = float(np.count_nonzero(crop_edges)) / max(1.0, area)
        if std_dev < 22.0 or edge_density < 0.015:
            continue

        proposals.append({
            "box": box,
            "det_score": round(min(0.45, 0.25 + (area / img_area) * 0.4), 3),
            "det_label": "counter_item",
            "source": "opencv_proposal",
        })

    proposals = _dedupe_boxes(proposals, iou_threshold=0.45)[:max_proposals]
    return proposals


class CounterDetector:
    """
    Singleton Apache-2.0 detector supporting RF-DETR (Nano/Small) and YOLOX-S,
    with lazy model loading so service startup stays instant.
    """

    def __init__(self) -> None:
        self.settings = get_settings()
        self.device = _select_device()
        self._model = None
        self._backend: Optional[str] = None
        self._class_names: Dict[int, str] = {}

    def _resolve_custom_rfdetr_weights(self) -> Optional[str]:
        if self.settings.rfdetr_weights_path and os.path.isfile(self.settings.rfdetr_weights_path):
            return self.settings.rfdetr_weights_path
        candidate = os.path.join(self.settings.weights_dir, f"rfdetr_{self.settings.rfdetr_variant}_cartpilot.pth")
        if os.path.isfile(candidate):
            return candidate
        return None

    def load(self) -> None:
        if self._model is not None:
            return

        if self.settings.vision_detector == "yolox":
            try:
                from yolox.models import Yolox  # type: ignore

                weight_name = "yolox_s"
                self._model = Yolox.from_pretrained(weight_name)
                self._backend = "yolox"
                logger.info("Loaded Apache-2.0 YOLOX (%s) detector", weight_name)
                return
            except Exception as exc:
                logger.warning("YOLOX load unavailable (%s), falling back to RF-DETR", exc)

        from rfdetr import RFDETRNano, RFDETRSmall

        custom_weights = self._resolve_custom_rfdetr_weights()
        cls = RFDETRSmall if self.settings.rfdetr_variant == "small" else RFDETRNano
        kwargs: Dict = {"device": self.device}
        if custom_weights:
            kwargs["pretrain_weights"] = custom_weights
            logger.info("Loading fine-tuned RF-DETR (%s) from %s on %s", self.settings.rfdetr_variant, custom_weights, self.device)
        else:
            logger.info("Loading Apache-2.0 RF-DETR (%s) on %s", self.settings.rfdetr_variant, self.device)

        self._model = cls(**kwargs)
        self._backend = "rfdetr"
        raw_names = getattr(self._model, "class_names", None)
        if isinstance(raw_names, dict):
            self._class_names = {int(k): str(v) for k, v in raw_names.items()}
        elif isinstance(raw_names, (list, tuple)):
            self._class_names = {i: str(v) for i, v in enumerate(raw_names)}
        else:
            self._class_names = {}

    @property
    def backend_name(self) -> str:
        return self._backend or self.settings.vision_detector

    def detect_objects(self, image_pil: Image.Image, allow_proposals: bool = True) -> List[Dict]:
        """
        Detects bounding boxes [x1, y1, x2, y2] in pixel coordinates for all items on the counter.
        """
        self.load()
        w, h = image_pil.size
        boxes: List[Dict] = []

        if self._backend == "rfdetr":
            det = self._model.predict(image_pil, threshold=self.settings.detect_conf_threshold)
            # supervision.Detections
            xyxy = getattr(det, "xyxy", np.zeros((0, 4)))
            confs = getattr(det, "confidence", None)
            cls_ids = getattr(det, "class_id", None)
            for idx in range(len(xyxy)):
                coords = xyxy[idx]
                x1 = max(0, min(w - 1, int(round(coords[0]))))
                y1 = max(0, min(h - 1, int(round(coords[1]))))
                x2 = max(x1 + 1, min(w, int(round(coords[2]))))
                y2 = max(y1 + 1, min(h, int(round(coords[3]))))
                # Ignore giant whole-counter table detections (>90% of frame) if multiple items exist
                box_area = (x2 - x1) * (y2 - y1)
                if len(xyxy) > 1 and box_area > 0.90 * w * h:
                    continue
                conf_val = float(confs[idx]) if confs is not None and idx < len(confs) else 0.5
                cid = int(cls_ids[idx]) if cls_ids is not None and idx < len(cls_ids) else -1
                label = str(self._class_names.get(cid, "item")).strip().lower()
                if label in _IGNORED_COCO_LABELS:
                    continue
                if box_area > 0.72 * w * h and label in ("item", "dining table", "book"):
                    continue
                boxes.append({
                    "box": [x1, y1, x2, y2],
                    "det_score": round(conf_val, 3),
                    "det_label": label,
                    "source": "rfdetr",
                })
        elif self._backend == "yolox":
            res = self._model(image_pil)
            for item in getattr(res, "boxes", []) or []:
                x1, y1, x2, y2 = [int(round(v)) for v in item[:4]]
                boxes.append({
                    "box": [max(0, x1), max(0, y1), min(w, x2), min(h, y2)],
                    "det_score": round(float(item[4]) if len(item) > 4 else 0.5, 3),
                    "det_label": "item",
                    "source": "yolox",
                })

        boxes = _dedupe_boxes(boxes)

        has_custom_weights = self._backend == "rfdetr" and bool(self._resolve_custom_rfdetr_weights())
        if allow_proposals and not has_custom_weights and len(boxes) < 4:
            np_rgb = np.array(image_pil.convert("RGB"))
            proposals = _opencv_counter_proposals(np_rgb, boxes)
            boxes = _dedupe_boxes(boxes + proposals, iou_threshold=0.45)

        return boxes


_detector_singleton: Optional[CounterDetector] = None


def get_detector() -> CounterDetector:
    global _detector_singleton
    if _detector_singleton is None:
        _detector_singleton = CounterDetector()
    return _detector_singleton
