# Phase 4C retrieval model comparison

The same 252 permitted document records and 360 query strings were encoded by both embedders. The held-out ranking comparison covers 240 queries, 168 of which are answerable. E5 and MiniLM use their publisher-specified mean pooling with padding masked out and L2 normalization. E5 uses separate query and passage prefixes in every language. The cross-encoder receives each query and passage together and produces a relevance logit. The ranking comparison uses the same candidates and identifiers, with the constraint-free dense ablation dropping educational filters while retaining authorization.

## Model cards

| Checkpoint | Architecture and publisher terms | Local evidence |
| --- | --- | --- |
| `intfloat/multilingual-e5-small` at `614241f` | MIT-tagged publisher checkpoint, 12 layers, 384 dimensions, 512-token inference limit, multilingual contrastive retrieval. The publisher reports broad multilingual coverage. | 117.65M parameters and 470.64 MB of FP32 Safetensors. Ran on CPU and MPS. |
| `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2` at `e8f8c21` | Apache-2.0-tagged publisher checkpoint, multilingual MiniLM, 12 layers, 384 dimensions, 128-token author configuration, 50 listed languages. | 117.65M parameters and 470.64 MB of FP32 Safetensors. Ran on CPU. |
| `cross-encoder/mmarco-mMiniLMv2-L12-H384-v1` at `1427fd6` | Apache-2.0-tagged multilingual MiniLMv2 cross-encoder trained on translated MS MARCO. Scores are raw logits. This experiment caps input at 256 tokens and reranks at most eight candidates per query. | 117.64M parameters and 470.59 MB of FP32 Safetensors. Scored 1,744 pairs for 252 queries on CPU. |
| `BAAI/bge-m3` at `5617a9f` | MIT-tagged 24-layer XLM-R-based model with 1024-dimensional dense vectors, sparse and multivector outputs and up to 8,192 tokens. The publisher reports support for over 100 languages. | Reviewed. Local performance is unknown. The checked revision did not publish a Safetensors file. Its ONNX data sidecar alone is 2.27 GB. |

Publisher and artifact references. [E5 card](https://huggingface.co/intfloat/multilingual-e5-small), [E5 paper](https://arxiv.org/abs/2402.05672), [MiniLM card](https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2), [mMARCO card](https://huggingface.co/cross-encoder/mmarco-mMiniLMv2-L12-H384-v1), [BGE-M3 card](https://huggingface.co/BAAI/bge-m3), [BGE-M3 files](https://huggingface.co/BAAI/bge-m3/tree/5617a9f), [local manifest](../../research/retrieval/model-config.json).

The pinned weight licenses are publisher statements for the distributed artifacts. E5 and the mMARCO reranker document MS MARCO-derived training. Microsoft’s notice describes the original dataset as research-only and asks users of research outputs to seek legal advice for commercial use. The experiments download weights only and do not use MS MARCO data directly. Commercial clearance and downstream data review are still required before model promotion. [E5 training data](https://arxiv.org/html/2402.05672v1), [MS MARCO notice](https://microsoft.github.io/msmarco/Notice.html).

## Held-out effectiveness

| Ranking method | Recall@5 | nDCG@5 | No-match recall |
| --- | ---: | ---: | ---: |
| Structured keys and offline BM25 | 83.63% | 0.833 | 97.92% |
| E5 dense only | 41.22% | 0.321 | 0% |
| MiniLM dense only | 39.44% | 0.323 | 0% |
| E5 dense with hard keys | 76.34% | 0.696 | 0% |
| MiniLM dense with hard keys | 75.45% | 0.708 | 0% |
| E5 weighted hybrid | 84.97% | 0.804 | 0% |
| MiniLM weighted hybrid | 84.08% | 0.805 | 0% |
| E5 RRF | 83.33% | 0.824 | 0% |
| E5 RRF without term expansion | 83.04% | 0.823 | 0% |
| MiniLM RRF | 81.40% | 0.825 | 0% |
| E5 RRF plus mMARCO | 79.31% | 0.743 | 0% |
| E5 weighted with validation rejection | 67.26% | 0.636 | 100% |
| MiniLM weighted with validation rejection | 60.57% | 0.576 | 100% |
| E5 RRF plus mMARCO with validation rejection | 75.15% | 0.699 | 93.75% |

The best raw hybrid lift over offline BM25 was 1.34 percentage points overall, below the five-point target. Its English, Hindi and Hinglish recall@5 values were 86.61%, 81.25% and 85.63%. Offline BM25 obtained 84.52%, 82.39% and 83.13%. The raw dense-only runs had wrong exercises in at least 98.61% of numbered cases with explicit edition context. Hard filters eliminated those wrong-exercise outcomes in the constrained runs.

Weighted fusion combines min–max normalized lexical and cosine scores with fixed weights 0.4 and 0.6 per candidate set. Reciprocal rank fusion sums `1 / (40 + rank)` from each list. Reranking reorders the top eight hybrid candidates and keeps the original tail. Reranking lowered nDCG@5 from 0.824 to 0.743 before rejection. The validation set fixed raw score and margin cutoffs under its false-acceptance target. Those scores are model- and corpus-specific. The [failure analysis](RETRIEVAL_FAILURE_ANALYSIS.md) explains the rejection trade-off. [Full results](evidence/phase-4c-local-results.json).

## Hardware

| Run | Index throughput | Query P50 / P95 | Peak process RSS |
| --- | ---: | ---: | ---: |
| E5 CPU | 133.87 documents/s | 11.10 / 12.08 ms | 950 MB |
| E5 Apple MPS | 199.94 documents/s | 8.79 / 30.15 ms | 829 MB |
| MiniLM CPU | 140.68 documents/s | 10.36 / 11.53 ms | 915 MB |
| mMARCO CPU | 116.13 pairs/s | 64.36 / 77.41 ms | 949 MB |

Apple M3 Pro, 18 GiB unified memory, PyTorch 2.10.0. MPS availability was verified on the host outside the managed shell. E5 CPU and MPS vector components differed by at most `2.384e-7`. MPS driver allocation after the run was 1.29 GB of unified memory. The driver metric and process RSS measure different things. A repeat mMARCO inference reproduced all logits and peaked at 959 MB RSS. All document, query and reranking inputs fit within their configured token limits in the matched primary runs.

The 32-document CPU update proxy with a batch size of one took 448.80 ms for E5 and 425.37 ms for MiniLM. The separate E5 unit-level run processed 918 entries in 7.44 s. Each 384-dimensional float32 vector occupies 1,536 bytes. The 252-document payload is 387,072 bytes. The 918-unit payload is 1,410,048 bytes. Vector storage numbers exclude database pages, index structures and backups. [Measured profiles](evidence/phase-4c-local-results.json).
