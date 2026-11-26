# Similarity evaluation

The benchmark compares normalized equality, SHA-256 equality, token Jaccard, TF-IDF, character n-grams, mathematical signatures, frozen multilingual embeddings and hybrids. Pair labels distinguish equivalent renderings, numerical/shape variants and other tasks. Numerical variants are hard negatives for duplicate identity. Shared concepts or methods require separate review. No automatic merge is implemented.

Thresholds are selected on validation with precision and hard-negative limits. When no nonempty threshold meets the limits, the script reports a fallback F1 threshold and its failure reason. This does not authorize promotion. Precision-recall envelopes, candidate Recall@5 and hard-negative errors are in the evidence JSON. Equal text and hash detection use exact equality. A corrected repeat records this metric definition explicitly.

The measured encoder processed 420 prompts at 360.8 records/s on CPU with about 930 MB peak RSS. The vectors occupy 645,120 bytes. Rule latency was below 0.1 ms P95 in the first run. These small fixtures demonstrate no computational bottleneck warranting C++ integration. Native overhead and production-scale PostgreSQL comparisons remain unmeasured.
