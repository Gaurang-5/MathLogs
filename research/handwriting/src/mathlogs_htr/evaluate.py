import argparse
from collections import defaultdict
from dataclasses import asdict
import hashlib
import importlib.metadata
import json
import os
import platform
from pathlib import Path
import resource
import subprocess
import sys
import time

import numpy as np
from PIL import Image

from .assets import config
from .data import read_manifest, sha
from .metrics import ocr_metrics, roster_metrics
from .models import Paddle, TrOCR, choose_device
from .preprocess import VARIANTS, preprocess


def rss_mib():
    raw = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return raw / (1024 * 1024 if sys.platform == "darwin" else 1024)


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--model", choices=["trocr", "paddle", "digits", "segmented"], required=True)
    p.add_argument("--device", choices=["auto", "cpu", "mps", "cuda"], default="auto")
    p.add_argument("--data", type=Path, default=Path("data/synthetic-v1"))
    p.add_argument("--preprocess", nargs="+", choices=VARIANTS, default=["raw"])
    p.add_argument("--output", type=Path, required=True)
    p.add_argument("--beams", type=int, choices=[1, 3], default=3)
    p.add_argument("--batch", type=int, default=4)
    p.add_argument("--checkpoint", type=Path)
    p.add_argument("--hardware-only", action="store_true", help="10 test crops at batch size 1, no accuracy comparison")
    p.add_argument("--skip-roster", action="store_true", help="Score recognition without attaching roster data")
    args = p.parse_args()
    spec = config()
    rows = read_manifest(args.data)
    data = [r for r in rows if r["split"] in {"validation", "test"}]
    if args.model in {"digits", "segmented"}:
        data = [r for r in data if r["kind"] == "mark"]
    if args.hardware_only:
        data = [r for r in data if r["split"] == "test"][:10]
        args.batch = 1
    if not data:
        raise ValueError("No evaluation rows")
    device = "cpu" if args.model in {"paddle", "segmented"} else choose_device(args.device)
    start = time.perf_counter()
    if args.model == "digits":
        from .digit import DigitOCR

        engine = DigitOCR(device, args.beams, args.checkpoint)
    elif args.model == "segmented":
        from .segmented import SegmentedOCR

        engine = SegmentedOCR(args.data, rows)
    elif args.model == "trocr":
        engine = TrOCR(device, args.beams, args.checkpoint or Path("assets/trocr"))
    else:
        engine = Paddle(args.beams)
    init_ms = (time.perf_counter() - start) * 1000
    result = {}
    try:
        commit = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    except (OSError, subprocess.CalledProcessError):
        commit = None
    with (args.data / "manifest.jsonl").open("rb") as stream:
        manifest_sha256 = hashlib.file_digest(stream, "sha256").hexdigest()
    model_hashes = Path(f"assets/{args.model}/sha256.json")
    result["run"] = dict(model=args.model, device=device, beams=args.beams, batch=args.batch,
                         dataset_sha256=manifest_sha256, seed=spec["seed"], platform=platform.platform(),
                         cpu=os.cpu_count(), base_git_commit=commit, python=platform.python_version(),
                         revision=spec.get("models", {}).get(args.model, {}).get("revision"),
                         assets_sha256=json.loads(model_hashes.read_text()) if model_hashes.exists() else None,
                         checkpoint=str(args.checkpoint) if args.checkpoint else None,
                         checkpoint_sha256=sha(args.checkpoint) if args.checkpoint and args.checkpoint.is_file() else None,
                         packages={key: importlib.metadata.version(key) for key in ["torch", "transformers", "onnxruntime", "pillow", "numpy"]},
                         init_ms=init_ms, remote_calls=0, hosted_cost_usd=0)
    if device == "mps":
        import torch

    for variant in args.preprocess:
        predictions, batch_times, mps_samples = [], [], []
        for i in range(0, len(data), args.batch):
            batch = data[i:i+args.batch]
            start = time.perf_counter()
            images = []
            for row in batch:
                with Image.open(args.data / row["image"]) as image:
                    images.append(preprocess(image, row, variant))
            outputs = engine.predict(images)
            elapsed = (time.perf_counter() - start) * 1000
            batch_times.append((len(batch), elapsed))
            if device == "mps":
                mps_samples.append(torch.mps.driver_allocated_memory() / (1024 * 1024))
            predictions.extend({**row, "hypotheses": [asdict(h) for h in pred]} for row, pred in zip(batch, outputs, strict=True))
        test = [row for row in predictions if row["split"] == "test"]
        validation = [row for row in predictions if row["split"] == "validation"]
        by_distortion = defaultdict(list)
        for row in test:
            by_distortion[row["distortion"]].append(row)
        # First batch may include framework or device warm-up.
        warm = [elapsed / count for count, elapsed in batch_times[1:]]
        summary = {"records": len(predictions), "first_batch_ms": batch_times[0][1],
                   "median_warm_ms_per_crop": float(np.median(warm)) if warm else None,
                   "p95_warm_ms_per_crop": float(np.percentile(warm, 95)) if warm else None,
                   "total_s": sum(elapsed for _, elapsed in batch_times) / 1000, "cumulative_process_rss_mib": rss_mib()}
        if mps_samples:
            summary["max_sampled_mps_driver_mib"] = max(mps_samples)
        if not args.hardware_only:
            summary["test"] = ocr_metrics(test, spec["max_marks"])
            summary["validation"] = ocr_metrics(validation, spec["max_marks"])
            summary["by_distortion"] = {key: ocr_metrics(value, spec["max_marks"]) for key, value in by_distortion.items()}
            if not args.skip_roster and args.model not in {"digits", "segmented"}:
                summary["roster"] = {label: roster_metrics(validation, test, **opts) for label, opts in [
                    ("edit_token_top1", {"use_nbest": False}), ("edit_token_nbest", {}), ("with_phonetic", {"use_phonetic": True})]}
            save(args.output.with_name(args.output.stem + f"-{variant}-predictions.json"), predictions)
        result[variant] = summary
        save(args.output, result)
        print(variant, summary["records"], round(summary["total_s"], 2), flush=True)


if __name__ == "__main__":
    main()
