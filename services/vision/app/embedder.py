"""
Apache-2.0 / MIT Few-Shot Visual + Text Matcher:
- DINOv2 (facebook/dinov2-small) for fine packaging shape & texture similarity
- SigLIP (google/siglip-base-patch16-224) for semantic brand/label visual alignment
- RapidOCR (ONNX Runtime) + OpenCV CLAHE contrast prep for reading weights/pack text
- Per-store FAISS cosine similarity index persisted on disk
"""

import json
import logging
import os
import re
import threading
from typing import Any, Dict, List, Optional, Tuple

import cv2
import faiss
import numpy as np
from PIL import Image
import torch
from transformers import AutoImageProcessor, AutoModel

from .config import get_settings

logger = logging.getLogger("cartpilot.vision.embedder")


def _select_device() -> str:
    if torch.cuda.is_available():
        return "cuda"
    if torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def _l2_normalize(vec: np.ndarray) -> np.ndarray:
    norm = float(np.linalg.norm(vec))
    if norm <= 1e-12:
        return vec.astype(np.float32)
    return (vec / norm).astype(np.float32)


def _tokenize(text: str) -> List[str]:
    return [t for t in re.findall(r"[a-z0-9]+", (text or "").lower()) if len(t) >= 2]


def _ocr_similarity_boost(crop_tokens: List[str], product_name: str, ref_ocr_tokens: List[str]) -> Tuple[float, List[str]]:
    if not crop_tokens:
        return 0.0, []
    crop_set = set(crop_tokens)
    target_set = set(_tokenize(product_name)) | {t.lower() for t in (ref_ocr_tokens or []) if t}
    if not target_set:
        return 0.0, []
    matched = sorted(crop_set & target_set)
    if not matched:
        return 0.0, []

    # Numeric pack weights like 500g / 1kg / 750ml carry extra disambiguating weight
    bonus = 0.0
    for tok in matched:
        bonus += 0.035 if any(ch.isdigit() for ch in tok) else 0.02
    return min(0.14, bonus), matched


class ProductEmbedder:
    """
    Singleton feature extractor combining DINOv2 + SigLIP + RapidOCR + FAISS per-store indexes.
    """

    def __init__(self) -> None:
        self.settings = get_settings()
        self.device = _select_device()
        self._lock = threading.RLock()

        self._dino_proc = None
        self._dino_model = None
        self._siglip_proc = None
        self._siglip_model = None
        self._ocr = None
        self._dim: Optional[int] = None

        # store_id -> (faiss.IndexFlatIP, list_of_metadata_dicts)
        self._indexes: Dict[str, Tuple[faiss.IndexFlatIP, List[Dict[str, Any]]]] = {}

    def load_models(self) -> None:
        with self._lock:
            if self._dino_model is None:
                logger.info("Loading Apache-2.0 DINOv2 (%s) on %s", self.settings.dinov2_model, self.device)
                self._dino_proc = AutoImageProcessor.from_pretrained(self.settings.dinov2_model)
                self._dino_model = AutoModel.from_pretrained(self.settings.dinov2_model).to(self.device).eval()

            if self.settings.enable_siglip and self._siglip_model is None:
                try:
                    logger.info("Loading Apache-2.0 SigLIP (%s) on %s", self.settings.siglip_model, self.device)
                    self._siglip_proc = AutoImageProcessor.from_pretrained(self.settings.siglip_model)
                    siglip_full = AutoModel.from_pretrained(self.settings.siglip_model).to(self.device).eval()
                    self._siglip_model = getattr(siglip_full, "vision_model", siglip_full)
                except Exception as exc:
                    logger.warning("SigLIP disabled after load failure (%s); using DINOv2 only", exc)
                    self._siglip_model = None

            if self.settings.enable_ocr and self._ocr is None:
                try:
                    from rapidocr_onnxruntime import RapidOCR

                    self._ocr = RapidOCR()
                    logger.info("Loaded Apache-2.0 RapidOCR ONNX engine")
                except Exception as exc:
                    logger.warning("RapidOCR unavailable (%s); continuing without OCR boost", exc)
                    self._ocr = None

    def extract_ocr_tokens(self, crop_pil: Image.Image) -> List[str]:
        self.load_models()
        if self._ocr is None:
            return []
        try:
            rgb = np.array(crop_pil.convert("RGB"))
            # CLAHE lighting normalization reduces glossy foil reflections on retail pouches
            lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB)
            l, a, b = cv2.split(lab)
            clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
            enhanced = cv2.cvtColor(cv2.merge((clahe.apply(l), a, b)), cv2.COLOR_LAB2BGR)
            res, _ = self._ocr(enhanced)
            tokens: List[str] = []
            for item in res or []:
                text = str(item[1]) if len(item) >= 2 else ""
                tokens.extend(_tokenize(text))
            return list(dict.fromkeys(tokens))[:32]
        except Exception as exc:
            logger.debug("RapidOCR skipped crop: %s", exc)
            return []

    def encode_image(self, crop_pil: Image.Image) -> np.ndarray:
        self.load_models()
        img = crop_pil.convert("RGB")
        parts: List[np.ndarray] = []

        with torch.no_grad():
            dino_inputs = self._dino_proc(images=img, return_tensors="pt")
            dino_inputs = {k: v.to(self.device) for k, v in dino_inputs.items()}
            dino_out = self._dino_model(**dino_inputs)
            if getattr(dino_out, "pooler_output", None) is not None:
                dino_feat = dino_out.pooler_output[0]
            else:
                dino_feat = dino_out.last_hidden_state[:, 0, :][0]
            dino_vec = _l2_normalize(dino_feat.detach().cpu().numpy())
            parts.append(dino_vec * 0.60)

            if self._siglip_model is not None and self._siglip_proc is not None:
                sig_inputs = self._siglip_proc(images=img, return_tensors="pt")
                sig_inputs = {k: v.to(self.device) for k, v in sig_inputs.items()}
                sig_out = self._siglip_model(**sig_inputs)
                if getattr(sig_out, "pooler_output", None) is not None:
                    sig_feat = sig_out.pooler_output[0]
                else:
                    sig_feat = sig_out.last_hidden_state.mean(dim=1)[0]
                sig_vec = _l2_normalize(sig_feat.detach().cpu().numpy())
                parts.append(sig_vec * 0.40)

        combined = _l2_normalize(np.concatenate(parts, axis=0))
        self._dim = int(combined.shape[0])
        return combined

    def _index_paths(self, store_id: str) -> Tuple[str, str]:
        idx_dir = os.path.join(self.settings.data_dir, "indexes")
        os.makedirs(idx_dir, exist_ok=True)
        safe_id = re.sub(r"[^a-zA-Z0-9_-]", "_", store_id)
        return (
            os.path.join(idx_dir, f"{safe_id}.faiss"),
            os.path.join(idx_dir, f"{safe_id}.meta.json"),
        )

    def _load_or_init_store_index(self, store_id: str, dim: int) -> Tuple[faiss.IndexFlatIP, List[Dict[str, Any]]]:
        with self._lock:
            if store_id in self._indexes:
                idx, meta = self._indexes[store_id]
                if idx.d == dim:
                    return idx, meta

            faiss_path, meta_path = self._index_paths(store_id)
            if os.path.isfile(faiss_path) and os.path.isfile(meta_path):
                try:
                    idx = faiss.read_index(faiss_path)
                    if idx.d == dim:
                        with open(meta_path, "r", encoding="utf-8") as f:
                            meta = json.load(f)
                        self._indexes[store_id] = (idx, meta)
                        return idx, meta
                except Exception as exc:
                    logger.warning("Failed reading FAISS index for %s (%s); creating empty", store_id, exc)

            idx = faiss.IndexFlatIP(dim)
            meta: List[Dict[str, Any]] = []
            self._indexes[store_id] = (idx, meta)
            return idx, meta

    def _save_store_index(self, store_id: str, idx: faiss.IndexFlatIP, meta: List[Dict[str, Any]]) -> None:
        faiss_path, meta_path = self._index_paths(store_id)
        faiss.write_index(idx, faiss_path)
        with open(meta_path, "w", encoding="utf-8") as f:
            json.dump(meta, f)

    def add_reference(
        self,
        store_id: str,
        ref_id: str,
        product_id: str,
        product_name: str,
        embedding: np.ndarray,
        ocr_tokens: Optional[List[str]] = None,
        angle_tag: str = "front",
    ) -> int:
        vec = _l2_normalize(embedding).reshape(1, -1)
        dim = int(vec.shape[1])
        with self._lock:
            idx, meta = self._load_or_init_store_index(store_id, dim)
            # Replace if re-enrolling same ref_id is avoided; keep metadata aligned 1:1 with FAISS row id
            idx.add(vec)
            meta.append({
                "ref_id": ref_id,
                "product_id": product_id,
                "product_name": product_name,
                "ocr_tokens": ocr_tokens or [],
                "angle_tag": angle_tag,
            })
            self._save_store_index(store_id, idx, meta)
            return idx.ntotal

    def rebuild_store_index(self, store_id: str, rows: List[Dict[str, Any]]) -> int:
        with self._lock:
            valid_rows = [r for r in rows if r.get("embedding_json")]
            if not valid_rows:
                faiss_path, meta_path = self._index_paths(store_id)
                for p in (faiss_path, meta_path):
                    if os.path.isfile(p):
                        os.remove(p)
                self._indexes.pop(store_id, None)
                return 0

            vecs = np.array([_l2_normalize(np.array(r["embedding_json"], dtype=np.float32)) for r in valid_rows], dtype=np.float32)
            idx = faiss.IndexFlatIP(int(vecs.shape[1]))
            idx.add(vecs)
            meta = [
                {
                    "ref_id": r["id"],
                    "product_id": r["product_id"],
                    "product_name": r.get("product_name", ""),
                    "ocr_tokens": r.get("ocr_tokens") or [],
                    "angle_tag": r.get("angle_tag") or "front",
                }
                for r in valid_rows
            ]
            self._indexes[store_id] = (idx, meta)
            self._save_store_index(store_id, idx, meta)
            return idx.ntotal

    def match_crop(
        self,
        store_id: str,
        crop_pil: Image.Image,
        top_k_products: int = 3,
    ) -> Dict[str, Any]:
        """
        Matches a counter crop against the store's FAISS index and scores confidence tier.
        Returns candidates + confidence_tier ('high' | 'low_confidence' | 'unmatched') + doubt_reason.
        """
        vec = self.encode_image(crop_pil)
        ocr_tokens = self.extract_ocr_tokens(crop_pil)
        dim = int(vec.shape[0])

        with self._lock:
            idx, meta = self._load_or_init_store_index(store_id, dim)
            ntotal = idx.ntotal
            if ntotal == 0 or not meta:
                return {
                    "ocr_tokens": ocr_tokens,
                    "confidence": 0.0,
                    "confidence_tier": "unmatched",
                    "doubt_reason": "No reference photos enrolled for this store yet",
                    "candidates": [],
                }

            k = min(ntotal, 18)
            scores, indices = idx.search(vec.reshape(1, -1), k)

        # Group best similarity per product_id across its 5-6 reference angles
        per_product: Dict[str, Dict[str, Any]] = {}
        for raw_score, row_idx in zip(scores[0], indices[0]):
            if row_idx < 0 or row_idx >= len(meta):
                continue
            m = meta[row_idx]
            pid = m["product_id"]
            visual_score = float(raw_score)
            ocr_bonus, matched_words = _ocr_similarity_boost(
                ocr_tokens,
                m.get("product_name", ""),
                m.get("ocr_tokens", []),
            )
            combined_score = min(0.99, max(0.0, visual_score + ocr_bonus))
            prev = per_product.get(pid)
            if prev is None or combined_score > prev["score"]:
                per_product[pid] = {
                    "product_id": pid,
                    "product_name": m.get("product_name", ""),
                    "score": round(combined_score, 4),
                    "visual_score": round(visual_score, 4),
                    "ocr_matched": matched_words,
                }

        ranked = sorted(per_product.values(), key=lambda c: c["score"], reverse=True)[:top_k_products]
        if not ranked:
            return {
                "ocr_tokens": ocr_tokens,
                "confidence": 0.0,
                "confidence_tier": "unmatched",
                "doubt_reason": "Unrecognized item — tap to assign product",
                "candidates": [],
            }

        top = ranked[0]
        second = ranked[1] if len(ranked) > 1 else None
        top_score = float(top["score"])
        margin = (top_score - float(second["score"])) if second else 1.0

        hi = self.settings.high_confidence_threshold
        lo = self.settings.low_confidence_threshold
        min_margin = self.settings.ambiguity_margin_threshold

        if top_score < lo:
            tier = "unmatched"
            doubt_reason = f"Low visual match ({int(round(top_score * 100))}%) — tap to select item"
        elif top_score < hi:
            tier = "low_confidence"
            if second and margin < min_margin:
                doubt_reason = f"Similar look ({int(round(top_score * 100))}%) — verify {top['product_name'] or 'item'} vs {second['product_name'] or 'other'}"
            else:
                doubt_reason = f"Low confidence ({int(round(top_score * 100))}%) — please confirm"
        elif second and margin < min_margin:
            tier = "low_confidence"
            doubt_reason = f"Close match with '{second['product_name'] or 'similar pack'}' — please confirm"
        else:
            tier = "high"
            doubt_reason = None

        return {
            "ocr_tokens": ocr_tokens,
            "confidence": round(top_score, 4),
            "confidence_tier": tier,
            "doubt_reason": doubt_reason,
            "candidates": ranked,
        }


_embedder_singleton: Optional[ProductEmbedder] = None


def get_embedder() -> ProductEmbedder:
    global _embedder_singleton
    if _embedder_singleton is None:
        _embedder_singleton = ProductEmbedder()
    return _embedder_singleton
