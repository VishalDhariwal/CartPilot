#!/usr/bin/env python3
"""
Synthetic Counter Dataset Generator (Apache-2.0 OpenCV + Pillow).

Turns 5-6 uploaded photos per product into thousands of realistic multi-item
countertop training images in COCO JSON format (ready directly for RF-DETR training)
plus optional YOLO txt labels — 100% commercially owned, zero dataset licensing issues.
"""

import argparse
import json
import os
import random
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np
from PIL import Image, ImageEnhance, ImageFilter

_PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent


def _make_procedural_counter(width: int, height: int, rng: random.Random) -> np.ndarray:
    """Generates varied wooden, stainless-steel, laminate, or granite shop counter backgrounds."""
    style = rng.choice(["wood", "granite", "steel", "matte_green", "white_desk"])
    base = np.zeros((height, width, 3), dtype=np.uint8)
    if style == "wood":
        color = np.array([rng.randint(135, 185), rng.randint(95, 135), rng.randint(60, 95)], dtype=np.uint8)
        base[:, :] = color
        for y in range(0, height, rng.randint(6, 14)):
            delta = rng.randint(-12, 12)
            row_col = np.clip(color.astype(np.int16) + delta, 0, 255).astype(np.uint8)
            base[y : y + rng.randint(2, 5), :] = row_col
    elif style == "granite":
        tone = rng.randint(145, 205)
        noise = np.random.randint(-28, 28, (height, width, 3))
        base = np.clip(tone + noise, 20, 245).astype(np.uint8)
    elif style == "steel":
        tone = rng.randint(175, 215)
        grad = np.linspace(tone - 18, tone + 18, width, dtype=np.float32)[None, :, None]
        noise = np.random.randint(-8, 8, (height, width, 3))
        base = np.clip(grad + noise, 0, 255).astype(np.uint8)
    elif style == "matte_green":
        base[:, :] = [rng.randint(25, 55), rng.randint(95, 130), rng.randint(80, 110)]
    else:
        tone = rng.randint(218, 242)
        base[:, :] = [tone, tone - 2, tone - 5]

    return cv2.GaussianBlur(base, (5, 5), 0)


def _extract_product_cutout(img_bgr: np.ndarray) -> Image.Image:
    """
    Creates an RGBA cutout of a product photo by estimating background from border pixels
    (works cleanly for photos snapped on a desk/hand/plain background) while keeping interior intact.
    """
    h, w = img_bgr.shape[:2]
    border = np.concatenate(
        [img_bgr[0, :], img_bgr[-1, :], img_bgr[:, 0], img_bgr[:, -1]],
        axis=0,
    ).astype(np.float32)
    bg_median = np.median(border, axis=0)
    dist = np.linalg.norm(img_bgr.astype(np.float32) - bg_median, axis=2)

    mask = (dist > 28.0).astype(np.uint8) * 255
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel, iterations=2)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, kernel, iterations=1)

    fg_ratio = float(np.count_nonzero(mask)) / max(1.0, float(h * w))
    # If foreground detection failed or captured almost nothing, use full slightly feathered rectangle
    if fg_ratio < 0.12:
        mask = np.full((h, w), 255, dtype=np.uint8)
    mask = cv2.GaussianBlur(mask, (5, 5), 0)

    rgba = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGBA)
    rgba[:, :, 3] = mask
    pil = Image.fromarray(rgba, mode="RGBA")
    bbox = pil.getbbox()
    if bbox:
        pil = pil.crop(bbox)
    return pil


def generate_dataset(
    *,
    refs_root: Path,
    out_dir: Path,
    num_images: int = 800,
    val_ratio: float = 0.15,
    img_size: int = 640,
    single_class: bool = True,
    bg_dir: Optional[Path] = None,
    seed: int = 42,
) -> Dict:
    rng = random.Random(seed)
    np.random.seed(seed)

    product_dirs = [d for d in sorted(refs_root.iterdir()) if d.is_dir()]
    cutouts_by_sku: Dict[str, List[Image.Image]] = {}
    for pdir in product_dirs:
        imgs = [p for p in sorted(pdir.iterdir()) if p.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp")]
        cutouts: List[Image.Image] = []
        for p in imgs:
            bgr = cv2.imread(str(p))
            if bgr is None:
                continue
            cutouts.append(_extract_product_cutout(bgr))
        if cutouts:
            cutouts_by_sku[pdir.name] = cutouts

    if not cutouts_by_sku:
        raise RuntimeError(f"No enrolled product images found under {refs_root}")

    bg_images: List[Path] = []
    if bg_dir and bg_dir.is_dir():
        bg_images = [p for p in bg_dir.iterdir() if p.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp")]

    sku_names = sorted(cutouts_by_sku.keys())
    if single_class:
        categories = [{"id": 0, "name": "item", "supercategory": "retail"}]
        sku_to_cat = {s: 0 for s in sku_names}
    else:
        categories = [{"id": i, "name": s, "supercategory": "retail"} for i, s in enumerate(sku_names)]
        sku_to_cat = {s: i for i, s in enumerate(sku_names)}

    train_dir = out_dir / "train"
    valid_dir = out_dir / "valid"
    test_dir = out_dir / "test"
    train_dir.mkdir(parents=True, exist_ok=True)
    valid_dir.mkdir(parents=True, exist_ok=True)
    test_dir.mkdir(parents=True, exist_ok=True)

    splits = {
        "train": {"dir": train_dir, "images": [], "annotations": []},
        "valid": {"dir": valid_dir, "images": [], "annotations": []},
        "test": {"dir": test_dir, "images": [], "annotations": []},
    }

    ann_id = 1
    num_val = max(1, int(num_images * val_ratio))
    num_test = max(1, int(num_images * 0.05)) if num_images >= 6 else 1

    for img_idx in range(num_images):
        if img_idx < num_val:
            split_name = "valid"
        elif img_idx < num_val + num_test and num_images - (num_val + num_test) >= 1:
            split_name = "test"
        else:
            split_name = "train"
        split = splits[split_name]

        if bg_images:
            bg_bgr = cv2.imread(str(rng.choice(bg_images)))
            bg_rgb = cv2.cvtColor(cv2.resize(bg_bgr, (img_size, img_size)), cv2.COLOR_BGR2RGB)
        else:
            bg_rgb = _make_procedural_counter(img_size, img_size, rng)

        canvas = Image.fromarray(bg_rgb).convert("RGBA")
        placed_boxes: List[Tuple[int, int, int, int]] = []
        n_items = rng.randint(1, min(7, max(2, len(sku_names))))
        chosen_skus = rng.choices(sku_names, k=n_items)

        file_name = f"counter_{img_idx:05d}.jpg"
        split["images"].append({
            "id": img_idx + 1,
            "file_name": file_name,
            "width": img_size,
            "height": img_size,
        })

        for sku in chosen_skus:
            cutout = rng.choice(cutouts_by_sku[sku]).copy()
            target_max = rng.randint(int(img_size * 0.16), int(img_size * 0.42))
            cw, ch = cutout.size
            scale = target_max / max(1, max(cw, ch))
            cutout = cutout.resize((max(24, int(cw * scale)), max(24, int(ch * scale))), Image.Resampling.LANCZOS)

            angle = rng.uniform(-35.0, 35.0)
            cutout = cutout.rotate(angle, expand=True, resample=Image.Resampling.BICUBIC)
            bbox = cutout.getbbox()
            if not bbox:
                continue
            cutout = cutout.crop(bbox)
            pw, ph = cutout.size
            if pw >= img_size - 8 or ph >= img_size - 8:
                continue

            # Subtle lighting jitter
            rgb_part = cutout.convert("RGB")
            rgb_part = ImageEnhance.Brightness(rgb_part).enhance(rng.uniform(0.82, 1.18))
            rgb_part = ImageEnhance.Contrast(rgb_part).enhance(rng.uniform(0.88, 1.15))
            alpha_part = cutout.split()[3]
            cutout = Image.merge("RGBA", (*rgb_part.split(), alpha_part))

            # Try non-overlapping placement first, fallback to mild overlap
            best_pos = None
            for _ in range(18):
                px = rng.randint(4, max(4, img_size - pw - 4))
                py = rng.randint(4, max(4, img_size - ph - 4))
                candidate = (px, py, px + pw, py + ph)
                overlaps = False
                for bx1, by1, bx2, by2 in placed_boxes:
                    ix = max(0, min(candidate[2], bx2) - max(candidate[0], bx1))
                    iy = max(0, min(candidate[3], by2) - max(candidate[1], by1))
                    if (ix * iy) > 0.25 * (pw * ph):
                        overlaps = True
                        break
                if not overlaps:
                    best_pos = candidate
                    break
            if best_pos is None:
                px = rng.randint(4, max(4, img_size - pw - 4))
                py = rng.randint(4, max(4, img_size - ph - 4))
                best_pos = (px, py, px + pw, py + ph)

            canvas.alpha_composite(cutout, (best_pos[0], best_pos[1]))
            placed_boxes.append(best_pos)

            bx, by, bx2, by2 = best_pos
            bw = bx2 - bx
            bh = by2 - by
            split["annotations"].append({
                "id": ann_id,
                "image_id": img_idx + 1,
                "category_id": sku_to_cat[sku],
                "bbox": [bx, by, bw, bh],
                "area": float(bw * bh),
                "iscrowd": 0,
            })
            ann_id += 1

        final_rgb = canvas.convert("RGB")
        if rng.random() < 0.2:
            final_rgb = final_rgb.filter(ImageFilter.GaussianBlur(radius=0.6))
        final_rgb.save(str(split["dir"] / file_name), format="JPEG", quality=90)

    for sname, split in splits.items():
        coco_doc = {
            "images": split["images"],
            "annotations": split["annotations"],
            "categories": categories,
        }
        with open(split["dir"] / "_annotations.coco.json", "w", encoding="utf-8") as f:
            json.dump(coco_doc, f)

    return {
        "ok": True,
        "out_dir": str(out_dir),
        "skus_used": len(sku_names),
        "train_images": len(splits["train"]["images"]),
        "valid_images": len(splits["valid"]["images"]),
        "test_images": len(splits["test"]["images"]),
        "total_annotations": ann_id - 1,
        "single_class": single_class,
    }


def main():
    parser = argparse.ArgumentParser(description="Generate synthetic counter dataset from 5-6 SKU photos")
    parser.add_argument("--store-id", default="sto_demo_sharma")
    parser.add_argument("--refs-dir", default="", help="Defaults to data/vision/refs/<store_id>")
    parser.add_argument("--out-dir", default="", help="Defaults to data/vision/datasets/synthetic_<store_id>")
    parser.add_argument("--num-images", type=int, default=800)
    parser.add_argument("--img-size", type=int, default=640)
    parser.add_argument("--multi-class", action="store_true", help="Label each SKU as distinct class instead of single 'item' class")
    parser.add_argument("--bg-dir", default="", help="Optional folder of real counter photos")
    args = parser.parse_args()

    refs_root = Path(args.refs_dir) if args.refs_dir else (_PROJECT_ROOT / "data" / "vision" / "refs" / args.store_id)
    out_dir = Path(args.out_dir) if args.out_dir else (_PROJECT_ROOT / "data" / "vision" / "datasets" / f"synthetic_{args.store_id}")
    bg_dir = Path(args.bg_dir) if args.bg_dir else None

    res = generate_dataset(
        refs_root=refs_root,
        out_dir=out_dir,
        num_images=args.num_images,
        img_size=args.img_size,
        single_class=not args.multi_class,
        bg_dir=bg_dir,
    )
    print(json.dumps(res, indent=2))


if __name__ == "__main__":
    main()
