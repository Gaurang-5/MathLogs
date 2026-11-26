# Phase 4C multilingual educational retrieval

**Decision A. Retain existing lexical and structured search.** The Phase 4C natural-language endpoint is available for local, allowlisted work. Neural retrieval stays in the research workspace. Phase 4D has a **conditional GO** for synthetic, evidence-only development after this phase is reviewed. Production semantic retrieval and live YouTube integration are both **NO-GO**. [Deployment decision](RETRIEVAL_DEPLOYMENT_DECISION.md).

## Completed functionality

The new read-only endpoint, `POST /api/student-portal/intelligence/v1/educational-search`, accepts a bounded question and optional syllabus/location selection. It resolves explicit class, board, textbook, edition, subject, chapter, exercise and question separately from inferred concepts. Text normalization covers NFKC, Devanagari digits and some Hindi ordinals. The rules recognize common abbreviations, an initial transliteration and misspelling dictionary, video or PDF requests, notes and practice. Exact identifiers remain strings, so `13.1` and `13.10` resolve to different records.

The service filters authorized syllabus contexts and applies hard curriculum constraints before ranking. It returns ambiguity when multiple allowed editions or locations fit. Exact misses can return explicitly labelled related chapter resources. A matching lecture with no checked cue returns video-level evidence. Empty and weak results return explicit statuses. The portal shows textbook and edition, source excerpts, PDF pages and stored cue intervals. It reopens resource details through the existing authorization path. Teacher-supplied timestamps are reported as entered and are never derived from the query or vector.

The same Phase 4A/4B publication, institute, current enrollment, batch, retention and availability predicates are reused. Searchable, published revisions must have independent provenance and a permission reference. The evidence query does not read YouTube display titles, descriptions or captions. The service rechecks the resource/revision pair before returning it. Staff-only quiz references and answer keys stay staff-only. Student practice is limited to published, marked practice resources. There is no external model in the application request path.

The research workspace adds a versioned synthetic dataset, local model runner, digest-checked vector index, fusion and reranking evaluation, score rejection and a four-way temporal segmentation study. The index supports document, PDF page, transcript segment, question and concept units. The quality comparison ranks document-level entries on identical fixtures. The separate unit-level run establishes indexing feasibility. The temporal comparison uses teacher cues and lexical scores. It does not establish neural chunk-level retrieval accuracy.

## Local results

The complete Phase 4A and Phase 4B designs, research and benchmark evidence were reviewed before implementation. Phase 4B search was measured before the new service was written and rerun as a matched baseline using the same held-out split. In the matched run, its unedited full-question lexical search retrieved no graded resources. It found 36 of 36 authored English keywords, 36 of 36 authored Hindi keywords and 36 of 36 exact concept filters in supplementary searches across all families. Its explicit structured search matched all 48 exact exercise questions. Full natural questions have a different word-overlap profile from the short labels that the original search handles well.

| Held-out method | Recall@5 | nDCG@5 | No-match recall |
| --- | ---: | ---: | ---: |
| Phase 4B search with raw natural questions | 0% | 0.000 | 100% |
| Phase 4B search with supplied exact filters when available | 28.57% | 0.286 | 100% |
| Phase 4C Express service | 76.34% | 0.686 | 97.92% |
| Offline BM25 plus exact filters | 83.63% | 0.833 | 97.92% |
| E5 weighted hybrid before rejection | 84.97% | 0.804 | 0% |
| E5 weighted hybrid after validation rejection | 67.26% | 0.636 | 100% |
| E5 RRF plus multilingual reranker after rejection | 75.15% | 0.699 | 93.75% |

The 240 held-out queries span 24 disjoint lesson families, with 168 answerable, 48 no-match and 24 ambiguous cases. Phase 4C reached 80.36% English, 75.00% Hindi and 69.38% Hinglish recall@5. These are below the 85% per-language gate. Its family-bootstrap recall@5 interval was 70.83–82.14%. It resolved 48 of 48 exact exercise and question cases, correctly abstained on all 24 ambiguous cases and returned all 24 checked segments within 15 seconds. The checked segments came from teacher cue fixtures, and their measured mean absolute start error was zero. The held-out entity score was 432 true positives with zero false positives or false negatives for the labelled numbered fields and practice intent. Coverage for unlabelled entity types is unknown. [Dataset card](RETRIEVAL_DATASET_CARD.md), [failure cases](RETRIEVAL_FAILURE_ANALYSIS.md), [detailed metrics](evidence/phase-4c-local-results.json).

The integrated service measured 45.66 ms P50 and 53.14 ms P95 across held-out PostgreSQL calls over a local socket. This includes multiple authorization and evidence queries on the measured fixture. It excludes network, browser and deployment load. E5 and MiniLM CPU query inference measured 12.08 ms and 11.53 ms P95 respectively, with roughly 0.95 GB and 0.92 GB model process RSS. The reranker measured 77.41 ms P95 on up to eight pairs and reduced nDCG@5 relative to its original hybrid ranking. These are separate component measurements from different processes. The local result does not establish end-to-end hosted neural latency. [Model and hardware comparison](RETRIEVAL_MODEL_COMPARISON.md).

## Verification and operational costs

- 96 targeted server checks passed. This includes 79 in the Phase 4C regression command and 17 in the fresh Phase 4A and Phase 4B PostgreSQL regression databases.
- All 38 existing migrations applied to the fresh Phase 4C database. Server type checking passed. Phase 4C requires no schema migration.
- 47 targeted web tests passed. Targeted ESLint and the feature-enabled Vite build passed. The full web type checker reported exactly the same 135 diagnostics as the saved Phase 4B run. The failures are outside the changed retrieval files, including existing quiz-related code.
- Five Python index and temporal tests passed. The missing and tampered local weight probes produced no embeddings. A process deadline test ended before output publication. The reranker rejected a mismatched shortlist digest. The Express service uses PostgreSQL without loading weights or waiting for a model.
- Zero unauthorized resource exposures or fabricated timestamps were observed in the final evaluation and focused authorization tests. No private educational content or student information was used. No live YouTube request, external model inference call, private R2 check, staging run or production deployment took place.

The application adds SQL work when its local flag is enabled. It does not add a paid inference dependency or a separate database. Actual inference spending was zero. Host memory and compute estimates for a future deployment must be based on its expected document sizes, rights changes, cold starts, concurrency and traffic. The official YouTube adapter and playback gates retain their earlier status. [Deployment and cost analysis](RETRIEVAL_DEPLOYMENT_DECISION.md).

## Run or roll back

Generate the corpus, exercise the isolated PostgreSQL and Python experiments and build the UI using the [reproduction instructions](../../research/retrieval/README.md).

For local interactive use, set `LEARNING_LIBRARY_ENABLED=true` and set `LEARNING_LIBRARY_ALLOWED_INSTITUTES` to the approved fixture institute IDs. On the same nonproduction server, set `LEARNING_RETRIEVAL_ENABLED=true` and `LEARNING_RETRIEVAL_ALLOWED_INSTITUTES` to the subset approved for question search. Build or start the client with `VITE_LEARNING_LIBRARY_ENABLED=true` and `VITE_LEARNING_RETRIEVAL_ENABLED=true`. Use the full student portal sign-in and an actively enrolled fixture account. Open **Learning resources → Search by question**. The route rejects production mode and unauthenticated or non-allowlisted requests.

Disable the server retrieval flag to cut off access. Rebuild with the client retrieval flag disabled to remove the interface. The existing keyword search and resource management workflows stay available. Fixture data and model outputs remain in their disposable workspaces.

## Changed files

| Area | Files |
| --- | --- |
| Server | `server/.env.example`, `server/src/routes/learningLibraryRoutes.ts`, `server/src/services/learning/retrieval.ts`, and the new `server/src/services/learning/intelligence/{query,evidence,service}.ts` |
| Web | `client/src/features/learning-library/{api.ts,StudentQuestionSearch.tsx}`, `client/src/pages/{StudentResources.tsx,LearningLibrary.test.tsx}` |
| Server benchmarks and tests | `server/scripts/benchmarkRetrieval.ts`, `server/tests/{educationalRetrieval.test.ts,educationalRetrieval.postgres.test.ts}` |
| Research | `research/retrieval/{.gitignore,README.md,experiment.json,model-config.json,requirements-models.txt,data/families.tsv,dataset.py,models.py,rank.py,temporal.py,units.py,evaluate.py,test_retrieval.py}` |
| Documentation | This report, `RETRIEVAL_MODEL_COMPARISON.md`, `RETRIEVAL_DATASET_CARD.md`, `RETRIEVAL_FAILURE_ANALYSIS.md`, `RETRIEVAL_DEPLOYMENT_DECISION.md`, `evidence/phase-4c-local-results.json` and `docs/ai-transformation-progress.md` |

The original Phase 4A/4B lexical ranking body stays unchanged. Phase 4C exports the authorization and join builders so the new evidence query applies the same row policy. The release uses the existing application authorization boundary and no second production retrieval backend.

## Acceptance and remaining work

The local safety and reproducibility criteria passed for the fixture scope. The production relevance threshold failed. Unrelated-topic lexical acceptance, weak paraphrase coverage, Hindi inflection, Roman Hindi spelling, incomplete entity coverage and teacher-cue generalization remain material limitations. Validate on genuinely independent teacher judgments, across institutes and longer resources. Record the rights for each source, add a separate validation cohort for rejection, test source revocation through any future vector store and repeat the benchmark before a rollout decision. A hidden raw embedding score should never be presented as a confidence probability.

The best use of the current work is evidence-only development. A question can be grounded in a published, authorized resource and a checked interval when one exists. Student-facing generative tutoring, live sync and neural production search require their own evidence and approvals.

Suggested commit `feat: add gated multilingual educational retrieval`.
