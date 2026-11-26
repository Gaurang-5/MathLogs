from PIL import Image, ImageChops, ImageFilter, ImageOps

from .data import CLEAN_QUAD, homography

VARIANTS = ("raw", "crop", "gray", "contrast", "denoise", "rectify", "rotation", "low-resolution", "chain")

def preprocess(image, row, variant):
    result = image.convert("RGB")
    if variant in {"rectify", "chain"} or (variant == "rotation" and row["distortion"] == "rotation"):
        result = result.transform(image.size, Image.Transform.PERSPECTIVE, homography(CLEAN_QUAD, row["quad"]),
                                  Image.Resampling.BICUBIC, fillcolor="white")
    if variant in {"crop", "chain"}:
        gray = ImageOps.grayscale(result)
        ink = ImageChops.difference(gray, Image.new("L", gray.size, gray.getpixel((0, 0))))
        box = ink.point(lambda pixel: 255 if pixel > 65 else 0).getbbox()
        if box:
            x, y, right, bottom = box
            result = result.crop((max(0, x-8), max(0, y-8), min(gray.width, right+8), min(gray.height, bottom+8)))
    if variant in {"gray", "chain"}:
        result = ImageOps.grayscale(result)
    if variant in {"contrast", "chain"}:
        result = ImageOps.autocontrast(result, cutoff=2)
    if variant in {"denoise", "chain"}:
        result = result.filter(ImageFilter.MedianFilter(3))
    if variant == "low-resolution":
        result = result.resize((160, 52), Image.Resampling.LANCZOS)
    return result.convert("RGB")
