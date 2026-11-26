import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import random

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from .assets import config

SIZE = (320, 104)
CLEAN_QUAD = [(0, 0), (320, 0), (320, 104), (0, 104)]
NAMES = {
    "train": ["Meera Pathak", "Amrita Suri", "Nikhil Seth", "Sai Bhave", "Riya Iyer", "Kabir Dey", "Kavya Rai", "Samar Nair"],
    "validation": ["Tanvi Das", "Tanmay Das", "Rohan Dev", "Anika Bose", "Ayaan Bose", "Isha Rao", "Dev Shah", "Kiran Pal"],
    "test": ["Anaya Sen", "Ananya Sen", "Ravi Naik", "Ravi Nayak", "Asha Rao", "Ishaan Bedi", "K. Menon", "Zoya Dutt"],
}
DISTORTIONS = ["clean", "shadow", "blur", "rotation", "perspective", "noise", "distance", "combined"]


def sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def homography(output, source):
    equations, targets = [], []
    for (x, y), (u, v) in zip(output, source, strict=True):
        equations.extend([[x, y, 1, 0, 0, 0, -u*x, -u*y], [0, 0, 0, x, y, 1, -v*x, -v*y]])
        targets.extend([u, v])
    return np.linalg.solve(equations, targets)


def rotate_quad(quad, degrees):
    angle = np.deg2rad(-degrees)
    matrix = np.array([[np.cos(angle), -np.sin(angle)], [np.sin(angle), np.cos(angle)]])
    center = np.array(SIZE) / 2
    return ((np.array(quad) - center) @ matrix.T + center).tolist()


def transform(image, variant, rng):
    quad = CLEAN_QUAD
    if variant in {"perspective", "combined"}:
        quad = [(7, 11), (304, 1), (317, 92), (19, 101)]
        image = image.transform(SIZE, Image.Transform.PERSPECTIVE, homography(quad, CLEAN_QUAD), Image.Resampling.BICUBIC, fillcolor="white")
    if variant in {"rotation", "combined"}:
        angle = rng.choice([-13, -8, 8, 13])
        image = image.rotate(angle, Image.Resampling.BICUBIC, fillcolor="white")
        quad = rotate_quad(quad, angle)
    if variant in {"blur", "combined"}:
        image = image.filter(ImageFilter.GaussianBlur(1.4))
    if variant == "distance":
        image = image.resize((130, 42), Image.Resampling.BOX).resize(SIZE, Image.Resampling.BILINEAR)
    if variant in {"shadow", "noise", "combined"}:
        pixels = np.asarray(image).astype(float)
        if variant in {"shadow", "combined"}:
            pixels *= np.linspace(0.45, 0.94, SIZE[0])[None, :, None]
        if variant in {"noise", "combined"}:
            pixels += np.random.default_rng(rng.getrandbits(32)).normal(0, 16, pixels.shape)
        image = Image.fromarray(pixels.clip(0, 255).astype(np.uint8))
    return image, quad


def render(label, family, rng, variant):
    image = Image.new("RGB", SIZE, "white")
    draw = ImageDraw.Draw(image)
    font = ImageFont.truetype(str(family), rng.randrange(33, 43))
    ink = rng.choice(["#172139", "#183f7b", "#632047", "#262524"])
    draw.text((rng.randrange(28, 49), rng.randrange(25, 36)), label, font=font, fill=ink)
    return transform(image, variant, rng)


def validate_manifest(rows, root):
    images, group_splits, parent_splits, ids = set(), {}, {}, set()
    for row in rows:
        if row["split"] not in {"train", "validation", "test"} or row["id"] in ids:
            raise ValueError(f"Invalid split or duplicate sample {row['id']}")
        ids.add(row["id"])
        path = (root / row["image"]).resolve()
        if not path.is_relative_to(root.resolve()):
            raise ValueError("Image is outside the dataset")
        digest = sha(path)
        if digest != row["sha256"] or digest in images:
            raise ValueError(f"Duplicate or changed image {row['id']}")
        images.add(digest)
        for key, index in [("group", group_splits), ("source_id", parent_splits)]:
            if index.setdefault(row[key], row["split"]) != row["split"]:
                raise ValueError(f"Cross-split {key} leakage: {row[key]}")
    return Counter(row["split"] for row in rows)


def read_manifest(root):
    rows = [json.loads(line) for line in (root / "manifest.jsonl").read_text().splitlines()]
    validate_manifest(rows, root)
    return rows


def generate(root):
    spec = config()
    rng = random.Random(spec["seed"])
    rows = []
    for split in ("train", "validation", "test"):
        for font_index, entry in enumerate(spec["fonts"][split]):
            family = Path("assets/fonts") / entry
            group = entry.split("/")[0]
            marks = [str(value) for value in range(21)] + ["0.5", "3.25", "7.5", "12.5", "19.75", "25", "29", "-1"]
            numeric_count = 200 if split == "train" else 32 if split == "validation" else 16
            contents = [("name", label) for label in NAMES[split]]
            contents += [("mark", marks[(i + font_index * 7) % len(marks)]) for i in range(numeric_count)]
            for index, (kind, label) in enumerate(contents):
                identifier = f"{group}-{index:03d}"
                variant = DISTORTIONS[(index + font_index) % len(DISTORTIONS)]
                image, quad = render(label, family, rng, variant)
                relative = f"crops/{identifier}.png"
                (root / "crops").mkdir(parents=True, exist_ok=True)
                image.save(root / relative)
                row = {"id": identifier, "image": relative, "label": label, "kind": kind, "origin": "synthetic",
                       "group": group, "source_id": identifier, "split": split, "sha256": sha(root / relative),
                       "distortion": variant, "quad": quad, "layout": "answer-sheet" if index % 2 else "register"}
                rows.append(row)
    counts = validate_manifest(rows, root)
    page_root = root / "documents"
    page_root.mkdir(exist_ok=True)
    for group in sorted({row["group"] for row in rows}):
        group_rows = [row for row in rows if row["group"] == group]
        names = [row for row in group_rows if row["kind"] == "name"]
        marks = [row for row in group_rows if row["kind"] == "mark"]
        for layout, limit in (("register", 8), ("answer-sheet", 1)):
            page = Image.new("RGB", (820, 120 + 112 * limit + (250 if layout == "answer-sheet" else 0)), "white")
            draw = ImageDraw.Draw(page)
            draw.text((32, 25), f"Fictional arithmetic exam | {layout}", fill="black", font_size=24)
            draw.text((65, 66), "Student name", fill="black", font_size=17)
            draw.text((440, 66), "Score / 20", fill="black", font_size=17)
            cells = []
            for i, pair in enumerate(zip(names[:limit], marks[:limit], strict=True)):
                y = 90 + 112 * i
                for row, x in zip(pair, (65, 440), strict=True):
                    with Image.open(root / row["image"]) as crop:
                        page.paste(crop, (x, y))
                    draw.rectangle((x-1, y-1, x+SIZE[0], y+SIZE[1]), outline="#555555")
                    cells.append({"id": row["id"], "row": i + 1, "box": [x, y, x+SIZE[0], y+SIZE[1]]})
            if layout == "answer-sheet":
                draw.text((65, 230), "Solve the sample problem. 12 + 3 = ____", fill="black", font_size=19)
            relative = f"documents/{group}-{layout}.png"
            page.save(root / relative)
            (root / f"documents/{group}-{layout}.json").write_text(json.dumps({
                "image": relative, "sha256": sha(root / relative), "split": group_rows[0]["split"],
                "group": group, "layout": layout, "cells": cells,
            }, indent=2))
    (root / "manifest.jsonl").write_text("".join(json.dumps(row) + "\n" for row in rows))
    return counts


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", type=Path, default=Path("data/synthetic-v1"))
    parser.add_argument("--validate-only", action="store_true")
    args = parser.parse_args()
    print(Counter(row["split"] for row in read_manifest(args.data)) if args.validate_only else generate(args.data))

if __name__ == "__main__":
    main()
