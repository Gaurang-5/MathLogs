import numpy as np
from PIL import Image, ImageOps

from .models import Hypothesis


def components(image):
    gray = np.asarray(ImageOps.grayscale(image)).astype(float)
    ink = np.median(gray, axis=0, keepdims=True) - gray
    mask = ink > 60
    active = np.where(mask.sum(axis=0) >= 2)[0]
    runs = np.split(active, np.where(np.diff(active) > 2)[0] + 1)
    result = []
    for segment in runs:
        if not len(segment):
            continue
        left, right = segment[0], segment[-1]
        content = mask[:, left:right + 1]
        indices = np.where(content)
        height = indices[0].max() - indices[0].min() + 1
        result.append((content[indices[0].min():indices[0].max()+1], height))
    return result


def embedding(mask):
    glyph = Image.fromarray(mask.astype(np.uint8) * 255)
    return np.asarray(glyph.resize((16, 24), Image.Resampling.BILINEAR), dtype=np.float32).reshape(-1) / 255


class SegmentedOCR:
    """Nearest labeled glyph after a deterministic column-projection split."""
    def __init__(self, root, rows):
        labels, examples = [], []
        for row in rows:
            if row["split"] != "train" or row["kind"] != "mark" or len(row["label"]) != 1:
                continue
            with Image.open(root / row["image"]) as image:
                parts = components(image)
            if len(parts) == 1:
                examples.append(embedding(parts[0][0]))
                labels.append(row["label"])
        if not labels:
            raise ValueError("No single-digit training templates found")
        self.templates = np.stack(examples)
        self.labels = labels

    def predict(self, images):
        outputs = []
        for image in images:
            parts = components(image)
            height = max((height for _, height in parts), default=0)
            text, similarity = "", 0.
            for part, extent in parts:
                if extent < height * .28:
                    text += "-" if part.shape[1] >= 2 * extent else "."
                    continue
                delta = embedding(part) - self.templates
                distance = (delta * delta).mean(axis=1)
                closest = int(np.argmin(distance))
                text += self.labels[closest]
                similarity -= float(distance[closest])
            outputs.append([Hypothesis(text, similarity)])
        return outputs
