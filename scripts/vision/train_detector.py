#!/usr/bin/env python3
"""
Fine-tune Apache-2.0 RF-DETR (Nano/Small) on Apple M4 (mps) / CUDA / CPU.
Outputs best checkpoint to services/vision/weights/rfdetr_<variant>_cartpilot.pth
so services/vision picks it up automatically on restart.
"""

import argparse
import os
import shutil
from pathlib import Path
import torch

_PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent


def main():
    parser = argparse.ArgumentParser(description="Fine-tune Apache-2.0 RF-DETR counter detector")
    parser.add_argument("--dataset-dir", required=True, help="COCO-format dataset dir containing train/ and valid/")
    parser.add_argument("--variant", default="nano", choices=["nano", "small"])
    parser.add_argument("--epochs", type=int, default=15)
    parser.add_argument("--batch-size", type=int, default=4)
    parser.add_argument("--lr", type=float, default=1e-4)
    parser.add_argument(
        "--device",
        default="mps" if torch.backends.mps.is_available() else ("cuda" if torch.cuda.is_available() else "cpu"),
    )
    parser.add_argument(
        "--output-dir",
        default=str(_PROJECT_ROOT / "data" / "vision" / "runs" / "rfdetr_train"),
    )
    args = parser.parse_args()

    from rfdetr import RFDETRNano, RFDETRSmall

    out_dir = Path(args.output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    weights_dir = _PROJECT_ROOT / "services" / "vision" / "weights"
    weights_dir.mkdir(parents=True, exist_ok=True)

    cls = RFDETRSmall if args.variant == "small" else RFDETRNano
    print(f"Starting Apache-2.0 RF-DETR ({args.variant}) fine-tuning on device={args.device}...")
    model = cls()
    model.train(
        dataset_dir=args.dataset_dir,
        epochs=args.epochs,
        batch_size=args.batch_size,
        grad_accum_steps=2,
        lr=args.lr,
        device=args.device,
        output_dir=str(out_dir),
    )

    for candidate in ("checkpoint_best_ema.pth", "checkpoint_best_total.pth", "checkpoint.pth"):
        src = out_dir / candidate
        if src.is_file():
            dst = weights_dir / f"rfdetr_{args.variant}_cartpilot.pth"
            shutil.copy2(str(src), str(dst))
            print(f"Saved deployed CartPilot checkpoint -> {dst}")
            break


if __name__ == "__main__":
    main()
