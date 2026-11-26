# MathLogs handwriting research

Offline Python research for recognizing names and marks from academic document crops. The workspace has no production dependencies, credentials, service endpoints, or integration changes. Run commands from this directory.

## Reproduce

```sh
uv sync --locked --python 3.12
uv run --locked python -m mathlogs_htr.assets fonts paddle trocr
uv run --locked python -m mathlogs_htr.data
uv run --locked pytest -q

uv run --locked python -m mathlogs_htr.evaluate --model paddle --preprocess raw crop gray contrast denoise rectify rotation low-resolution chain --output runs/paddle.json
uv run --locked python -m mathlogs_htr.evaluate --model trocr --device auto --output runs/trocr.json
uv run --locked python -m mathlogs_htr.evaluate --model trocr --device auto --preprocess crop --output runs/trocr-crop.json
uv run --locked python -m mathlogs_htr.evaluate --model segmented --output runs/segmented.json

uv run --locked python -m mathlogs_htr.train --model digits --device cpu --epochs 20 --output runs/digits-original
uv run --locked python -m mathlogs_htr.train --model digits --device cpu --augment --epochs 20 --output runs/digits-augmented-cpu
uv run --locked python -m mathlogs_htr.train --model digits --device mps --augment --epochs 20 --output runs/digits-augmented
uv run --locked python -m mathlogs_htr.evaluate --model digits --device cpu --checkpoint checkpoints/digits-no-extra-augmentation.safetensors --output runs/digits.json
uv run --locked python -m mathlogs_htr.evaluate --model digits --device cpu --checkpoint checkpoints/digits-rotation-blur.safetensors --output runs/digits-augmented-cpu.json
uv run --locked python -m mathlogs_htr.reporting

uv run --locked python -m mathlogs_htr.evaluate --model trocr --device cpu --hardware-only --output runs/trocr-cpu-profile.json
uv run --locked python -m mathlogs_htr.evaluate --model trocr --device mps --hardware-only --output runs/trocr-mps-profile.json
```

The asset step fetches fonts and license texts plus two pinned checkpoints. TrOCR Base requires about 1.2 GB of weights. Use `assets fonts paddle` for the smaller CPU setup. Inference loads local artifacts. Use `--device cpu` if MPS is unavailable or an operation is unsupported. The digit experiment explicitly keeps CTC loss on CPU when the feature extractor trains on MPS. CUDA is optional on a compatible PyTorch installation. The completed runs used Apple Silicon and did not require rented compute.

`data/synthetic-v1/manifest.jsonl` lists the 776 generated crops. `documents/` includes rendered register and answer-sheet fixtures with bounding boxes. The manifest digest for this experiment is `16336d5b7e128e70d4284c0ad02a2008f35e5caf091b7eff7cc38627fa2f7400`. The locked Python libraries reproduce the environment. Font rasterization may vary with platform and FreeType build, so compare image hashes before asserting an exact rerun. The repository holds small original checkpoints, aggregate evidence and selected synthetic failure cases. The asset and run directories are ignored.

To attempt adaptation after satisfying the authorized human-writer gate, run `uv run --locked python -m mathlogs_htr.train --model trocr --device cpu --data <approved-manifest-directory> --output runs/trocr-adaptation`. The loader requires train, validation and test writer groups with documented rights. The trainer freezes the encoder and all but the final decoder layer, masks padding in the token loss, and selects the checkpoint only on validation loss. Re-evaluate the unchanged pretrained model and the resulting checkpoint on the same sealed test data. No TrOCR fine-tuning was performed in this phase.

For contributor manifests, use `--skip-roster` for recognition-only evaluation. For a rights-cleared roster experiment, each name row must instead provide `roster_case` with a `cohort` of `present`, `duplicate` or `absent`, a `truth` candidate ID or null, and a `roster` of ID/name pairs. Build roster cases independently of model predictions.

For an equivalent Gemini match later, use an approved staging capture on the synthetic score crops. Record its requested/effective model, exact transport and crop handling, usage, latency and every answer or abstention. Supply an archive with `model_version`, `approval_reference`, and `predictions` entries keyed by `id`, `sha256` and `text`. Score it with `uv run --locked python -m mathlogs_htr.compare_provider --archive <approved-archive> --output runs/provider.json`. The tool makes no external call. Compare name recognition separately if permission and a matching provider protocol are available.

[Research report](REPORT.md) · [Dataset card](cards/DATASET.md) · [Model cards](cards/MODELS.md)
