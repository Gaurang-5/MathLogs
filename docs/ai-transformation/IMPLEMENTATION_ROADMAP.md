# Implementation roadmap

## Backend migration dependency

The Python backend migration starts with its independent foundation and reaches educational AI in M7. Existing synthetic implementations and approved research can continue on their current paths. Preserve phase fixtures and feature gates, and coordinate any shared schema or API change through its migration owner. The release sequence below requires its existing staging, content rights, access, retrieval and review evidence. [Migration roadmap](../migration/MIGRATION_ROADMAP.md) · [AI migration plan](../migration/AI_MODULE_MIGRATION_PLAN.md)

## First commercial release

Release together to an approved adult cohort: teacher-reviewed bulk marks from a fixed template, an institute-owned content library with PDFs/notes and past-quiz imports, official playback of institute video links, and a read-only Student Copilot that finds approved resources and practice. Verified teacher annotations or independent transcripts support optional timestamp results. Cited generation is enabled only after its evaluation and provider-audience gate; search, evidence cards and practice retrieval can ship without it. Recruit at least two pilot institutes where workflows permit, with one board/grade/subject initially. Validate repeated use and paid pilot interest. Keep QR/manual and existing quiz functionality available.

Bulk marks precedes QR-free individual recognition. The fixed template turns repeated exams into reviewable batches, separates identity from numeric reading and makes retries easier to audit. It is also limited to teachers willing to adopt a template. Validate it against their CSV, existing QR and manual workflows. Individual recognition is valuable where no sticker or planned register is available, but name ambiguity, photo quality and score positioning increase review and error risk. Promote it as an opt-in after an independent test and matched-time comparison.

## Commercial delivery sequence

| Proposed stage | Scope | Release condition |
| --- | --- | --- |
| 3A. Prerequisites and fixture/staging baseline | Preserve local work, review and stage Phase 0.5, remediate or isolate adjacent exam authorization, approve provider compatibility and fixture authority. Establish feature flags, test jobs, validation and deletion gates. | Signed owner scope, reproducible security and provider contract checks. Test the imminent 2.5 fallback path before 1 December 2026 if an approved account and time allow. |
| 3B. Foundation + teacher automation | Lease queue, private operational assets, audit and CAS marks. Ship a supervised fixed template with partial retry in staging, keep an existing alternative. Establish content and batch/curriculum ownership. | Teacher time target and reviewed correctness, mark replay/tenant tests, proposed budgets and data policy satisfied. |
| 3C. Content, video and Student Copilot | Approved content/library, batch contexts, teacher-authored/exact mappings, official player, verified evidence-only student search and optional gated synthesis. Independently sourced clean transcripts can add verified timing. | End-to-end fixture checks and evidence recall/citation scope pass. Disconnected, stale or invalid playback remains safe. This completes the first commercial release with 3B. |
| 4. Assessment and optional QR-free pilot | Add approved bank assembly and reuse editing/generator. Pilot individual handwriting and optional trained name ranker under documented metrics. | Blueprint and gold-answer criteria pass; QR-free precision, coverage and measured review cost meet the agreed thresholds. |
| 5. Learning evidence and adaptive recommendations | Descriptive concept evidence, curated recommendation rules and controlled BKT/IRT baselines only if enough versioned responses exist. | Temporal/learner-disjoint validation, reported uncertainty and educational outcome measurement. |
| 6. Answer review and wider capabilities | Narrow rubric pilot, optional generalized authorized sources and calibrated suggestions. Validate new learners/provider terms before audience expansion. | Teacher agreement, bounded symbolic checks, strong access control and no automatic marks. |
| Independent finance track | Reconciled aggregate fee/enrollment reporting using current ledger. Add forecasts after rolling-origin evaluation against naive/seasonal and due-schedule scenarios. | Reconciled control totals and qualified incremental error gains. No individual payment scoring or autonomous follow-ups. |

As a planning estimate after approval and staging access, allow **1–2 weeks for 3A**, **2–3 weeks for 3B**, and **3–4 weeks for 3C** for one engineering stream. Content inventory and authorization work can overlap the marks pilot, and earlier validated milestones can go to staging independently. Institute recruitment, data rights and stakeholder review are external dependencies. These ranges are planning assumptions. The owner reviews each milestone before enabling external traffic, creating migrations or spending provider quota.

## Separate ML timeline

1. Freeze a synthetic and consented adult-writer dataset protocol, directional OCR baselines and a retrieval gold set. Build CPU/MPS evaluation scripts only when this research work is authorized.
2. Benchmark pretrained PaddleOCR, TrOCR, cropped Gemini and deterministic roster rules while product work proceeds. Research template and diverse-page segmentation separately. Gather actual latency, review burden and accepted error calibration.
3. Fine-tune only the components whose held-out errors and customer value justify the cost. Start with names or entity extraction where data is available, compare E5/BGE/reranking for multilingual retrieval and stage independent timestamp retrieval. Promote only after licensing and product gates pass.
4. Evaluate simple and advanced knowledge tracing in separate experiments after the event corpus reaches the adequacy gates. Compare adaptive rules against a guarded policy under a measured learning design. Publish reproducible results using permitted datasets and model cards. [Research plan](ML_RESEARCH_PLAN.md)

Research can begin with a **one- to two-week synthetic-fixture and pretrained-model comparison** after approval. Fine-tuning starts only after its data and benchmark gates. Student knowledge tracing and adaptive outcome studies depend on months of qualifying longitudinal collection if the current corpus is insufficient. Their timelines do not gate the first release.

## Exact prerequisites for Phase 3

| Before | Required evidence |
| --- | --- |
| Starting implementation | Owner approval for Phase 2 decisions, scope for 3A–3C and adult pilot, a preserved worktree or reviewed branch boundary, named staging environment isolated from production, and a reviewed inventory of legacy affected routes. |
| Real marks or personal images | Reviewed Phase 0.5 release evidence in staging, ownerless and adjacent exam read/report/update/delete/notification checks, staging ownership/replay/retention evidence, approved fixture/test cohort terms, confirmed crop policy and separate, disabled-by-default research path. |
| Any provider model/config change | Approved provider account/service terms and spend cap, current attempted model and SDK/config snapshot, fixture compatibility and model quality evidence after safe transition testing, fallback and kill switch proven. Do not rely on the 2.5 alias for rollback after 1 December 2026. |
| Student-facing content and video | Named pilot institute and permitted adult student sessions, authorized documents/notes/mappings and channel auth/attestation, tested expiry/revocation and no derived API-data indexing, evidence-only fallback and verified answer-key embargo. |
| Applying proposed migrations | Approved staging and backup/rollback plan, PostgreSQL/Prisma compatibility, expansion-only migration review and mapping dry run using fixtures. Verify hosted pgvector availability before the vector migration; launch exact and FTS search if this is unavailable. |

Use the acceptance criteria to decide which flags may be enabled. Unsupported or unprofitable routes remain manual or are deferred. [Acceptance](ACCEPTANCE_CRITERIA.md)
