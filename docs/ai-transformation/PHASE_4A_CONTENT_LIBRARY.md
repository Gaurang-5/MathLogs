# Phase 4A educational content library

**Decision — CONDITIONAL GO for Phase 4B prototype work with synthetic records after phase review.** The library is implemented and locally verified. Live YouTube synchronization and deployment remain gated on isolated staging, private storage and connector policy checks.

## Starting point

The worktree contains the Phase 2.5 exam, marks and quiz-job authorization fixes and the Phase 3A feature-flagged bulk-marks workflow. Earlier verification covered the local worktree only. The Phase 3A live Gemini, staging and teacher timing gates remain open. Phase 3B kept custom handwriting models in research. No part of 4A promotes those models or changes the existing marks, quiz generation or QR capture flows. [Phase 2.5](PHASE_2_5_READINESS.md) · [Phase 3A](PHASE_3A_BULK_MARKS.md) · [Phase 3B](../../research/handwriting/REPORT.md)

## Implemented functionality

- **Syllabus taxonomy.** A context binds institute, board or syllabus, class, academic year, subject, textbook and edition. Context identity uses normalized keys. Resource revisions carry chapter, exercise, question, concept and language. Exact exercise lookup requires a syllabus context and chapter. Question lookup also requires the exercise. Batch associations use existing MathLogs batches and enrollments. The schema accepts institute-defined curricula.
- **Library and publication.** Teachers can browse, filter, upload, edit classifications and rights, review processing, publish to their batches and remove resources. Institute admins can manage same-institute resources and publish institute-wide. The authorized student interface supports browsing, keyword search, notes, media links and downloads. Database queries require a full portal session and active same-institute enrollment, then check publication and the batch grant. A quiz guest token cannot use the library. Existing full student sessions need a fresh portal sign-in to gain the new session-purpose claim.
- **Resource formats.** PDF, PNG and JPEG images, UTF-8 text, inline notes, existing quiz question references, manual YouTube video references, independently supplied transcripts, and teacher-checked time annotations. Quiz references store source IDs and resolve the current prompt for staff. They neither copy nor expose the answer key, and student publication is disabled. Draft edits preserve the published revision until republished. Changes that withdraw publication or indexing authorization, or change the rights source, unpublish immediately.
- **Private storage and lifecycle.** The API validates bounded multipart inputs and never returns storage keys or signed direct links. Downloads recheck scope after reading storage, compare SHA-256 with the approved object and use a non-cacheable attachment response. The per-institute quota starts at 128 MiB. A tenant-local unique digest rejects duplicate files. Creates have actor-scoped request keys. Mutations use version preconditions and audit entries. Withdrawal removes derived data and grants first, then purges the object with retry. A detached outbox preserves cleanup obligations across institute deletion.
- **Processing and search.** PDF.js runs digital text extraction in a bounded Node worker with page and text limits and a deadline. Only permitted text becomes searchable. PDFs expose source page references and visual-review warnings for equations, layout, diagrams or missing text. Native formula or image OCR is outside this slice. Text files use strict UTF-8 and NFC, preserving mathematical symbols such as ∑, ≠ and √. Content is treated as inert input and is never passed to a model or interpreted as instructions. PostgreSQL GIN-indexed lexical search ranks approved titles and text and can return a matching source page. Exact keys and audience predicates are reused through the retrieval interface. The migration installs no vector extension.
- **Video preparation.** Tenant-scoped channel, playlist, playlist membership and video tables preserve future connector relationships. Teacher references are distinct from future `YOUTUBE_API_DISPLAY_ONLY` snapshots, which require refresh and expiry metadata and are excluded from library retrieval. Independently supplied transcripts and annotations use their own source rights. Video links are constructed from validated IDs. The phase does not fetch a URL, download captions, synchronize a channel or claim that a teacher-entered timestamp was verified against YouTube. [YouTube developer policies](https://developers.google.com/youtube/terms/developer-policies)

## Architecture and operating cost

The implementation extends Express, Prisma, PostgreSQL and React. It reuses the private R2 adapter and the existing teacher auth, student portal auth, batches, enrollment, quiz records and audit log. Expo can use the same versioned endpoints in a later pass. There is no new service, Redis dependency, vector store or Python integration.

Early ingest is synchronous with two multipart uploads per server process, an eight-second PDF worker deadline, 80-page and 200,000-character PDF bounds, an 8 MiB binary upload cap and a 1 MiB plain-text cap. This is narrower than the proposed resumable upload and job design. The persisted state and retention sweep clean up interrupted uploads. A durable leased job may be justified by staging load or larger authorized documents. Node worker limits are not an operating-system sandbox. Before production uploads, validate runtime containment, dependency update handling and malware scanning policy in staging. The attachment download can contain active features in the original document. MathLogs serves it as a download and does not render it or run its code. [PDF.js release](https://github.com/mozilla/pdf.js/releases/tag/v6.5.438) · [Sharp release](https://github.com/lovell/sharp/releases/tag/v0.34.5) · [Node worker limits](https://nodejs.org/docs/latest-v22.x/api/worker_threads.html)

Retention defaults to 365 days. Expiry is checked when reading, independent of purge timing. The optional in-process worker sweeps every 15 minutes and retries failed object deletion. It also reclaims stale reservations after 30 minutes. Keep the worker active through rollback until outstanding object deletion is reconciled. Database backups and downstream copies need their own approved retention policies.

No paid inference or R2 operations were performed in the measured run. At rollout the added costs are object bytes and operations, PostgreSQL index/storage, and host CPU/RAM for ingestion. One fixture PDF occupied 1,307 bytes in the test storage adapter. This excludes database rows, indexes and backup overhead and should not be used as an average document size. [PostgreSQL text search](https://www.postgresql.org/docs/16/textsearch-controls.html) · [R2 bucket access](https://developers.cloudflare.com/r2/buckets/public-buckets/)

## Actual local results

| Check | Observed result |
| --- | --- |
| Database migration | Full migration chain applied on a fresh, disposable PostgreSQL 16 database through a private Unix socket. |
| Server regressions | 52 passed on Node 22.23.5, covering library and selected exam, quiz-job, bulk-marks and sticker OCR flows. Server type check passed. |
| Web | 23 targeted tests passed. Feature-enabled Vite build passed on Node 22. Full web type checking continues to report existing errors elsewhere, including the quiz generator. No library file was reported in that check. |
| Processing | Native PDF text and formulas matched fixture assertions. Page references and visual-review warnings survived. Text and PNG fixtures passed. Malformed PDF, HTML masquerading as PDF, invalid UTF-8 and SVG masquerading as PNG were rejected or marked failed. |
| Relevance and exact matching | 25/25 top-one hits from five hand-labeled queries repeated five times against 55 synthetic published resources. Same-number exercises in different editions did not collide. Student search did not include a competing foreign resource. |
| Query latency | 1.50 ms median and 2.42 ms P95 across 25 local service calls. This excludes HTTP, browser and live storage round trips. |
| PDF processing and storage | One authenticated test upload took 533.43 ms and stored 1,307 original bytes. This is a single fixture measurement. |
| Isolation and withdrawal | Tested cross-institute resolution and file access, missing enrollment, quiz-only claims, unpublished revisions, expired rights, wrong batch ownership, revoked objects, signed cursor scope, object integrity and detached purge. |

This is functional and controlled evaluation with fictional records and an in-memory object-store test adapter. There was no live user evaluation or R2, YouTube, Gemini or production traffic. [Recorded benchmark](evidence/phase-4a-local-2026-11-25.json)

## Local execution, staging and rollback

Use Node 22.13 or later in the repository’s Node 22 line and PostgreSQL with standard FTS. Use a disposable database or an approved staging database. Fixtures use Unix socket access only. From the repository root:

```sh
npm ci --prefix server
npm ci --prefix client

# Export DATABASE_URL for the isolated database before running these commands.
cd server
./node_modules/.bin/prisma migrate deploy
./node_modules/.bin/prisma generate
./node_modules/.bin/tsc --noEmit
JWT_SECRET=phase4a-fixture-only NODE_ENV=test node --import tsx --test tests/learningLibrary.test.ts

# Integration test requires a disposable database named phase4a_fixture.
# Its Prisma URL must contain localhost and host=/private/tmp/<fixture>/socket.
LEARNING_TEST_DATABASE_URL="$DATABASE_URL" JWT_SECRET=phase4a-fixture-only NODE_ENV=test \
  node --import tsx --test tests/learningLibrary.postgres.test.ts
```

For local web use, set `VITE_LEARNING_LIBRARY_ENABLED=true` at client build time. On the server, set `LEARNING_LIBRARY_ENABLED=true` and `LEARNING_LIBRARY_ALLOWED_INSTITUTES` to exact synthetic IDs. Set an absolute, private directory outside the public web tree as `LEARNING_LOCAL_STORAGE_DIR` for nonproduction fixtures. Deployment uses a dedicated private `LEARNING_PRIVATE_BUCKET` with an appropriate scoped credential, public access disabled and `LEARNING_RETENTION_WORKER=true` on a designated process. Sign in with a fixture teacher, open Library, and test creation, review, publishing and withdrawal with two fixture institutes. Sign in again through the student portal to review the approved audience.

Before staging approval, verify install, parse isolation and timeouts, private R2 data access and rollback with the deployed revision. Exercise matched and mismatched enrollment, source withdrawal, backup/object expiry, in-flight upload failure, peak concurrency and expected tenant corpus size. Record storage reconciliation and policy approval. Confirm that future connector snapshots expire independently and are never passed to the content index or Copilot. No staging endpoint, storage authorization or named channel credentials were used in 4A.

To roll back application exposure, disable `LEARNING_LIBRARY_ENABLED`, remove allowlist entries and rebuild the client with its flag off. Leave additive tables, FTS columns, outbox and retention worker in place while active objects or deletion obligations exist. Older application code does not depend on these tables. Do not apply a drop migration until the approved data has been exported or purged and storage is reconciled. Use the checked-in SQL migration history. Prisma schema push alone omits custom FTS and deletion-trigger definitions.

## Changed files and outstanding items

- The additive schema and migration, server route registration, portal token purpose claim, private R2 adapter, and server dependency locks.
- Library contracts, authorization, revision/publication service, storage, processing, lexical retrieval and retention in `server/src/services/learning/`. Bounded PDF worker in `server/scripts/learningPdfWorker.cjs`.
- Teacher library, editor, navigation, student resource page and connection to the existing portal in `client/src/`.
- PostgreSQL and parser regressions, targeted web regression, benchmark evidence, this report and the transformation tracker.

Before real-data rollout, verify a private staging bucket, processing containment and retention, realistic search quality, permissions for actual educational materials, and connector-specific terms. Phase 4B should begin only after review. The project has no live synchronization, Copilot, semantic embeddings, advanced OCR or native Expo library UI in this phase.

Suggested commit `feat: add institute-owned educational content library`.
