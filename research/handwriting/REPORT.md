# MathLogs Phase 3B handwriting recognition research

**Decision D — Keep the custom recognition stack in research.** PaddleOCR is the best candidate for a later supervised trial. The benchmark found wrong roster matches and valid-looking scores on invalid inputs. There is no evidence yet that a local model improves the live Gemini workflow or saves teacher time.

## Scope and method

The research runs inside a standalone Python workspace on the founder’s MacBook Pro with Apple M3 Pro and 18 GiB of unified memory. It uses PyTorch, ONNX Runtime, eight licensed handwriting-style fonts, and a fixed data generator. No production MathLogs code, original student data, external inference calls, deployments or research collection were involved. [Reproduction instructions](README.md) · [Dataset card](cards/DATASET.md) · [Model cards](cards/MODELS.md)

The generator produced 624 training crops, 80 validation crops and 72 held-out test crops. The test set contains 24 rendered name fields, 45 readable in-range scores and three out-of-range scores. Three font families are held out from training and validation. The 16 rendered layouts are derived from existing crops and evaluated as layout/box fixtures only. The recognition comparison uses matched crops, not full-page image detection. Typeface groups are a proxy for style variation. Scores from three test fonts are descriptive and cannot establish human writer generalization.

PaddleOCR PP-OCRv5 Mobile English (ONNX) and TrOCR Base Handwritten were evaluated on equivalent crop IDs, both with three hypotheses. The segmented numeric model and 38,461-parameter CTC CNN use the same score subset. Formatting-normalized name accuracy uses NFKC, casefolding and collapsed punctuation/spacing. CER and WER aggregate edit counts. Exact score accuracy uses decimal values with no rounding and retains invalid outputs in the evidence. Figures below follow the sealed split’s denominators.

## Held-out recognition

| Model and preprocessing | Name CER | Name WER | Exact name, normalized | Valid marks exact, raw | Valid marks exact, constrained | Invalid inputs accepted |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| PaddleOCR, raw | 16/219 | 16/48 | 12/24 | 24/45 | 31/45 | 2/3 |
| PaddleOCR, ink crop | 10/219 | 6/48 | 19/24 | 32/45 | 36/45 | 2/3 |
| PaddleOCR, preprocessing chain | 9/219 | 5/48 | 20/24 | 33/45 | 35/45 | 2/3 |
| TrOCR, raw | 70/219 | 23/48 | 10/24 | 1/45 | 2/45 | 0/3 |
| TrOCR, ink crop | 21/219 | 9/48 | 19/24 | 29/45 | 32/45 | 0/3 |
| Segmented glyph matching | — | — | — | 18/45 | 18/45 | 1/3 |
| Digit CTC, CPU training | — | — | — | 1/45 | 1/45 | 3/3 |
| Digit CTC, CPU with extra rotation and blur | — | — | — | 0/45 | 1/45 | 3/3 |

The PaddleOCR chain achieved 20/24 case-sensitive exact names as well. TrOCR with ink cropping achieved 13/24 case-sensitive exact names. Its raw scores often contained prose or leading punctuation. Cropping removed surrounding whitespace and improved recognition, particularly on short score fields. The numeric constraint only searches model hypotheses for the first legal value. It does not correct arbitrary characters. It still made two of three invalid PaddleOCR items look usable. For example, the chain admitted 2 for a written 29 and admitted 1 after reading a written −1 correctly on its first hypothesis. Keep the original transcription and require teacher confirmation. [Paddle results](evidence/paddle.json) · [TrOCR raw](evidence/trocr.json) · [TrOCR crop](evidence/trocr-crop.json) · [Failure cases](evidence/failure-cases.json)

### Preprocessing ablation

The PaddleOCR single-factor test CER counts, out of 219 characters, were 16 raw, 10 after ink cropping, 17 grayscale, 19 autocontrast, 23 median denoise, 16 after annotated perspective correction, 16 after annotated rotation correction and 14 at half resolution. The combined chain yielded 9 errors. The chain performed best for name CER on validation as well, with four validation edits versus seven raw. Ink cropping and the chain tied for the highest validation score accuracy. The chain rectifies using known fixture corners and therefore includes an oracle geometry input. It is an upper-bound experiment for rectification, and its test metrics do not validate a real photo corner detector. Contrast and denoising alone hurt score recognition under this specific configuration. Improvements need a larger test set, repeated captures and an independent layout detector before promotion.

### Training and augmentation

There were zero authorized contributors, so pretrained TrOCR adaptation was deferred. Its scripts implement writer-gated data loading, loss masking, validation, early stopping, learning-rate reduction and safetensors checkpoints. The research instead trained a small numeric-only CTC baseline from synthetic glyphs. Using extra rotation and blur changed decoded test accuracy from 1/45 to 0/45 on CPU. Validation loss decreased, yet the greedy decoder rarely emitted the intended digits. The nearest-glyph baseline beat both sequence checkpoints. The experiment provides a learning curve and a reproducible failure, with no evidence that this small CTC configuration should advance. [Learning curves](evidence/digit-learning-curves.png) · [Original validation logs](evidence/learning-curves.json) · [Checkpoints](checkpoints/SHA256SUMS)

### Roster-aware decoding

Each test cohort contains 15 uniquely present cases, three duplicate-name cases and six absent cases. Candidate generation uses normalized edit distance and token overlap, with optional three-best and coarse Latin phonetics. Logistic calibration uses validation ranking evidence. It estimates whether the top candidate is a correct nonduplicate, and the acceptance rule adds score, margin and duplicate gates. Validation target false acceptance was 10% or less among accepted suggestions. No parameters were fit on test.

For the PaddleOCR chain, unique exact matching identified 12/15 present cases, while ranked top-1 and top-3 recovered 15/15. Both top-1 and three-best reranking accepted 17/24 test cases. Fourteen were correct and three were false matches, all when the true student was absent. They abstained on 3/3 duplicate names and falsely accepted 3/6 absent cases. Brier score was 0.147 and five-bin ECE was 0.112 for three-best reranking. The phonetic ablation changed ECE slightly and recovered zero additional present or absent decisions. Tight crop plus TrOCR had 15/15 present top-3 recall and still falsely accepted 3/6 absent cases. These results support showing short candidate lists. They do not support writing any result from a model suggestion. [Roster evidence](evidence/paddle.json)

## Hardware and operating cost

| Workload | Warm median per crop | Warm P95 per crop | Process high-water RSS |
| --- | ---: | ---: | ---: |
| Segmented glyphs, CPU batch 4 | 0.61 ms | 0.82 ms | 59 MiB |
| Digit CTC, CPU batch 4 | 1.89 ms | 2.02 ms | 261 MiB |
| PaddleOCR chain, CPU batch 4 | 15.42 ms | 19.25 ms | 151 MiB |
| TrOCR crop, MPS batch 4 | 186.91 ms | 290.85 ms | 459 MiB |

Timings include crop preprocessing, inference and decoding, with batch time divided by the number of crops. They exclude model loading and separate the first batch. PaddleOCR and TrOCR ran in separate processes. The system RSS high-water mark is cumulative and does not capture all unified memory attributable to MPS. In a matched ten-crop TrOCR batch-one run, the warm median was 1,534 ms on CPU and 427 ms on MPS. Their warm P95s were 1,804 ms and 533 ms. Maximum sampled MPS driver allocation was 1,494 MiB. This was a narrow same-input profile, with nine warm calls per device and no controlled thermal or cold-cache reset. [CPU profile](evidence/trocr-cpu-profile.json) · [MPS profile](evidence/trocr-mps-profile.json)

Hosted OCR spend was **$0 for the measured offline runs**. As a cost illustration, 15.42 ms at an assumed 30 W and $0.15/kWh is about $0.000000019 per crop, or $0.000000039 in electricity for a name and score pair. This excludes the Mac itself, memory capacity, software maintenance, QA and teacher review. No energy meter was used. Phase 3A documented the Flash-Lite pricing and a hypothetical provider cost, but the two phases did not run on a common provider denominator. The Phase 3A Apple Vision result of 11/19 correct student-score pairs was measured on a different six-register synthetic corpus. No inference about improvement over Apple Vision or Gemini follows from this comparison. [Prior benchmark](../../docs/ai-transformation/PHASE_3A_BULK_MARKS.md) · [Gemini pricing](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite)

## Product decision

**For the founder.** PaddleOCR can suggest names cheaply on-device, and the roster helps it recover spelling mistakes. The same roster can also turn a missing student into a convincing wrong candidate. Score bounds have a similar limitation. An OCR error can land inside the allowed range. Because accuracy on real handwriting and review time are still unknown, the current experiment supports neither automatic saves nor replacing Gemini.

After a fresh approval for the next study, collect adult contributors’ handwriting on fictional examples. Run a comparison on the same sealed score crops, imaging conditions and teacher tasks. Test local PaddleOCR as an optional second reader, with Gemini’s existing score path and the QR/manual workflow available. Hold out writers, use realistic missing-roster cases, and log teacher correction burden using the existing target of at least 30% median time saved per 100 correct marks. Measure uncertainty with writer-cluster intervals, calibration on independent data, warm and cold latency, errors by script and confidence, and actual charges. The design gate for name recognition also calls for at least 15% relative CER reduction over the best suitable pretrained baseline before promoting adaptation. [ML research plan](../../docs/ai-transformation/ML_RESEARCH_PLAN.md) · [Evaluation plan](../../docs/ai-transformation/MODEL_EVALUATION_PLAN.md)

The research stopped with the offline comparison. Pretrained adaptation, real writer collection, Devanagari benchmarking, equivalent live Gemini evaluation and integration remain open.

## Verification and handoff

Eight Python tests passed. The dataset audit verified all 776 crop hashes and their split boundaries. Both retained checkpoint hashes matched. An independent PaddleOCR process reproduced the recognition, validation and roster metrics for raw, crop and chain inputs. Timing is host-dependent and was excluded from the equality check.

The workspace adds the lock file and experiment configuration, dataset generator and cards, model adapters, training and evaluation entry points, provider archive scorer, regression tests, two local checkpoints, synthetic examples, learning curves and machine-readable evidence. The [transformation tracker](../../docs/ai-transformation-progress.md) records the research decision. The acceptance condition for this phase was a reproducible offline evaluation with preserved uncertainty and rights evidence. The commercial release conditions require the independent writer cohort, a matched provider trial and teacher review timing.

Suggested commit `research: benchmark offline handwriting recognition for MathLogs`.
