# Model cards and artifact rights

All results are from isolated offline runs on fictional crops. None of these models is approved for an automated marks or identity decision.

## TrOCR Base Handwritten

- Artifact `microsoft/trocr-base-handwritten` at `eaacaf452b06415df8f10bb6fad3a4c11e609406`. The pinned publisher card labels it MIT and documents IAM fine-tuning. The publisher lists IAM dataset restrictions separately. A MIT checkpoint tag does not resolve the provenance review required for a commercial product. Benchmark inference used the publisher’s safetensors file, locally and unmodified. No upstream weights are redistributed here.
- Use for isolated Latin handwriting lines with the published processor and three generation beams. The model loader warns that two encoder pooler weights are absent. Generation consumes the encoder hidden states and the missing pooler is unused in this path. Loaded variables and asset hashes are available in the run metadata.
- TrOCR Small was considered. Its published snapshot has only a PyTorch binary and its checkpoint card has no explicit license field. The research selected the Base safetensors artifact with a clear publisher tag. [Base model card and files](https://huggingface.co/microsoft/trocr-base-handwritten/tree/eaacaf452b06415df8f10bb6fad3a4c11e609406) · [Small model files](https://huggingface.co/microsoft/trocr-small-handwritten/tree/b4648cfa171985a6745f37ddd637e98c0da958ac) · [TrOCR paper](https://ojs.aaai.org/index.php/AAAI/article/view/26538)

## PaddleOCR English PP-OCRv5 Mobile Recognition

- Artifact `PaddlePaddle/en_PP-OCRv5_mobile_rec_onnx` at `3fafbc3b5dcf93dd72add9f48368be8a3a2cd33b`. The publisher labels the ONNX model Apache-2.0. Code is also Apache-2.0 upstream. The bundled model YAML specifies BGR, 48-pixel height, a 320-pixel input width and a CTC character dictionary. The project uses ONNX Runtime CPU and does not install the Paddle training stack.
- Scope is cropped English/Latin mixed text and numbers. The Devanagari ONNX model is separately labeled Apache-2.0 and was considered but excluded for lack of a comparable native-script held-out set. No ONNX model weights are checked into this project. [Checkpoint and terms](https://huggingface.co/PaddlePaddle/en_PP-OCRv5_mobile_rec_onnx/tree/3fafbc3b5dcf93dd72add9f48368be8a3a2cd33b) · [PaddleOCR license](https://github.com/PaddlePaddle/PaddleOCR/blob/main/LICENSE) · [Devanagari checkpoint](https://huggingface.co/PaddlePaddle/devanagari_PP-OCRv5_mobile_rec_onnx) · [PaddleOCR 3.0 report](https://arxiv.org/abs/2507.05595)

## Segmented numeric templates and small digit CTC

- The segmented baseline thresholds each column, splits into glyphs, matches templates from the training fonts and infers punctuation from small components. The locally trained sequence baseline is a 38,461-parameter CNN with a CTC head. Its vocabulary is digits, decimal point, minus and blank. It has no weights or examples from IAM, EMNIST or production. The two retained checkpoints contain original parameters from the fictional font fixtures. They are owned-project research artifacts under the repository’s terms, with checksums provided. No third-party pretrained weights are included.
- Training configuration, held-out failures and learning curves are included. Both methods can drop digits or punctuation. The CTC checkpoint was selected by validation loss. Falling loss produced poor decoded accuracy and the model should remain a benchmark.

## Gemini and Apple Vision reference

MathLogs uses Gemini 3.5 Flash-Lite for score OCR with provider policy gates. The Phase 3A Apple Vision benchmark was run on a different synthetic register corpus. This phase made no provider calls. The comparison tool accepts a fully matched, externally approved archive of synthetic score outputs and checks per-image hashes. It does not upload names, images or labels. [Gemini model card](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite) · [Gemini terms](https://aistudio.google.com/docs/terms) · [Phase 3A evidence](../../../docs/ai-transformation/PHASE_3A_BULK_MARKS.md)
