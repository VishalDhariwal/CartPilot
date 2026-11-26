"""
Unit & Integration Tests for Apache-2.0 Vision Counter Billing.
Covers:
- Confidence tiering & doubt highlighting (`high`, `low_confidence`, `unmatched`)
- Synthetic COCO counter dataset generation from 5-6 sample images
- Detector deduplication & bounding-box sanitization
"""

import json
from pathlib import Path
import sys
import numpy as np
from PIL import Image, ImageDraw

_PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
if str(_PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(_PROJECT_ROOT))
sys.path.insert(0, str(_PROJECT_ROOT / "services" / "vision"))
sys.path.insert(0, str(_PROJECT_ROOT / "scripts" / "vision"))


def test_confidence_tiers_and_doubt_highlighting(tmp_path, monkeypatch):
    from services.vision.app.embedder import ProductEmbedder, _l2_normalize

    emb = ProductEmbedder()
    monkeypatch.setattr(emb.settings, "data_dir", str(tmp_path))

    dim = 64
    v_tata = _l2_normalize(np.eye(1, dim, 0)[0].astype(np.float32))
    v_amul_1k = _l2_normalize(np.eye(1, dim, 1)[0].astype(np.float32))
    # Close lookalike vector (very similar to v_amul_1k -> tests ambiguity highlighting)
    raw_amul_400 = np.eye(1, dim, 1)[0].astype(np.float32) * 0.99 + np.eye(1, dim, 2)[0].astype(np.float32) * 0.14
    v_amul_400 = _l2_normalize(raw_amul_400)

    emb.add_reference("sto_test", "r1", "prod_tata", "Tata Salt 1 kg", v_tata, ["tata", "salt", "1kg"])
    emb.add_reference("sto_test", "r2", "prod_amul_1k", "Amul Masti Dahi 1 kg", v_amul_1k, ["amul", "dahi", "1kg"])
    emb.add_reference("sto_test", "r3", "prod_amul_400", "Amul Masti Dahi 400 g", v_amul_400, ["amul", "dahi", "400g"])

    dummy_crop = Image.new("RGB", (64, 64), (240, 240, 240))
    monkeypatch.setattr(emb, "extract_ocr_tokens", lambda _: [])

    # 1. Clear high-confidence match
    monkeypatch.setattr(emb, "encode_image", lambda _: v_tata)
    res_high = emb.match_crop("sto_test", dummy_crop)
    assert res_high["confidence_tier"] == "high"
    assert res_high["doubt_reason"] is None
    assert res_high["candidates"][0]["product_id"] == "prod_tata"

    # 2. Ambiguous / close margin between 1 kg vs 400 g -> highlighted low_confidence
    monkeypatch.setattr(emb, "encode_image", lambda _: v_amul_1k)
    res_doubt = emb.match_crop("sto_test", dummy_crop)
    assert res_doubt["confidence_tier"] == "low_confidence"
    assert res_doubt["doubt_reason"] is not None

    # 3. Unrecognized vector -> unmatched
    v_unknown = _l2_normalize(np.eye(1, dim, 10)[0].astype(np.float32))
    monkeypatch.setattr(emb, "encode_image", lambda _: v_unknown)
    res_unk = emb.match_crop("sto_test", dummy_crop)
    assert res_unk["confidence_tier"] == "unmatched"


def test_synthetic_counter_dataset_generation(tmp_path):
    from scripts.vision.generate_synthetic_counter import generate_dataset

    refs_dir = tmp_path / "refs"
    out_dir = tmp_path / "coco_out"
    for sku, color in [("sku_maggi", (250, 204, 21)), ("sku_salt", (37, 99, 235))]:
        d = refs_dir / sku
        d.mkdir(parents=True, exist_ok=True)
        for i in range(5):
            im = Image.new("RGB", (220, 220), (245, 245, 245))
            draw = ImageDraw.Draw(im)
            draw.rectangle([45, 45, 175, 175], fill=color)
            im.save(d / f"shot_{i}.jpg")

    stats = generate_dataset(refs_root=refs_dir, out_dir=out_dir, num_images=8, img_size=480)
    assert stats["skus_used"] == 2
    assert stats["train_images"] + stats["valid_images"] + stats["test_images"] == 8
    train_coco = json.loads((out_dir / "train" / "_annotations.coco.json").read_text())
    assert len(train_coco["annotations"]) >= 6
    assert train_coco["categories"][0]["name"] == "item"


def test_empty_counter_proposals_and_ignored_coco_classes():
    from services.vision.app.detector import _IGNORED_COCO_LABELS, _opencv_counter_proposals

    # Subtle empty desk texture should generate zero foreground proposals
    rng = np.random.default_rng(7)
    empty_desk = np.clip(180 + rng.integers(-6, 7, (480, 640, 3)), 0, 255).astype(np.uint8)
    proposals = _opencv_counter_proposals(empty_desk, existing_boxes=[])
    assert proposals == []
    assert "dining table" in _IGNORED_COCO_LABELS
    assert "person" in _IGNORED_COCO_LABELS

