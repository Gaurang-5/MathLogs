import argparse
from collections import Counter
from pathlib import Path
import random
import time

from PIL import Image, ImageFilter
import numpy as np
from safetensors.torch import save_file
import torch
from torch import nn
from torch.utils.data import Dataset, DataLoader

from .assets import config
from .data import read_manifest
from .digit import DigitCTC, SYMBOLS, pixels
from .evaluate import rss_mib, save
from .metrics import canonical, edit_distance, mark_text
from .models import TrOCR, choose_device, ctc_greedy


class Crops(Dataset):
    def __init__(self, root, rows, augment=False):
        self.root, self.rows, self.augment = root, rows, augment

    def __len__(self):
        return len(self.rows)

    def __getitem__(self, index):
        row = self.rows[index]
        with Image.open(self.root / row["image"]) as source:
            image = source.convert("RGB")
        if self.augment and random.random() < .7:
            image = image.rotate(random.uniform(-7, 7), Image.Resampling.BILINEAR, fillcolor="white")
            if random.random() < .5:
                image = image.filter(ImageFilter.GaussianBlur(random.uniform(.25, 1.0)))
        return image, row["label"]


def collate(batch):
    return list(zip(*batch, strict=True))


def digit_step(model, device, criterion, images, labels):
    logits = model(torch.stack([pixels(image) for image in images]).to(device))
    targets = [torch.tensor([SYMBOLS.index(ch) for ch in text]) for text in labels]
    lengths = torch.tensor([len(t) for t in targets])
    # The CTC operation runs on CPU, including when the CNN uses MPS.
    loss = criterion(logits.log_softmax(-1).transpose(0, 1).cpu(), torch.cat(targets),
                     torch.full((len(images),), logits.shape[1]), lengths)
    return loss, logits


def ensure_real_training(rows, training):
    for split in ("train", "validation", "test"):
        subset = [r for r in rows if r["split"] == split and r["origin"] == "authorized_contributor" and r.get("rights_ref")]
        writers = {r["group"] for r in subset}
        if len(writers) < training[f"min_real_{split}_writers"]:
            raise ValueError(f"{split}: insufficient rights-cleared human writer groups ({len(writers)})")
        if split == "train" and len(subset) < training["min_real_train_lines"]:
            raise ValueError(f"train: insufficient rights-cleared human crops ({len(subset)})")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", choices=["digits", "trocr"], required=True)
    parser.add_argument("--device", choices=["cpu", "auto", "cuda", "mps"], default="cpu")
    parser.add_argument("--data", type=Path, default=Path("data/synthetic-v1"))
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--epochs", type=int)
    parser.add_argument("--augment", action="store_true")
    args = parser.parse_args()
    spec = config()
    settings = spec["training"]
    rows = read_manifest(args.data)
    if args.model == "trocr":
        ensure_real_training(rows, settings)
        rows = [r for r in rows if r["origin"] == "authorized_contributor" and r.get("rights_ref")]
    else:
        rows = [r for r in rows if r["kind"] == "mark"]
    seed = spec["seed"]
    random.seed(seed)
    torch.manual_seed(seed)
    torch.set_num_threads(4)
    device = choose_device(args.device)
    train = [r for r in rows if r["split"] == "train"]
    validation = [r for r in rows if r["split"] == "validation"]
    if not train or not validation:
        raise ValueError("Training and validation samples are required")
    is_digit = args.model == "digits"
    batch_size = 32 if is_digit else settings["batch_size"]
    train_loader = DataLoader(Crops(args.data, train, args.augment), batch_size=batch_size, shuffle=True,
                              generator=torch.Generator().manual_seed(seed), collate_fn=collate)
    val_loader = DataLoader(Crops(args.data, validation), batch_size=batch_size, collate_fn=collate)
    args.output.mkdir(parents=True, exist_ok=True)
    if is_digit:
        model = DigitCTC().to(device)
        criterion = nn.CTCLoss(blank=0, zero_infinity=True)
        learning_rate = .002
    else:
        engine = TrOCR(device, 1)
        model = engine.model
        for parameter in model.parameters():
            parameter.requires_grad_(False)
        for parameter in model.decoder.model.decoder.layers[-1].parameters():
            parameter.requires_grad_(True)
        learning_rate = settings["learning_rate"]
    optimizer = torch.optim.AdamW((p for p in model.parameters() if p.requires_grad), lr=learning_rate)
    scheduler = torch.optim.lr_scheduler.ReduceLROnPlateau(optimizer, patience=1, factor=.5)
    history = []
    best_loss = float("inf")
    stale = 0
    start = time.perf_counter()
    for epoch in range(1, (args.epochs or settings["epochs"]) + 1):
        sums, seen, validation_errors, expected_chars, mark_correct = Counter(), Counter(), 0, 0, 0
        for split, loader in (("train", train_loader), ("validation", val_loader)):
            model.train(split == "train")
            for images, labels in loader:
                with torch.set_grad_enabled(split == "train"):
                    if is_digit:
                        loss, logits = digit_step(model, device, criterion, images, labels)
                    else:
                        inputs = engine.processor(images=list(images), return_tensors="pt").pixel_values.to(device)
                        ids = engine.processor.tokenizer(list(labels), padding=True, return_tensors="pt").input_ids.to(device)
                        ids[ids == engine.processor.tokenizer.pad_token_id] = -100
                        loss = model(pixel_values=inputs, labels=ids).loss
                    if split == "train":
                        optimizer.zero_grad(set_to_none=True)
                        loss.backward()
                        optimizer.step()
                    elif is_digit:
                        for output, truth in zip(logits.softmax(-1).cpu().numpy(), labels, strict=True):
                            text = ctc_greedy(output, SYMBOLS).text
                            validation_errors += edit_distance(truth, text)
                            expected_chars += len(truth)
                            mark_correct += mark_text(text) == mark_text(truth)
                    else:
                        decoded = engine.processor.batch_decode(model.generate(inputs, max_new_tokens=24), skip_special_tokens=True)
                        validation_errors += sum(edit_distance(canonical(t), canonical(p)) for p, t in zip(decoded, labels, strict=True))
                        expected_chars += sum(len(canonical(t)) for t in labels)
                    sums[split] += float(loss.detach()) * len(labels)
                    seen[split] += len(labels)
        val_loss = sums["validation"] / seen["validation"]
        history.append({"epoch": epoch, "train_loss": sums["train"] / seen["train"], "validation_loss": val_loss,
                        "validation_cer": validation_errors / expected_chars,
                        "validation_exact_marks": mark_correct / seen["validation"] if is_digit else None,
                        "lr": optimizer.param_groups[0]["lr"]})
        scheduler.step(val_loss)
        if val_loss < best_loss - 1e-5:
            best_loss = val_loss
            stale = 0
            if is_digit:
                save_file({k: v.detach().cpu().contiguous() for k, v in model.state_dict().items()}, args.output / "best.safetensors")
            else:
                model.save_pretrained(args.output / "best", safe_serialization=True)
                engine.processor.save_pretrained(args.output / "best")
        else:
            stale += 1
        save(args.output / "learning.json", {"seed": seed, "device": device, "model": args.model, "augment": args.augment,
             "epoch_history": history, "elapsed_seconds": time.perf_counter() - start, "peak_rss_mib": rss_mib(),
             "train_count": len(train), "validation_count": len(validation)})
        print(history[-1], flush=True)
        if stale >= settings["patience"]:
            break


if __name__ == "__main__":
    main()
