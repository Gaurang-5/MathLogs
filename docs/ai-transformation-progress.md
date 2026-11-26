# MathLogs AI transformation progress

## Repository baseline

Verified on 25 November 2026 against the local `codex/expo-app` worktree at `a86a36b`, including existing local scan changes. The audit covered the Express API, Prisma/PostgreSQL schema, web client and relevant Expo code. Production usage, data volume, historical coverage, and deployment configuration remain unverified.

| Capability | Evidence in the current worktree |
| --- | --- |
| Student profiles and enrollments | `Student` and `Enrollment` are separate persisted records. The API exposes student profiles, enrollment creation and enrollment termination. [Schema](../server/prisma/schema.prisma#L346) · [API routes](../server/src/routes/api.ts#L296) |
| Exams, marks and results | `Test` and `Mark` persist exam details and student scores. The API supports mark writes, results notifications and report downloads. [Schema](../server/prisma/schema.prisma#L580) · [API routes](../server/src/routes/api.ts#L340) |
| QR sticker scanning | Web and Expo code use a QR lookup for student identity and Gemini OCR for handwritten scores. The web flow supports manual fallback and score confirmation before saving. [Web flow](../client/src/pages/ScanMarks.tsx#L214) · [Expo capture service](../mobile/services/stickerCapture.ts#L51) · [OCR route](../server/src/routes/api.ts#L195) |
| Question bank and online quizzes | The web question-bank picker imports questions from the teacher's previous quizzes. Questions are stored under their quizzes. Students can start, autosave and submit quizzes. [Question picker](../client/src/components/ManualQuizModal.tsx#L225) · [Schema](../server/prisma/schema.prisma#L1295) · [Student quiz routes](../server/src/routes/studentPortalRoutes.ts#L18) |
| Student-wise quiz responses | `QuizSubmission` ties attempts to students. `QuizAnswer` records the selected option, correctness and points for each question on submission. [Schema](../server/prisma/schema.prisma#L1347) · [Submission handler](../server/src/controllers/studentPortalController.ts#L1393) |
| Uploaded educational materials and AI quiz generation | The teacher API accepts PDF, image and text references in memory and sends them inline to Gemini for generation. A reusable educational document library was not found. [Upload handler](../server/src/routes/api.ts#L103) · [Generation handler](../server/src/controllers/testController.ts#L638) · [Provider integration](../server/src/utils/ai/test-generator.ts#L60) |
| Fees and payments | Current-due installment and month-coverage workflows have distinct persisted payment records and authenticated API routes. [Month-coverage schema](../server/prisma/schema.prisma#L413) · [Installment schema](../server/prisma/schema.prisma#L618) · [API routes](../server/src/routes/api.ts#L368) |
| Attendance | Excluded as a required input. The current schema and runtime omit the subsystem, and the repository includes a removal migration and static regression checks. [Migration](../server/prisma/migrations/20260827090000_remove_attendance_subsystem/migration.sql) · [Checks](../server/tests/attendanceRemovalStatic.test.ts) |

## Module starting points

These are observations about the code, independent of phase order or implementation approval.

| Module | What the audit established |
| --- | --- |
| Smart Scan | Existing score OCR, roster lookup and teacher review. Handwritten student-name recognition was not found. |
| Bulk handwritten marks digitization | Existing mark write takes one student and test per request. A multi-row handwritten import was not found. |
| Video Intelligence | Institute-owned YouTube lecture retrieval was not found. |
| Content Intelligence | Past-quiz questions and temporary generation references exist. A document index, question classification and semantic retrieval were not found. |
| Assessment Intelligence | AI generation and question variants exist. Constraint-based exam assembly was not found. |
| Student Intelligence | Quiz responses provide item-level observations. A concept mastery model was not found. |
| Adaptive Learning | Personalized practice and recommendation workflows were not found. |
| Answer Intelligence | The audited quiz grading compares selected options against an answer key. Rubric-based handwritten evaluation was not found. |
| AI Copilot | Existing AI features are task-specific. A unified assistant was not found. |
| Business Intelligence | Existing fee and dashboard summaries provide a starting point. Forecasting was not found. |

## Verification

- Server: 15 targeted tests passed for enrollment lifecycle, attendance removal, sticker layout and QR encoding, and mocked OCR behavior.
- Web: 36 targeted tests passed across the scan capture flow, OCR client and QR worker.
- Verification used local code and test fixtures. Provider performance, production data distributions and operating costs were not measured. No models were trained.

## Phase log

### Phase 0.5 — Security Foundation

Implemented and verified locally on 25 November 2026. Phase review is pending.

**Marks.** The write service rechecks the caller's institute membership against the database. It requires both the test and student to belong to that institute and keeps the test owner's authority, including for institute admins. An ownerless test still needs an explicit institute. A new mark requires an active enrollment in a linked test batch. A test with no linked batches falls back to its stored class, or to an otherwise accessible enrollment when there is no class. Teachers can use their own or unassigned batches. Institute admins can use eligible batches across their institute for tests they can access, consistent with batch management. An existing mark for the same scoped test and student can be corrected after the enrollment ends or changes. The mark and its audit entry are written in one serializable transaction. Offline receipts are bound to the initiating account and support-session context. The mark target is authorized again before a receipt can be replayed. [Mark service](../server/src/services/markWriteService.ts) · [Receipt middleware](../server/src/middleware/teacherMutationIdempotency.ts) · [Marks roster](../server/src/controllers/testController.ts#L338)

**Quiz jobs.** An authenticated creator's account and institute own each job. A job started in a support session also requires that session. For an authenticated caller, unavailable, expired and unauthorized IDs all return the same 404. Status responses carry `Cache-Control: no-store`. Pending jobs expire after 15 minutes. Finished jobs expire five minutes after completion or failure, regardless of polling. A late result cannot restore an expired job. The store remains process-local, which means a restart or a request reaching a different process can make a job unavailable. A shared job store would address that limitation but would add storage and operational work outside this phase. [Job store](../server/src/services/quizGenerationJobs.ts) · [Status handler](../server/src/controllers/testController.ts#L630)

#### Sticker OCR data flow

| Stage | Verified code behavior |
| --- | --- |
| Photo submitted | Web sends the full camera frame or original phone photo. Expo sends its original camera file. The API accepts these bytes without cropping, redaction or a sticker-only check. A full answer sheet and surrounding content can reach Gemini whenever visible in the frame. The repository does not establish how often that occurs. [Web capture](../client/src/utils/ocr.ts#L12) · [Expo capture](../mobile/services/stickerCapture.ts#L34) · [OCR route](../server/src/routes/api.ts#L195) |
| Provider request | On a cache miss, the active API sends the original photo inline with a score-only prompt. The fallback model can receive the same photo after a provider failure. Student identity is looked up separately using the QR code. The request to Gemini has no separate student, teacher or institute identity field. The pixels can contain the student's printed name, a QR code that encodes their human-readable MathLogs ID, the score, and other visible schoolwork or identifiers. The prompt asks Gemini to ignore those identifiers. [OCR payload](../server/src/utils/ocr.ts#L108) · [Sticker layout](../server/src/controllers/stickerController.ts#L91) |
| Operational cache | The OCR route handles the photo in memory. The PostgreSQL cache stores an institute-namespaced image digest and normalized successful OCR output, without storing the photo. Reads expire after 60 seconds and the scheduled purge runs every five minutes. [Cache](../server/src/routes/api.ts#L141) · [Cache namespace](../server/src/routes/api.ts#L223) |
| Optional research storage | Collection requires `STICKER_RESEARCH_COLLECTION_ENABLED=true`, the institute's exact ID in `STICKER_RESEARCH_ALLOWED_INSTITUTE_IDS`, a nonblank `STICKER_RESEARCH_CONSENT_REFERENCE`, and a valid retention period. The default is off with a 30-day retention period if explicitly enabled without a period override. The gate excludes support sessions and checks permissions before storage. Ordinary OCR retains its existing authentication and scan entitlement checks. [Research settings](../server/src/services/stickerResearchService.ts#L6) · [Example configuration](../server/.env.example#L80) · [Entitlements](../server/src/middleware/auth.ts#L69) |
| Optional research metadata | If approval settings permit collection, the path stores the original image in the configured R2 bucket and writes a database index with institute and teacher identifiers, source, image digest and OCR output. A confirmed mark can link the record to the student's internal ID, human-readable ID, name, exam, batch and corrected score. Outcome changes require the initiating teacher and institute, and the capture must be open and unexpired. Test storage uses a local file path, and development can fall back to it when R2 fails. [Capture and outcomes](../server/src/services/stickerResearchService.ts#L30) · [Storage](../server/src/utils/stickerResearchStorage.ts) |
| Research deletion | The daily sweep runs even when new capture is disabled. It deletes each expired object before removing its index row. A failed deletion keeps the row available for a later retry. The code uses a configured consent reference as an approval record. It does not check individual student consent or implement a self-service withdrawal and deletion flow. [Cleanup](../server/src/services/stickerResearchService.ts#L124) |

#### Verification and limits

- **Acceptance checks passed locally.** The regression tests cover tenant and ownership boundaries, roster eligibility, legitimate historical corrections, receipt replay, quiz-job owner isolation and expiry, default-off research settings, and expired research cleanup. The targeted server run passed 58 tests across 11 files. The server TypeScript check with `tsc --noEmit` passed. Tests ran with Node 26.13.1 in a network-denied scratch copy using synthetic data, mocked dependencies and no production configuration. The full database-backed suite was outside this verification. No ML experiments or live provider requests ran.
- **Run locally.** From `server/` with dependencies installed, use `npm run build` or `./node_modules/.bin/tsc --noEmit`. For the focused security tests, use `JWT_SECRET=phase05-fixture-only NODE_ENV=test GEMINI_API_KEY=fixture-key ./node_modules/.bin/tsx --test tests/markWriteSecurity.test.ts tests/quizGenerationJobSecurity.test.ts tests/stickerResearch.test.ts` in a disposable checkout with no production `.env`. This phase adds no migration or service.
- **Operating costs.** Marks now include a membership check and an audit insert in the write transaction. OCR cache entries are scoped per institute, which can cause a one-time cold-cache effect and reduces cache sharing. Quiz jobs have bounded retention in the existing process. No additional provider, storage service or recurring subscription was introduced. Cost and latency changes were not measured.
- **Remaining security and privacy work.** Ordinary OCR still transmits whole photos. Before expanding its use, verify Gemini account-level retention and data-use terms, what images users typically capture, and whether a cropped or redacted input maintains accuracy. The production research flag, allowlist, approved consent scope, R2 access and lifecycle, existing capture volume, and backup deletion were not checked. Separate exam detail, report and mutation endpoints were outside the marks-write and eligible-roster authorization change. Legacy tests or student rows missing an institute assignment are refused by the writer and need reconciliation if present.
- **Files changed.** `server/.env.example`, `server/src/controllers/stickerResearchController.ts`, `server/src/controllers/testController.ts`, `server/src/middleware/teacherMutationIdempotency.ts`, `server/src/routes/api.ts`, `server/src/services/markWriteService.ts`, `server/src/services/quizGenerationJobs.ts`, `server/src/services/stickerResearchService.ts`, `server/src/utils/stickerResearchStorage.ts`, `server/tests/helpers/mockPrismaDelegate.ts`, `server/tests/markWriteSecurity.test.ts`, `server/tests/quizGenerationJobSecurity.test.ts`, `server/tests/stickerResearch.test.ts`, and this tracker.
- **Suggested commit.** `fix: enforce marks and quiz job authorization and guard OCR research capture`

### Phase 1 — AI Technology Research and Reuse Assessment

Completed on 25 November 2026. [Research report](../MATHLOGS_AI_RESEARCH_REPORT.md)

- **Deliverables.** The report compares architectures, products, code and checkpoint licenses, datasets, paper results, costs and decision gates for all ten modules. It proposes supervised template-based marks digitization and an institute-owned content library as the first product workflows. The report and this tracker are the phase's changed files.
- **Architecture recommendation.** Extend the existing Node and PostgreSQL application. Add a Python worker for a specific workload only when benchmarks, data locality, or isolation requirements justify it. Use authorized teacher-provided materials for semantic lecture search while API-derived transcript use awaits written clearance.
- **Verified provider finding.** The configured quiz fallback, Gemini 2.5 Flash, is scheduled to route to Gemini 3.5 Flash-Lite from 1 December 2026. Test the model contract and cost impact in the next approved phase. [Google deprecation notice](https://aistudio.google.com/docs/deprecations#gemini-2.5-flash-models)
- **Data and privacy.** The owner confirmed that current students are over 18. The research assumes an adult-cohort pilot and accounts for accessible app surfaces, institute isolation, full-image exposure, provider processing terms, research consent and authorized content. Historical data coverage and production settings remain unverified.
- **Verification and costs.** Reviewed primary papers, package and checkpoint metadata, official model and platform policies, and public prices. Checked the Markdown and planning-scenario arithmetic. No install is needed to read the report. Product tests, live calls, benchmark runs, model training and deployment were outside Phase 1. Cost estimates are scenarios using published rates and stated token assumptions.
- **Acceptance and remaining work.** The 16 requested report sections and all module decisions are included. Review the MVP and evaluation protocol before implementation. Confirm provider configuration, customer pilot access, artifact rights and Phase 0.5 deployment status when authorized.
- **Suggested commit.** `docs: assess MathLogs AI technology, licensing and implementation options`

### Phase 2 — Final architecture and implementation strategy

Completed on 25 November 2026. [Executive architecture](../MATHLOGS_AI_ARCHITECTURE.md)

- **Deliverables.** The executive document includes the system, data and workflow diagrams. The 13 supporting designs cover [application architecture](ai-transformation/FINAL_ARCHITECTURE.md), [database](ai-transformation/DATABASE_DESIGN.md), [APIs](ai-transformation/API_CONTRACTS.md), [security](ai-transformation/SECURITY_ARCHITECTURE.md), [library](ai-transformation/CONTENT_LIBRARY_DESIGN.md), [video](ai-transformation/VIDEO_INTELLIGENCE_DESIGN.md), [Smart Scan](ai-transformation/SMART_SCAN_DESIGN.md), [Copilot](ai-transformation/COPILOT_DESIGN.md), [ML research](ai-transformation/ML_RESEARCH_PLAN.md), [model evaluation](ai-transformation/MODEL_EVALUATION_PLAN.md), [costs](ai-transformation/COST_MODEL.md), [implementation roadmap](ai-transformation/IMPLEMENTATION_ROADMAP.md) and [acceptance criteria](ai-transformation/ACCEPTANCE_CRITERIA.md).
- **Architecture decision.** Extend the modular TypeScript/PostgreSQL application with authorized content and durable leased jobs. Launch teacher-reviewed template-based bulk marks, an institute library, official video playback and a read-only Student Copilot in the first commercial release. QR-free individual recognition and custom Python model work have independent promotion gates.
- **Prerequisites.** The four Phase 0.5 security controls are present in the current worktree. Several adjacent routes still lack explicit institute scope for tests with a null owner. Expanded marks work requires a scoped fix or containment and staged verification. Ordinary OCR crop policy, production settings, account contract and current deployment remain unverified.
- **Verification.** All 58 targeted server tests passed using synthetic fixtures in a source-matched, network-denied scratch copy. Verified Google's 1 December Gemini fallback transition and current public compatibility/pricing guidance. No live model measurements or migrations ran in Phase 2. The Markdown is directly readable and cost scenarios are estimates. [Model evaluation](ai-transformation/MODEL_EVALUATION_PLAN.md)
- **Phase review.** Review the first-release scope, security and provider decisions, and the exact Phase 3 prerequisites before implementation. The owner confirmed the current student cohort is over 18. Eligibility for future audiences, content rights and YouTube API-derived transcript use remain separate launch decisions. [Phase 3 prerequisites](ai-transformation/IMPLEMENTATION_ROADMAP.md#exact-prerequisites-for-phase-3)
- **Suggested commit.** `docs: define MathLogs Intelligence architecture and release gates`

### Phase 2.5 — Implementation readiness

Local work completed on 25 November 2026 on the existing `codex/expo-app` worktree. **CONDITIONAL GO for Phase 3A local work with synthetic fixtures after phase review.** Staging acceptance and live provider approval remain open. [Readiness report and staging runbook](ai-transformation/PHASE_2_5_READINESS.md)

- **Authorization.** Verified the Phase 0.5 mark writer and replay checks. Scoped adjacent manual exam and quiz result routes to the institute. Kept ownerless same-institute access where it already existed, preserved teacher ownership and institute-admin batch permissions, and kept historical marks correctable. Quiz analytics authorize before auto-grading. Generation jobs now recheck current institute membership before returning private status or results.
- **Provider.** Confirmed the 1 December 2026 alias transition from Gemini 2.5 Flash to 3.5 Flash-Lite in Google’s official documentation. Added synthetic request capture and a staging-only live runner. The application still uses its existing model IDs and fallback configuration. [Google deprecations](https://aistudio.google.com/docs/deprecations#gemini-2.5-flash-models)
- **Verification.** 72 focused tests and 11 supplemental tests passed with the network denied, and the server and new evaluation files passed type checking. One supplemental HTTP test required a loopback listener and was excluded. The offline runner produced 24 model/fixture combinations. No live requests, PostgreSQL staging smoke tests, ML training, production data changes or deployment took place.
- **Data and cost.** Product OCR still sends the complete submitted image to Gemini. Research capture is off in the sample configuration, still requires separate institutional approval and now checks current membership before storage. Collection approval does not grant permission to train models. The report records provider retention and production configuration as unverified. No new recurring infrastructure or observed provider charges.
- **Remaining gates.** Identify the isolated staging deployment, database and Gemini project. Run tenant, expiry, cleanup and provider fixtures there. Record live compatibility, latency, usage and the approved migration decision before using real data or changing production settings. [Acceptance criteria](ai-transformation/ACCEPTANCE_CRITERIA.md)
- **Suggested commit.** `fix: harden exam access and add Gemini readiness checks`

### Phase 3A — Bulk marks intelligence

Local implementation and controlled evaluation completed on 25 November 2026. Release remains gated on approved staging, live score-provider verification, retention evidence and teacher timing. [Phase report and rollout instructions](ai-transformation/PHASE_3A_BULK_MARKS.md)

- **Implemented.** Feature-flagged web review from existing exams with a printable ten-row A4 register, photo alignment, local name crops, a separate score-only Gemini adapter, roster suggestions, and explicit confirmation. Existing QR and manual flows remain available. Expo was deferred and has an integration plan in the report.
- **Write safety.** The existing writer and audit service now also support independent bulk row transactions. Fresh institute scope, historical eligibility, overwrite approval, signed review snapshots, PostgreSQL row versions and durable receipts protect retries and stale changes. The feature uses existing PostgreSQL tables with no migration.
- **Verification.** 62 targeted server checks, eight isolated PostgreSQL checks and 40 web tests passed. Server type checking and the feature-enabled Vite build passed. The full web type check has existing errors outside the bulk feature.
- **Experiment.** Six rendered fictional registers yielded 22/26 detected occupied rows and 11/19 correct student-score pairs before review with local Apple Vision. Eight of 19 needed correction or manual selection. A blurred register failed the quality gate. No provider call, human review-time measurement, production data collection or deployment occurred. [Benchmark results](ai-transformation/evidence/bulk-register-vision-synthetic-2026-11-25.json)
- **Remaining gates.** Test the authenticated endpoints and score-only processing on an identified isolated staging deployment, verify provider terms and token costs, and run the paired teacher timing study against QR/manual entry before any real-data rollout.
- **Suggested commit.** `feat: add teacher-reviewed bulk marks import`

### Phase 3B — Handwriting recognition research

Offline evaluation completed on 25 November 2026. **Decision D — keep the custom recognition stack in research.** PaddleOCR is the first local candidate for a later supervised comparison. No integration or release was started. [Research report](../research/handwriting/REPORT.md)

- **Workspace and data.** Added a locked Python workspace with PyTorch, CPU/MPS inference, reproducible generation and evaluation, and eight licensed synthetic font groups. The 776 crops and 16 derived academic layouts use fictional data. The dataset is font-disjoint and has no authorized human writer samples. [Workspace](../research/handwriting/README.md) · [Data card](../research/handwriting/cards/DATASET.md)
- **Experiments.** Evaluated unchanged TrOCR and PaddleOCR, a segmented glyph baseline and a small numerical CTC model. On held-out synthetic crops, PaddleOCR with the preprocessing chain reached 20/24 exact normalized names and 33/45 exact valid scores before constraints. Its roster reranker recovered 15/15 present cases at top three, but accepted 3/6 absent identities. Numerical constraints admitted 2/3 invalid inputs. Pretrained adaptation was deferred pending rights-cleared writer data.
- **Verification and cost.** Eight tests passed. A fresh PaddleOCR process reproduced metrics for raw, crop and chained preprocessing. Both synthetic training checkpoints passed checksum verification. The M3 Pro ran all experiments locally, with $0 hosted OCR spend. No Gemini request or teacher timing study ran.
- **Remaining work.** Approve writer collection, seal real writer-disjoint splits, run equivalent provider and human-review comparisons, and resolve model provenance for any product use. Keep QR/manual workflows and teacher confirmation as the operational baseline.
- **Suggested commit.** `research: benchmark offline handwriting recognition for MathLogs`

### Phase 4A — Educational content library

Implemented and locally verified on 25 November 2026. **CONDITIONAL GO for Phase 4B synthetic prototype work after phase review.** No production release or live connector work has started. [Phase report](ai-transformation/PHASE_4A_CONTENT_LIBRARY.md)

- **Completed.** Added syllabus contexts, revisioned resources with provenance and audience, private storage, bounded digital document processing, page-linked PostgreSQL lexical search, a teacher management interface and scoped student access. YouTube channel, playlist and video relationships support a future connector. Teacher-supplied text stays distinct from future API-derived metadata.
- **Authorization and retention.** Student claims require a full portal session and current enrollment. Draft isolation, scoped batch grants, source permissions, version checks and access revocation apply on the server. Quiz references remain teacher-only. Expired resources and failed object deletions are handled by the retention sweep. Existing bulk marks and Phase 2.5 release gates remain separate.
- **Verification.** The full migration chain applied on fresh PostgreSQL 16. All 52 targeted server checks and 23 web tests passed. Server type checking and a feature-enabled Vite build passed. The full web type check has existing errors outside this feature. Five synthetic query cases repeated five times produced 25/25 correct top-one results. Local search measured 1.50 ms median and 2.42 ms P95. One PDF processing and storage fixture measured 533.43 ms and 1,307 original bytes. [Evidence](ai-transformation/evidence/phase-4a-local-2026-11-25.json)
- **Remaining gates.** Verify isolated staging and R2 permissions, parser containment, real corpus search quality, distributed retention and YouTube policy before any live connector or real-data rollout. No provider, live user or R2 performance claim was made. Expo library UI remains deferred.
- **Suggested commit.** `feat: add institute-owned educational content library`

### Phase 4B — YouTube channel integration

Implemented and locally verified on 25 November 2026. **GO for Phase 4C with synthetic and authorized teacher-provided content after phase review. NO-GO for live YouTube integration.** [Phase report](ai-transformation/PHASE_4B_YOUTUBE_INTEGRATION.md).

- Institute administrators can register, attest to permission, synchronize and disconnect fictional channels. Teachers can browse display-only metadata and curate drafts. Students see published resources within their current enrollment and batch grants. Title, playlist and curriculum search uses independently supplied fields.
- PostgreSQL jobs record ownership, quota, checkpoints, retries and audit events. Disconnect, revocation and expiry remove provider data. The prepared official adapter has no runtime transport. The player component is ready for validation with approved inputs. The application serves a local preview for fixtures and withholds live playback permission.
- The 38-migration chain, 12 connector checks, 76 selected existing server checks, 46 targeted web tests and a feature-enabled build passed locally. Search matched 16 distinct expected result sets, including all 11 exercise cases. The run recorded 65 simulated quota units and zero live YouTube requests. [Benchmark evidence](ai-transformation/evidence/phase-4b-local-results.json).
- Live approval needs isolated staging, private R2 verification, connector policy and channel authorization. Real transport, revocation integration and playback validation remain open. [Policy](ai-transformation/YOUTUBE_CONNECTOR_POLICY.md), [validation plan](ai-transformation/YOUTUBE_LIVE_VALIDATION_PLAN.md).
- Suggested commit `feat: add fixture-gated YouTube channel integration`.

### Phase 4C — Multilingual educational retrieval

Implemented and evaluated locally on 25 November 2026. **Decision A. Retain existing lexical and structured search. Conditional GO for synthetic, evidence-only Phase 4D development after review. NO-GO for production semantic retrieval and live YouTube integration.** [Phase report](ai-transformation/PHASE_4C_INTELLIGENT_RETRIEVAL.md).

- Added an allowlisted student question search using authorized PostgreSQL evidence, explicit edition and exercise constraints, related-only and ambiguity states, page citations and teacher-checked cues. Existing keyword search remains available.
- Evaluated 240 held-out queries from 24 synthetic lesson families. The integrated service had 76.34% recall@5, 48/48 exact exercise and question matches, 24/24 checked timestamp hits and 47/48 correct no-match rejections. All three language slices missed the 85% recall target. The best raw hybrid gained 1.34 recall points over offline BM25 and accepted all 48 negatives. Neither rejection nor reranking justified neural deployment. [Evidence](ai-transformation/evidence/phase-4c-local-results.json).
- All 96 targeted server checks, 47 targeted web tests and five Python tests passed. The feature-enabled build passed. The full web type check returned the same 135 existing diagnostics as Phase 4B. Zero disclosures or fabricated timestamps were observed in the final fixture checks. Production, live YouTube, external inference and private R2 were outside the measured run.
- Promotion requires independently labelled, authorized educational sources and queries, better multilingual recall and abstention, and isolated deployment verification. Keep the Phase 4B live connector gates. [Deployment decision](ai-transformation/RETRIEVAL_DEPLOYMENT_DECISION.md).
- Suggested commit `feat: add gated multilingual educational retrieval`.

## Phase 4D Student Copilot V1 · 25 November 2026

Implemented and evaluated locally. The evidence-only Copilot uses an isolated Python intent planner and existing student-authorized lexical retrieval. All 108 authored interaction scenarios completed as expected. Across 240 Phase 4C queries the Copilot matched direct retrieval on status and ordered top-five citations. Recall@5 was 76.93% with stable fixture tie ordering. One of 48 unanswerable requests returned a resource. No production or staging rollout took place.

Authorized synthetic staging and separately reviewed Phase 5 synthetic development have a CONDITIONAL GO. Generative tutoring, production semantic retrieval and live YouTube remain NO-GO. [Phase report and file inventory](ai-transformation/PHASE_4D_STUDENT_COPILOT.md) · [Evaluation and limitations](ai-transformation/COPILOT_EVALUATION_REPORT.md).

## Backend migration M0

On 25 November 2026, the local audit documented the Python-first target, the verified replayed schema, route and job ownership, and compatibility gates. Bulk marks, library, fixture YouTube, retrieval and evidence-only Copilot passed their isolated PostgreSQL suites in this audit. Existing AI phase release decisions remain in force. The Python foundation is the next migration phase after owner approval. [Migration progress](migration/PROGRESS.md) · [AI migration plan](migration/AI_MODULE_MIGRATION_PLAN.md)

## Phase 5 question intelligence · 26 November 2026

Synthetic implementation and initial evaluation completed. The 420-question benchmark and ten-question teacher review/practice preview are local. Automated educational metadata and production deployment remain NO-GO. Visual validation and new-control interaction tests remain pending. See [Phase 5 report](ai-transformation/PHASE_5_QUESTION_INTELLIGENCE.md) for decisions, files, results and limitations.
