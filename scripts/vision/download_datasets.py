#!/usr/bin/env python3
"""
Download / Prepare Public Retail Datasets for Counter Detector Training.

Default mode fetches ONLY commercial-safe CC BY 4.0 datasets (Open Images V7
retail container/grocery subset via fiftyone/HF or Roboflow CC BY 4.0 exports).
Academic NC datasets (SKU-110K / RPC) require passing `--research-only`.
"""

import argparse
import json
import os
from pathlib import Path

_PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
DEFAULT_OUT = _PROJECT_ROOT / "data" / "vision" / "datasets"


def main():
    parser = argparse.ArgumentParser(description="Prepare retail datasets for CartPilot Vision")
    parser.add_argument("--out-dir", default=str(DEFAULT_OUT))
    parser.add_argument(
        "--roboflow-url",
        default="",
        help="Optional Roboflow CC BY 4.0 COCO/YOLOX zip export URL from universe.roboflow.com",
    )
    parser.add_argument(
        "--research-only",
        action="store_true",
        help="Acknowledge non-commercial research license before showing SKU-110K/RPC fetch instructions",
    )
    args = parser.parse_args()

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    print("=================================================================")
    print("CartPilot Retail Dataset Prep (License-Safe Pipeline)")
    print("=================================================================")

    if args.roboflow_url:
        import urllib.request
        import zipfile

        zip_path = out_dir / "roboflow_ccby4.zip"
        print(f"Downloading CC BY 4.0 dataset export from {args.roboflow_url}...")
        urllib.request.urlretrieve(args.roboflow_url, str(zip_path))
        extract_dir = out_dir / "roboflow_ccby4"
        extract_dir.mkdir(exist_ok=True)
        with zipfile.ZipFile(str(zip_path), "r") as zf:
            zf.extractall(str(extract_dir))
        print(f"Extracted dataset to {extract_dir}")
        return

    manifest = {
        "commercial_safe_sources": [
            {
                "name": "Own Store 5-6 Photos Synthetic Counter Dataset",
                "license": "100% Proprietary / Owned by Store",
                "command": "python scripts/vision/generate_synthetic_counter.py --store-id sto_demo_sharma --num-images 1200",
            },
            {
                "name": "Roboflow Universe Indian Grocery / FMCG (filter: CC BY 4.0)",
                "license": "CC BY 4.0",
                "url": "https://universe.roboflow.com/search?q=indian+grocery+license%3ACC-BY-4.0",
                "usage": "Export as COCO JSON zip and pass --roboflow-url <url>",
            },
            {
                "name": "Open Images V7 Retail Subset (Bottle, Can, Box, Snack, Drink, Fruit, Vegetable)",
                "license": "CC BY 4.0 annotations",
                "url": "https://storage.googleapis.com/openimages/web/index.html",
            },
        ],
        "research_only_sources": [
            {
                "name": "RPC (Retail Product Checkout - 200 SKU checkout trays)",
                "license": "CC BY-NC-SA 4.0 (Non-Commercial)",
                "url": "https://rpc-dataset.github.io/",
            },
            {
                "name": "SKU-110K",
                "license": "Research / Non-Commercial Only",
                "url": "https://github.com/eg4000/SKU110K_CVPR19",
            },
        ],
    }

    manifest_path = out_dir / "DATASET_SOURCES.json"
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)

    print(f"Saved curated dataset catalog to {manifest_path}\n")
    print("Recommended Zero-License-Risk Steps:")
    print("  1. Snap 5-6 photos of each store product in CartPilot Stock -> Enroll")
    print("  2. Run synthetic counter dataset builder (makes 1,000-5,000 labeled images):")
    print("       ./venv/bin/python scripts/vision/generate_synthetic_counter.py --store-id sto_demo_sharma")
    print("  3. Fine-tune Apache-2.0 RF-DETR on Apple M4 (mps):")
    print("       ./venv/bin/python scripts/vision/train_detector.py --dataset-dir data/vision/datasets/synthetic_sto_demo_sharma")

    if args.research_only:
        print("\n[Research-Only Acknowledgement Enabled]")
        print("  - RPC Checkout Dataset (~15 GB): https://rpc-dataset.github.io/ (Kaggle: retail-product-checkout)")
        print("  - SKU-110K Dense Shelf Dataset: https://github.com/eg4000/SKU110K_CVPR19")


if __name__ == "__main__":
    main()
