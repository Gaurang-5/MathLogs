# Phase 4C retrieval dataset card

## Contents and provenance

The corpus and questions are synthetic and authored for this phase. Each of 36 lesson families starts with a subject, bilingual lesson notes, three separately worded topic questions and an unrelated negative. Topics cover mathematics, physics and chemistry. The generator adds edition and exercise collisions, a no-timestamp lecture, a teacher-mapped cue, practice notes and negative permission fixtures. Lesson text and questions were composed for the benchmark. The corpus contains fictional institutes, textbook names, video IDs and personnel. Classroom association comes from seeded enrollment records in a disposable database.

| Split | Lesson families | Distinct queries |
| --- | ---: | ---: |
| Train | 6 | 60 |
| Validation | 6 | 60 |
| Held-out | 24 | 240 |
| Total | 36 | 360 |

There are 468 synthetic resource rows. The document encoder receives an allowlisted projection of 252 rows with 180 distinct title-plus-text strings. Duplicate passages are deliberate hard negatives when a similar item belongs to a different edition or has a different question or exercise number. They remain grouped within a lesson family. The unit-level experiment embeds 918 source units, comprising 252 document units, 126 pages, 108 transcript segments, 180 question units and 252 concept units. Unit counts are derived from the resource rows.

The held-out queries comprise 132 English, 44 Hindi and 64 Hinglish cases. Of these, 168 are answerable, 48 are no-match and 24 are ambiguous. There are 48 exact exercise/question cases, including 24 with teacher-checked intervals. There are another 24 exact-unavailable cases with related chapter resources. Some exact questions combine Devanagari digits and ordinal words. Hinglish includes Roman Hindi, code-switching, spelling variations and varied requests.

## Labels and splitting

Lesson families include all paraphrases, corresponding resource revisions and their hard negatives. The split distributes each subject across train, validation and test. Each partition uses its own synthetic reader and institute fixtures in PostgreSQL. Validation candidates come only from validation families. Pretrained models are frozen. The train partition is present for future fitting and is not used to fine-tune the current models.

Label generation uses the authored source roles and checked intervals, independently of the rankings. Relevance is graded from 0 to 3. For an exact question, the passing source must agree on institute, textbook edition, chapter, exercise and question. A missing exact source can have a relevant chapter-level result. Teacher cue labels name the source ID and interval separately. Unauthorized resources, staff quiz references, unpublished material and display-only text are negative controls. The labeler and corpus author were the same evaluation workflow. There was no independent teacher annotation or inter-rater agreement study.

A fixture-integrity pass found that the initial PostgreSQL seed gave opposite-tenant decoy rows institute-wide visibility to the corresponding other cohort. The final matched benchmark puts those records in ungranted batch scope, aligning stored authorization with the frozen labels. The query labels, text, thresholds and model weights stayed fixed. The scratch seed run is excluded from the matched comparison. The earlier Phase 4B measurement is retained separately as a historical natural-query baseline.

## Rights and reuse

Use these data for local research, permission regression and reproducibility. No live YouTube metadata, captions, copyrighted textbook excerpt, private teacher input or real student query was used. The repository owner should decide any onward license or publication terms. Future teacher data needs recorded authorization for the use in question. Search and model training require separate consent decisions. Keep actual documents and lecture families held out by source and institute.

The fixture corpus is closed. It has a small set of broad subjects and mostly single-topic queries. Numbered cases use some shared language templates. Teacher markers are clean and the correct cue is known. The benchmark does not estimate real-world accuracy, actual classroom coverage, natural ambiguity, spontaneous spelling variation or long-transcript performance. The single 24-family held-out sample limits interval precision.

Generate the files with `python3 research/retrieval/dataset.py`. The generator validates unique query text and source eligibility for each relevant resource. Configuration, generated document and query SHA-256 digests, and split-specific metrics are in the [benchmark evidence](evidence/phase-4c-local-results.json). [Evaluation configuration](../../research/retrieval/experiment.json).
