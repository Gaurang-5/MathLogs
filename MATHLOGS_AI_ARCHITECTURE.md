# MathLogs Intelligence architecture

Phase 2 design · 25 November 2026

## Backend migration update

The current intelligence implementation runs alongside Express during migration. The target backend is a Python 3.13 modular monolith using FastAPI, the existing PostgreSQL schema and the same client contracts. Move intelligence features in M7 after authorization, data and provider interfaces have passed their earlier gates. Reuse the Python evidence-only Copilot planner where parity allows in-process execution. C++20 is reserved for benchmarked intelligence kernels. Decisions D and A and the restrictions on live video, semantic retrieval and generative tutoring still govern release. [Target architecture](docs/migration/TARGET_ARCHITECTURE.md) · [AI migration plan](docs/migration/AI_MODULE_MIGRATION_PLAN.md)

## Phase 2 decision

Extend the existing Node.js, Express, TypeScript, React, Expo and PostgreSQL/Prisma application. Keep ownership, access policy, marks, quiz publication and billing in MathLogs. Use PostgreSQL and private object storage for content and durable jobs. Start with exact curriculum IDs, lexical retrieval and teacher review. Introduce optional local models, embeddings and a separate worker only when the workload benefits from them. [Phase 1 research](MATHLOGS_AI_RESEARCH_REPORT.md) · [Detailed architecture](docs/ai-transformation/FINAL_ARCHITECTURE.md)

**First commercial release:** fixed-template bulk marks with teacher review and safe partial commits, a licensed institute library, official playback of institute videos with teacher-authored mappings, and a read-only Student Copilot for approved notes, videos and practice. Begin with evidence cards and direct excerpts. Activate synthesized answers only after authorization and answer-quality gates. Use verified timestamps only for teacher annotations or independently licensed material that supports them.

The owner confirmed that current students are over 18. The first rollout assumes a controlled, authenticated adult cohort. Future audiences require their own policy and provider checks. Continue existing QR/manual marks entry and the quiz editor throughout the rollout. Keep research retention separate from production operations, and exclude attendance from the model and product inputs. [Security architecture](docs/ai-transformation/SECURITY_ARCHITECTURE.md)

## System boundaries

```mermaid
flowchart LR
    T["Teacher web and Expo"] --> API["Express APIs"]
    S["Authenticated student web or app"] --> API
    API --> AUTH["Tenant, role and content authorization"]
    AUTH --> MARKS["Scan review and mark service"]
    AUTH --> CAT["Library, Assessment and Video"]
    AUTH --> CO["Read-only Student Copilot"]
    CO --> CAT
    MARKS --> PG[("PostgreSQL and Prisma")]
    CAT --> PG
    CAT --> R2[("Private R2 assets")]
    API --> JOB["Durable PostgreSQL lease queue"]
    JOB --> WRK["Bounded TypeScript worker"]
    WRK --> PG
    WRK --> R2
    WRK --> MOD["Versioned provider adapter"]
    MOD --> GEM["Approved Gemini capabilities"]
    WRK --> YT["Official YouTube Data API"]
    S --> PLAYER["Official YouTube player"]
    RES["Offline Python experiments"] --> REG["Reviewed model card and artifact"]
    REG -. approved promotion .-> MOD
```

The application resolves the authenticated institute and role before reading a record, acquiring an asset URL, enqueueing a job or invoking a tool. Providers receive typed, minimized inputs. Teachers retain authority over consequential writes. For local experiments, use approved fixtures and model cards with no shared production credentials.

## What is verified today

| Area | Worktree status | Release implication |
| --- | --- | --- |
| Marks writer and roster | Tenant, test, student, ownership and eligibility checks are present in the Phase 0.5 working tree, including case-specific historical corrections and authorization on replay. | Verify the deployed revision and add current mark revision checks for staged overwrites. |
| Quiz jobs | Initiating account, institute and support session control owner access. State is process-local. | Keep the old API shape and introduce durable work only after testable lease and recovery behavior. |
| Research capture | Explicit enablement, institute allowlist, consent reference and bounded retention are present. Ordinary OCR can still send full frames. | Verify production policy and bucket lifecycle. Product pilot uses bounded score crops and keeps research capture disabled. |
| Adjacent exam access | Several exam reads/mutations use an ID lookup and conditional owner check, without an explicit institute filter for ownerless tests. | Block expanded marks rollout until scoped or isolated and checked in fixture-based staging. |
| Verification | All 58 targeted server regressions passed on a matching network-denied scratch copy of current server source, tests and Prisma files. | No live provider, production or database-backed authorization finding is inferred from the run. |

Google says the configured quiz fallback gemini-2.5-flash will route to gemini-3.5-flash-lite on **1 December 2026**. The current generator always sets temperature. Google's migration guidance includes retiring sampling parameters for this transition. Validate the actual parameter shape, supported SDK, response contract, fallback and teacher-scored quiz quality in authorized staging before changing configuration. Sticker score OCR already uses gemini-3.5-flash-lite with gemini-3.8-flash as its fallback. [Quiz generator](server/src/utils/ai/test-generator.ts) · [Sticker OCR](server/src/utils/ocr.ts) · [Google deprecations](https://aistudio.google.com/docs/deprecations) · [Evaluation plan](docs/ai-transformation/MODEL_EVALUATION_PLAN.md)

## Proposed schema map

```mermaid
erDiagram
    INSTITUTE ||--o{ SCAN_SESSION : owns
    TEST ||--o{ SCAN_SESSION : scopes
    SCAN_SESSION ||--o{ SCAN_SHEET : contains
    SCAN_SHEET ||--o{ SCAN_ROW : extracts
    STUDENT o|--o{ SCAN_ROW : selected_for
    MARK o|--o{ SCAN_ROW : receipt
    INSTITUTE ||--o{ LEARNING_RESOURCE : owns
    LEARNING_RESOURCE ||--o{ LEARNING_REVISION : versions
    BATCH ||--o{ LEARNING_RESOURCE_GRANT : may_read
    LEARNING_RESOURCE ||--o{ LEARNING_RESOURCE_GRANT : grants
    LEARNING_REVISION ||--o{ LEARNING_SEGMENT : segments
    LEARNING_REVISION ||--o| LEARNING_QUESTION : describes
    LEARNING_SEGMENT ||--o{ LEARNING_EMBEDDING : embeds
    LEARNING_YOUTUBE_CHANNEL ||--o{ LEARNING_YOUTUBE_VIDEO : catalogues
    LEARNING_YOUTUBE_VIDEO o|--o{ LEARNING_REVISION : playable_link
    INTELLIGENCE_JOB o|--o{ INTELLIGENCE_ATTEMPT : incurs
```

- Add intelligence jobs, attempt usage, private asset, scan session/sheet/row, curriculum, resource, publication grant, segment, question and YouTube metadata tables. Use scoped composite foreign keys for co-location. Add a mark revision guard while retaining existing student/test uniqueness and business rules.
- Keep questions that were administered, assessment outcomes, enrollments and fee/payment records canonical in existing tables. Add optional links to approved content/item versions and future events when required. Use a staged migration, flag-controlled rollout, and non-destructive rollback.
- Use PostgreSQL exact fields, FTS and optional tenant-filtered pgvector. Benchmark with the actual staging plan, schema and corpus before enabling vectors or approximate indexes. [Exact database design](docs/ai-transformation/DATABASE_DESIGN.md) · [API contracts](docs/ai-transformation/API_CONTRACTS.md)

## Teacher-reviewed marks

```mermaid
sequenceDiagram
    actor Teacher
    participant Scan as Scan API
    participant Worker as OCR worker
    participant Marks as Scoped mark service
    participant DB as PostgreSQL
    Teacher->>Scan: Select test and upload template sheet
    Scan->>DB: Authorize test and enqueue immutable sheet job
    Worker->>DB: Claim job and recheck source rights
    Worker->>Worker: Validate layout and extract crops
    Worker->>DB: Save candidate rows for review
    Scan-->>Teacher: Show names, crops, scores and conflicts
    Teacher->>Scan: Confirm reviewed row revisions
    Scan->>Marks: Recheck authority and expected mark revision
    Marks->>DB: Commit mark, row receipt and audit atomically
    Marks-->>Teacher: Return per-row results and actionable conflicts
```

Fixed registers ship first, starting with printed row identities where possible. QR-free names are evaluated as an opt-in, ranked roster-selection workflow that requires confirmation. Use writer-disjoint data and compare the current Gemini baseline, pretrained recognizers and any fine-tuned candidate at the same precision, coverage and teacher review burden. [Smart Scan design](docs/ai-transformation/SMART_SCAN_DESIGN.md)

## Student lecture and evidence lookup

```mermaid
sequenceDiagram
    actor Student
    participant API as Student Copilot API
    participant P as Permissions and syllabus
    participant R as Authorized retrieval
    participant G as Optional approved synthesis
    Student->>API: Ex 13.2 Question 5 ka solution dikhao
    API->>P: Verify session, batches and textbook edition
    P-->>API: Authorized context or allowed choices
    API->>R: Look up exact key and permitted source evidence
    R-->>API: Verified video or passage and optional cue
    opt Synthesis enabled and enough evidence
        API->>G: Send minimal passages with opaque citation IDs
        G-->>API: Candidate cited answer
    end
    API->>P: Recheck visibility, expiry and citation link
    API-->>Student: Verified evidence, context choice or abstention
```

Official YouTube APIs provide metadata and playback state. Independent teacher notes, captions and recordings provide searchable material when the institute grants that use. Keep API-derived captions and audiovisual downloads out of indexing and model inputs unless formally permitted. [Content design](docs/ai-transformation/CONTENT_LIBRARY_DESIGN.md) · [Video design](docs/ai-transformation/VIDEO_INTELLIGENCE_DESIGN.md) · [Copilot design](docs/ai-transformation/COPILOT_DESIGN.md)

## Build versus reuse

| Area | Reuse | Build next or defer |
| --- | --- | --- |
| Marks | Camera UX, QR lookup, Gemini score read, enrollment/marks authority | Build scoped crop, template review and safe commit. Pilot name OCR after gate. Defer free-form registers until data supports them. |
| Library and video | Existing question picker, R2 patterns, licensed parsing components, official player | Build content revision, grants, textbook/exercise mapping and authorized retrieval. |
| Student Copilot | Portal sessions, library search, approved question bank | Build read-only typed tools, evidence validation and grounded optional synthesis. Defer write-capable agents and broad web tools. |
| Assessment | Existing editor/generator, variants and quiz publication | Start with greedy approved-bank selection and exact constraint checking. Add CP-SAT/HiGHS only if measured feasibility or complexity warrants it. Keep teacher review, solve supported math independently and record immutable paper versions with provenance. |
| Student knowledge and adaptive | QuizSubmission, QuizAnswer, roster and class scope | Join versioned question/concept records, publish descriptive evidence first and rules-based practice. Test BKT/IRT and deep models only after data sufficiency, calibration and temporal holdouts. Add personalized notes and verified lecture cues when concept recommendations are justified. |
| Answer review | Scan crop pipeline, question revisions and marks authority | Defer to a narrow teacher rubric and bounded symbolic checks. Review partial credit and retain human approval. |
| Finance | Existing enrollment, payment and balance data | Reconcile as-of institute aggregates and compare rolling-origin baseline forecasts. Defer if history is sparse. Avoid individual payment-risk scoring and external model calls on ledgers. |

## Economics, launch and Phase 3 prerequisites

At the modeled low/medium/high volumes, hosted variable API estimates for the first-release subset are **$2.21 / $15.54 / $71.08 per month**, using stated December-era prices, hypothetical token counts and four synthesis turns per modeled conversation. Storage and staffing are separate. The absence of live cost or accuracy measurements is material to the go/no-go decision. [Cost model](docs/ai-transformation/COST_MODEL.md)

Before starting Phase 3, approve scope, preserve the existing worktree, name the staging environment and consenting pilot cohort, and review adjacent marks routes. Before a real pilot, verify the Phase 0.5 deployment in staging, complete scoped authorization/replay tests, confirm provider terms and fallback behavior, validate the data lifecycle and approve additive migration/rollback. Student release also requires rights-cleared documents and video mappings, scoped portal sessions and tested source expiry/revocation. Teacher bulk marks, evidence-only Copilot and student video are the first approved release gates. [Implementation roadmap](docs/ai-transformation/IMPLEMENTATION_ROADMAP.md) · [Acceptance criteria](docs/ai-transformation/ACCEPTANCE_CRITERIA.md)

The separate research roadmap starts with CPU/MPS benchmarks and synthetic or approved adult-writer data. It then studies roster-aware transcription, table recognition, multilingual exact/timestamp retrieval, concept extraction, knowledge tracing and adaptive recommendations where data and customer value justify it. Promote models only when a held-out gain, licensing, deployment cost, privacy, stability and rollback have been verified. [ML research plan](docs/ai-transformation/ML_RESEARCH_PLAN.md)
