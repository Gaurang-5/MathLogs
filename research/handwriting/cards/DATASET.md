# MathLogs synthetic handwriting v1

This dataset tests an offline recognition pipeline under controlled perturbations. The names were composed for the experiment. They use Indian naming patterns written in Latin script. No production data, photographed handwriting, participant identity, account number or institute roster was used. Coincidental matches to names of real people are possible.

| Split | Independent font families | Name crops | Score crops | Total |
| --- | --- | ---: | ---: | ---: |
| Train | Caveat, Kalam, Patrick Hand | 24 | 600 | 624 |
| Validation | Architects Daughter, Handlee | 16 | 64 | 80 |
| Test | Cedarville Cursive, Bad Script, Gochi Hand | 24 | 48 | 72 |

Each family contributes one fictional register and one answer-sheet header with bounding-box annotations. Those 16 documents are composed of the existing crops and inherit their groups. They create layout fixtures and are excluded from recognition denominators. Unit tests verify that annotated page cells match their source pixels. Every crop has a recorded label, kind, exact SHA-256, source identifier, split, layout tag, photometric distortion and, where available, the synthetic rectangle geometry. Generation uses a fixed seed, bounded rotations, perspective, shadow, blur, noise, reduced resolution and varied ink colors. These are simulated camera effects. The datasets do not cover real pen pressure, score strike-throughs, phone EXIF, diverse Indic scripts, or names written across cell boundaries.

## Terms

The eight font files and accompanying SIL Open Font License 1.1 texts come from the pinned Google Fonts revision. The fetch script downloads each corresponding `OFL.txt` and records content digests. The OFL permits usage of the fonts to render images and documents, subject to the font license for the font files themselves. The workspace does not redistribute those files. The synthetic rendering is the only dataset used in the measured runs. [Pinned font source](https://github.com/google/fonts/tree/83c62e30d87daa70216dab6b984d00d20d96d585/ofl) · [SIL OFL FAQ](https://openfontlicense.org/ofl-faq/)

IAM, EMNIST and IIIT-INDIC-HW-WORDS were excluded from the actual experiments. IAM's publisher limits the data to noncommercial research. The Hindi and Tamil IIIT pages declare CC BY 4.0, but the archives, bundled notices, contributor handling and suitability for this name-field task have not been reviewed. IIIT word crops would be a separate script-transfer dataset. No claim is made about licenses of individual downloaded archives. [IAM publisher](https://fki.tic.heia-fr.ch/databases/iam-handwriting-database) · [IIIT Hindi](https://ilocr.iiit.ac.in/dataset/18/) · [IIIT Tamil](https://ilocr.iiit.ac.in/dataset/22/) · [NIST EMNIST](https://www.nist.gov/itl/products-and-services/emnist-dataset)

## Authorized writer collection protocol

1. Obtain the owner’s authorization and applicable research or ethics determination before recruiting adults. Use a written participant notice that states what is collected, the permitted training, evaluation and redistribution purposes, terms for derivative checkpoints and a removal contact. No recruitment or data collection occurred in this phase.
2. Give each writer an assigned list of fictional names, template images and scores, with repeated names, lookalikes, zero, decimal, blank and corrected entries. Capture at least two allowed layouts, several phone conditions and multiple scripts when in scope. Record writer code, capture session and layout metadata. Keep any consent roster separately under restricted access.
3. Strip EXIF and inspect for real names or identifiers before creating the manifest. Assign writers to splits before augmentation. A writer’s photographs, sessions, crops and derivatives stay together. Reserve an independent site or capture protocol as a secondary test when possible. Verify duplicated file hashes, re-encoding duplicates and near-duplicate clusters before sealing the split. SHA-256 in the current loader detects exact files and verifies source groups. It does not infer a writer from handwriting or replace deduplication during real-data intake.
4. Double-transcribe fields with independent reviewers and adjudicate disagreements. Seal the source manifest, document edits, and keep writer labels out of model inputs. On withdrawal, trace images and crops through source IDs and review checkpoint handling under the approved policy.
5. Treat the minimum of 30 train, 10 validation and 20 test adult writers plus 600 train lines as an engineering gate to attempt training. It is not a statistical sufficiency claim. Set final sample size by writer-cluster precision targets and stratify by script, capture condition and ambiguous/absent roster membership.

This version is **font-disjoint**. It contains zero human handwriting writers. Its results support pipeline diagnostics and model selection for a later trial.
