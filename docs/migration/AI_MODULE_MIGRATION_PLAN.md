# AI module migration plan

| Phase | Local baseline and migration obligation |
| --- | --- |
| 0.5 and 3 Smart Scan | Keep QR lookup, manual entry and review, existing Expo paths, marks authorization and audit. Bulk register capture/review/commit is implemented locally with synthetic evidence. Commercial usability, provider account terms, staging and real-cohort review remain gates. Custom handwriting stays research-only under Decision D. |
| 4A Content Library | Preserve institute-specific curricula and editions, private assets, page references, revisions, teacher-reviewed publication, enrollment grants, retention, provenance and PostgreSQL FTS. Re-test draft/superseded/revoked resources, R2 authority and processing failures. |
| 4B YouTube | Preserve fixture channel registration, jobs, sync, mappings, teacher timestamps, publish and learner permissions. Live official connector remains NO-GO. API-derived display metadata stays separate from teacher-approved searchable content. Scraping and unauthorized media or caption use are outside the design. |
| 4C Retrieval | Preserve Decision A, lexical and structured search, English/Hindi/Hinglish, textbook edition and exact exercise/question identity, ambiguity, no-match, citations, authorized PDF pages and verified video timing. Replay the held-out 240-query evaluation and retain language and rejection thresholds. Historical topic/model results did not meet the agreed recall gate. Semantic retrieval and reranking stay disabled. |
| 4D Copilot | Local student route, fixture/allowlist gates, scoped evidence service and Python planner are present. Node currently invokes the planner in a restricted subprocess and stores short-lived conversation state locally. Reuse the planner behind in-process Python interfaces after parity. Preserve authorization at every tool and citation; keep evidence-only scope and disable generative tutoring. |

[Phase 3A](../ai-transformation/PHASE_3A_BULK_MARKS.md) · [Phase 4A](../ai-transformation/PHASE_4A_CONTENT_LIBRARY.md) · [Phase 4B](../ai-transformation/PHASE_4B_YOUTUBE_INTEGRATION.md) · [Phase 4C and its gate](../ai-transformation/RETRIEVAL_DEPLOYMENT_DECISION.md) · [Copilot source](../../server/src/services/learning/intelligence/copilot.ts)

Put Gemini operations behind a typed provider interface. Capture legacy request contracts, fallbacks, timeouts, quotas, structured results, idempotency, cache keys and usage. The model IDs below come from source. Account access and deployed revisions were outside M0.

| Path | Local model configuration |
| --- | --- |
| Sticker OCR | `gemini-3.5-flash-lite`, then `gemini-3.8-flash` for eligible provider failures |
| Bulk marks score OCR | `gemini-3.5-flash-lite` from the sticker OCR model list, under its separate provider approval gate |
| Quiz generation | `gemini-3-flash-preview`, with `gemini-2.5-flash` fallback. Verify current primary availability on an authorized account. |
| Receipt OCR | `gemini-2.5-flash` |

Google says requests to `gemini-2.5-flash` will automatically route to `gemini-3.5-flash-lite` starting 1 December 2026. Treat receipt OCR and the quiz fallback as a near-term compatibility review under the existing AI track. Verify request options, response schemas, cache interpretation and billing with synthetic or approved fixtures before any separately approved model change. [Gemini deprecation schedule](https://ai.google.dev/gemini-api/docs/deprecations) · [Official Python SDK](https://ai.google.dev/gemini-api/docs/libraries)

Keep [handwriting](../../research/handwriting/README.md), [retrieval](../../research/retrieval/README.md) and [Copilot](../../research/copilot/core.py) artifacts versioned with dataset consent/provenance, model identifiers and checksums. Train or evaluate with synthetic or explicitly authorized data. Keep offline inference and experiments independent of production records. Existing AI work can continue in its approved fixture and research lanes with coordinated API/schema ownership. Future question bank, adapted learning, teacher-assisted evaluation and forecasting need their own approvals and measurement plans.
