"""Run pinned, local sentence encoders and a multilingual cross-encoder."""
import argparse
from collections import defaultdict
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import resource
import shutil
import tempfile
import time
from urllib.request import urlopen


CONFIG = Path(__file__).with_name("model-config.json")


def check_digest(path, expected):
    with path.open("rb") as stream:
        if len(expected) == 40:
            # Hugging Face's small files use Git blob SHA-1, including the blob header.
            header = f"blob {path.stat().st_size}\0".encode()
            actual = hashlib.sha1(header + stream.read()).hexdigest()
        else:
            actual = hashlib.file_digest(stream, "sha256").hexdigest()
    if actual != expected:
        raise ValueError(f"Checkpoint file failed hash verification: {path.name}")


def download_weights(directory, config):
    directory.mkdir(parents=True, exist_ok=True)
    base = f"https://huggingface.co/{config['modelId']}/resolve/{config['revision']}"
    for name, expected in config["files"].items():
        destination = directory / name
        if destination.exists():
            check_digest(destination, expected)
            continue
        with tempfile.NamedTemporaryFile(dir=directory, delete=False) as temp:
            try:
                with urlopen(f"{base}/{name}?download=true", timeout=120) as response:
                    shutil.copyfileobj(response, temp, length=1024 * 1024)
                temp.flush()
                check_digest(Path(temp.name), expected)
                Path(temp.name).replace(destination)
            finally:
                Path(temp.name).unlink(missing_ok=True)


def latency(samples):
    values = sorted(samples)
    return {
        "samples": len(values),
        "p50Ms": round(values[math.ceil(len(values) * 0.50) - 1], 4),
        "p95Ms": round(values[math.ceil(len(values) * 0.95) - 1], 4),
    }


def peak_rss_bytes():
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * (1 if platform.system() == "Darwin" else 1024)


def truncation_profile(tokenizer, texts, limit, text_pairs=None):
    lengths = tokenizer(texts, text_pair=text_pairs, truncation=False, verbose=False, return_length=True)["length"]
    return {"truncated": sum(length > limit for length in lengths),
            "longest": max(lengths)}


def encode_rows(model, tokenizer, torch, device, rows, prefix, config, batch_size):
    encoded = {}
    for offset in range(0, len(rows), batch_size):
        batch = rows[offset:offset + batch_size]
        features = tokenizer([prefix + row["text"] for row in batch],
                             padding=True, truncation=True, max_length=config["maxLength"], return_tensors="pt").to(device)
        states = model(**features).last_hidden_state
        mask = features.attention_mask.unsqueeze(-1)
        pooled = (states * mask).sum(1) / mask.sum(1).clamp_min(1)
        vectors = torch.nn.functional.normalize(pooled, p=2.0, dim=1).cpu().tolist()
        if len(vectors[0]) != config["dimensions"]:
            raise ValueError("Unexpected embedding dimension")
        encoded.update((row["id"], vector) for row, vector in zip(batch, vectors, strict=True))
    return encoded


def run_embeddings(model, tokenizer, torch, device, config, data, batch_size):
    documents, queries = data["documents"], data["queries"]
    for group in (documents, queries):
        if not group or len({row["id"] for row in group}) != len(group):
            raise ValueError("Document and query IDs must be nonempty and unique within each group")

    def encode(rows, prefix, size):
        return encode_rows(model, tokenizer, torch, device, rows, prefix, config, size)

    encode(documents[:batch_size], config["documentPrefix"], batch_size)
    encode(queries[:1], config["queryPrefix"], 1)
    started = time.perf_counter()
    doc_vectors = encode(documents, config["documentPrefix"], batch_size)
    doc_seconds = time.perf_counter() - started
    query_vectors, samples = {}, []
    for query in queries:
        started = time.perf_counter()
        query_vectors.update(encode([query], config["queryPrefix"], 1))
        samples.append((time.perf_counter() - started) * 1000)
    truncation = {
        "documents": truncation_profile(tokenizer, [config["documentPrefix"] + row["text"] for row in documents], config["maxLength"]),
        "queries": truncation_profile(tokenizer, [config["queryPrefix"] + row["text"] for row in queries], config["maxLength"]),
    }
    return {
        "documents": doc_vectors,
        "queries": query_vectors,
        "dimensions": config["dimensions"],
        "profile": {
            "index": {"items": len(documents), "elapsedMs": round(doc_seconds * 1000, 4),
                      "itemsPerSecond": round(len(documents) / doc_seconds, 4)},
            "queryInference": latency(samples),
            "truncation": truncation,
            "float32VectorBytes": len(documents) * config["dimensions"] * 4,
        },
    }


def run_reranker(model, tokenizer, torch, device, config, data, batch_size):
    pairs = defaultdict(list)
    seen = set()
    for pair in data["pairs"]:
        key = (pair["queryId"], pair["documentId"])
        if key in seen:
            raise ValueError("Duplicate query and document pair")
        seen.add(key)
        pairs[pair["queryId"]].append(pair)
    if not pairs:
        raise ValueError("Provide at least one reranking pair")

    def predict(rows):
        predictions = {}
        for offset in range(0, len(rows), batch_size):
            batch = rows[offset:offset + batch_size]
            features = tokenizer([row["query"] for row in batch], [row["text"] for row in batch],
                                 padding=True, truncation=True, max_length=config["maxLength"], return_tensors="pt").to(device)
            logits = model(**features).logits.squeeze(-1).cpu().tolist()
            predictions.update((row["documentId"], logit) for row, logit in zip(batch, logits, strict=True))
        return predictions

    before_warmup = peak_rss_bytes()
    predict(next(iter(pairs.values())))
    after_warmup = peak_rss_bytes()
    scores, samples, scoring_peaks = {}, [], []
    for query_id, pair_rows in pairs.items():
        started = time.perf_counter()
        scores[query_id] = predict(pair_rows)
        samples.append((time.perf_counter() - started) * 1000)
        scoring_peaks.append(peak_rss_bytes())
    truncation = truncation_profile(tokenizer, [row["query"] for row in data["pairs"]], config["maxLength"],
                                    [row["text"] for row in data["pairs"]])
    return {
        "scores": scores,
        "profile": {"pairs": len(seen), "elapsedMs": round(sum(samples), 4),
                    "pairsPerSecond": round(len(seen) / (sum(samples) / 1000), 4),
                    "queryRerank": latency(samples), "truncation": truncation,
                    "maxObservedPairBatchSize": min(batch_size, max(map(len, pairs.values()))),
                    "scoringProcessRssHighWater": {
                        "beforeWarmupBytes": before_warmup, "afterWarmupBytes": after_warmup,
                        "afterFirstQueryBytes": scoring_peaks[0], "maximumBytes": max(scoring_peaks),
                    }},
    }


def main():
    configs = json.loads(CONFIG.read_text())
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", choices=configs, required=True)
    parser.add_argument("--weights-dir", type=Path, required=True,
                        help="Local directory containing e5, minilm or mmarco checkpoint subdirectories")
    parser.add_argument("--input", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--device", choices=("cpu", "mps", "auto"), default="cpu")
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--batch-size", type=int, default=16)
    parser.add_argument("--download", action="store_true",
                        help="Fetch only the selected checkpoint files. This mode accepts no dataset input.")
    args = parser.parse_args()
    config = configs[args.model]
    directory = args.weights_dir / args.model
    if args.download:
        if args.input or args.output:
            parser.error("Checkpoint downloads and dataset processing must run separately")
        download_weights(directory, config)
        return
    if not args.input or not args.output:
        parser.error("Both --input and --output are required for inference")
    if args.threads < 1 or args.batch_size < 1:
        parser.error("--threads and --batch-size must be positive")

    for name, expected in config["files"].items():
        path = directory / name
        if not path.is_file():
            parser.error(f"Missing pinned local checkpoint file: {path}")
        check_digest(path, expected)

    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
                      HF_HUB_DISABLE_TELEMETRY="1", TOKENIZERS_PARALLELISM="false")
    import torch
    from transformers import AutoModel, AutoModelForSequenceClassification, AutoTokenizer, __version__ as transformers_version

    torch.set_num_threads(args.threads)
    mps_available = torch.backends.mps.is_available()
    device = ("mps" if mps_available else "cpu") if args.device == "auto" else args.device
    if device == "mps" and not mps_available:
        parser.error("MPS is unavailable in this Python runtime")
    torch.manual_seed(42)
    started = time.perf_counter()
    tokenizer = AutoTokenizer.from_pretrained(directory, use_fast=True, local_files_only=True, trust_remote_code=False)
    embedder = config["task"] == "embedding"
    model_class = AutoModel if embedder else AutoModelForSequenceClassification
    model = model_class.from_pretrained(directory, local_files_only=True, trust_remote_code=False, use_safetensors=True)
    model.to(device).eval()
    if device == "mps":
        torch.mps.synchronize()
    load_ms = (time.perf_counter() - started) * 1000
    input_bytes = args.input.read_bytes()
    data = json.loads(input_bytes)
    with torch.inference_mode():
        runner = run_embeddings if embedder else run_reranker
        result = runner(model, tokenizer, torch, device, config, data, args.batch_size)
    result["profile"].update({
        "device": device, "mpsAvailable": mps_available, "machine": platform.machine(), "system": platform.platform(),
        "python": platform.python_version(), "torch": torch.__version__, "transformers": transformers_version,
        "threads": args.threads, "batchSize": args.batch_size, "maxTokens": config["maxLength"],
        "dtype": str(model.dtype), "inputSha256": hashlib.sha256(input_bytes).hexdigest(),
        "weightBytes": (directory / "model.safetensors").stat().st_size,
        "peakRssBytes": peak_rss_bytes(),
        "loadMs": round(load_ms, 4), "parameterCount": sum(parameter.numel() for parameter in model.parameters()),
    })
    if device == "mps":
        result["profile"]["mpsAllocatedBytesAfterRun"] = torch.mps.current_allocated_memory()
        result["profile"]["mpsDriverBytesAfterRun"] = torch.mps.driver_allocated_memory()
    result.update(model=args.model, modelId=config["modelId"], revision=config["revision"],
                  checkpointSha256=config["files"]["model.safetensors"], license=config["license"])
    with tempfile.NamedTemporaryFile(mode="w", dir=args.output.parent, encoding="utf8", delete=False) as output:
        try:
            json.dump(result, output, separators=(",", ":"), allow_nan=False)
            output.write("\n")
            output.flush()
            Path(output.name).replace(args.output)
        finally:
            Path(output.name).unlink(missing_ok=True)


if __name__ == "__main__":
    main()
