# Phase 4C retrieval failure analysis

## Numbered retrieval and permissions

The Phase 4C service returned the correct exercise and question on all 48 held-out exact cases. All 24 ambiguous cases produced an explicit ambiguity response. The 24 cases with a lecture and missing teacher timing returned a video-level result. The 24 related-only cases returned chapter-level resources with no claimed exact match. These are results on fixtures with complete publisher-entered context and a limited number of rights and location patterns.

Dense search without textbook constraints returned an incompatible exercise in the top five on 98.61% of numbered queries for E5 and 100% for MiniLM. This includes 72 queries with a specified context and exercise, covering exact and unavailable cases. The embedding is useful for comparing meaning but cannot enforce that two numbers are equal. Hard constraints must be applied before ranking. Treat ambiguous textbook editions as an unresolved question.

The corrected benchmark and independent API regressions disclosed zero unauthorized resources. Tests covered a signed session with the wrong purpose, cross-institute substitution, unauthorized context IDs, non-indexable sources, unpublishing, deletion and enrollment ending between candidate selection and the final response. The vector index tests separately covered failed updates, document mutation, wrong institute, publication revocation and missing sources. A test set with zero leaks estimates only the paths exercised. The [dataset card](RETRIEVAL_DATASET_CARD.md) records the corrected seed configuration.

## Topic retrieval

| Example | Observed behavior | Likely mechanism |
| --- | --- | --- |
| “टकराकर चिपकी हुई दो गाड़ियों का साझा वेग कैसे निकालें?” | PostgreSQL returned insufficient evidence for the momentum lesson. | The lesson uses related forms for sticking and velocity. Literal token matching plus the minimum rank left too little evidence. |
| “पहला पत्ता लाल पता हो तो अगली घटना की संभावना कैसे बदलती है?” | PostgreSQL returned no resource for conditional probability. | The lesson describes restricted sample spaces. Its vocabulary only weakly overlaps the card example. |
| “botanical seed dispersal by bats” | PostgreSQL returned resources from another topic. One out of 48 negative queries received a result. | Weak shared lexemes produced a lexical match. A nonempty hit is insufficient evidence of topical relevance. |
| “opposite phase wali ripples ek dusre ko cancel kaise karti hain?” | Hinglish paraphrases of this kind remain difficult across the benchmark. | Roman Hindi, English science terms and independently written passages use divergent spellings and phrasing. |

For the integrated local endpoint, held-out concept hit@5 was 37.50% in the English concept-only slice, 62.50% in Hindi and 58.33% in Hinglish, each on 24 separately authored questions. The combined per-language numbers are higher because exact and practice cases score well. Precision of no-match responses was 61.04%. A large share of the endpoint’s empty responses were missed answerable questions.

## Rejection and reranking

Every ungated dense and hybrid run returned a result for every held-out no-match query. The validation grid searched raw score cutoffs and score margins using the 60 validation queries from six separate lesson families. There were 12 negatives. The frozen limit was 5% negative acceptance, which meant that even one false acceptance failed the validation limit. That small sample limits transfer confidence.

The chosen E5 weighted cutoff was 0.83443 with zero minimum margin. It rejected every held-out negative and reduced recall@5 from 84.97% to 67.26%. E5 RRF’s cutoff and margin reduced recall@5 from 83.33% to 55.06%. The cross-encoder rejection run retained 75.15% recall@5 and correctly rejected 45 of 48 negatives. Its score is a logit used for ranking and rejection. Neither the logit nor cosine similarity is a probability.

This repeats a risk observed in the handwriting roster experiment. Restricting possible candidates is useful when the evidence is grounded. A small candidate set can still make a wrong answer look convincing when the correct answer is missing. Keep an explicit no-match response and test negatives from the intended use. [Handwriting report](../../research/handwriting/REPORT.md).

## Temporal evidence

| Segmentation | Within 15 seconds | Mean absolute start error | Gold interval coverage | Mean interval IoU |
| --- | ---: | ---: | ---: | ---: |
| Fixed 28-word windows | 0/24 | 29 s | 100% | 0.554 |
| 28-word windows with 12-word overlap | 0/24 | 29 s | 100% | 0.554 |
| Teacher chapter/question/concept markers | 24/24 | 0 s | 100% | 1.000 |
| Coarse concept blocks | 0/24 | 29 s | 0% | 0.000 |

All window boundaries were taken from the source cue records. Fixed and overlapping windows could cover the right explanation while starting at the preceding chapter cue. The phrase-overlap baseline tied on mostly structural queries. The marked method used the independently entered teacher question boundary. The result supports storing exact teacher cues. Long lectures, noisy timing and segment grounding on concept-only questions still require independent labels. [Full benchmark](evidence/phase-4c-local-results.json).
