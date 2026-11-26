"""Compare approved archived provider outputs on manifest IDs without making API calls."""
import argparse
import json
from pathlib import Path

from .assets import config
from .data import read_manifest, sha
from .evaluate import save
from .metrics import ocr_metrics


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", type=Path, default=Path("data/synthetic-v1"))
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    archive = json.loads(args.archive.read_text())
    expected = {row["id"]: row for row in read_manifest(args.data) if row["split"] == "test" and row["kind"] == "mark"}
    if not archive["model_version"] or not archive["approval_reference"]:
        raise ValueError("Archive must provide approved staging provenance and effective model")
    seen = set()
    rows = []
    for result in archive["predictions"]:
        key = result["id"]
        row = expected[key]
        if key in seen or row["sha256"] != result["sha256"]:
            raise ValueError("Repeated or mismatched input")
        seen.add(key)
        rows.append({**row, "hypotheses": [{"text": result["text"] or "", "score": 0}]})
    if seen != set(expected):
        raise ValueError("Provider results must cover the entire held-out score split, including abstentions")
    save(args.output, {"provider": archive["model_version"], "archive_sha256": sha(args.archive), "scored": len(rows),
                       "metrics": ocr_metrics(rows, config()["max_marks"])})


if __name__ == "__main__":
    main()
