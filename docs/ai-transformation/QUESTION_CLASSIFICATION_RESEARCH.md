# Classification research

420 synthetic questions span 35 authored families with 240 training, 60 validation and 120 held-out prompts. Translations and numerical siblings share a split. No independent teacher labels exist.

- charLogistic: chapter accuracy 0.8250, concept macro F1 0.2315.
- frozenE5Logistic: chapter accuracy 0.9083, concept macro F1 0.4103.
- rules: chapter accuracy 0.7750, concept macro F1 0.6631.
- wordCharLogistic: chapter accuracy 0.8583, concept macro F1 0.2036.
- wordCharSVM: chapter accuracy 0.8583, concept macro F1 0.1833.
- wordNormalizedLogistic: chapter accuracy 0.8083, concept macro F1 0.2507.
- wordRawLogistic: chapter accuracy 0.8000, concept macro F1 0.1965.

The 0.85 concept macro-F1 threshold remains unmet. Reported accuracy measures agreement with authored fixtures. Confidence is uncalibrated. Word normalization, word/character fusion and frozen embeddings are measured ablations. Per-class and per-language results are in the evidence JSON. No transformer fine-tuning was justified by the available labels.
