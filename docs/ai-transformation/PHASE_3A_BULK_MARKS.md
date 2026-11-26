# Phase 3A bulk marks intelligence

**Decision on 25 November 2026 — local implementation verified on synthetic records. Staging and production release remain gated.** This report follows the owner’s Phase 3A bulk-marks brief. The earlier architecture labels the bulk-marks release gate 3B. Its protection and timing criteria still apply. [Readiness review](PHASE_2_5_READINESS.md) · [Acceptance criteria](ACCEPTANCE_CRITERIA.md)

## Implemented workflow

1. Open a manual exam and select **Bulk marks** when the flags and institute access permit it. Print the MathLogs v1 register. It has the exam name, class or batch, maximum marks, numbered rows, handwritten names, optional roll or MathLogs student identifiers, and obtained marks.
2. Upload or capture one JPEG, PNG or WebP photo with the four printed markers visible. The browser uses their size order to find orientation and projects the page onto the template. Manual marker alignment is available when automatic alignment fails. Contrast and grid checks can block score OCR and leave the photo available for manual entry.
3. Review the original and aligned photos on the device. Where the browser exposes local text detection, it reads the name and identifier crops. All other browsers allow teachers to enter names and scores from the photo. When live score OCR is separately approved, the teacher can preview and send the score-only strip. Blank values, uncertain readings and out-of-range marks remain editable. A new photo starts a new review.
4. Select a student from the exam roster, review any saved mark, explicitly approve its replacement when needed, and approve each row to import. A separate final confirmation sends the selected rows. Saved, conflicting and failed rows have separate outcomes. Refresh the roster before retrying a stale review. Retry the same selection after an unknown network outcome.

The first layout is a single A4 portrait page with ten fixed rows and four size-coded markers. Skipping a row never shifts later positions. The blank template permits handwritten identities and has no pre-assigned student row tokens. A roll number helps only when it matches an identifier actually present in the MathLogs roster. Other layouts, arbitrary tables, multi-page extraction and prefilled signed row manifests remain outside this implementation. QR scanning and manual entry are still available in the exam workflow.

## Architecture and security

- **Processing.** Alignment, quality checks, image preview and identity crops stay in the browser. The single score strip contains ten ordered cells. The server bounds and validates PNG input, removes ancillary metadata, sends a numeric-only extraction prompt to the existing Gemini Flash-Lite primary, and rejects invalid or repeated row positions. The replaceable TypeScript extractor returns structured readings, elapsed time and available model/token metadata. Each call has a 12-second deadline. The synchronous route allows manual review and retry when a request fails, with no new worker, provider, storage bucket or Python service.
- **Matching.** The client normalizes Unicode and Latin diacritics, compares exact names and identifiers, then ranks token agreement, initials and edit distance. It displays the evidence and leaves ambiguous matches unselected. Matching uses only the authorized test roster. The teacher selects the student even when there is one strong suggestion. Scores and names have no claimed probability of correctness.
- **Commit.** The server checks fresh membership, exam ownership and current roster eligibility. It signs 30-minute review and target snapshots bound to the actor, institute and exam. Snapshots include prior mark identity and PostgreSQL row version, eligible enrollments, exam revision, and a keyed fingerprint of the displayed student identity. Each approved row commits separately under serializable isolation through the existing mark writer. The transaction includes the audit entry and receipts keyed to both the row position and the selected student. That permits partial success and protects existing marks against lost responses, concurrent writers, stale enrollment or identity, score changes back to a prior value, and missing overwrite approval. Existing historical marks remain correctable. PostgreSQL row versions are used only within the short review window, with no schema change. [PostgreSQL system columns](https://www.postgresql.org/docs/16/ddl-system-columns.html)
- **Retention.** Operational image bytes and drafts are transient. The app does not upload the complete register or persist it on the server. Gemini receives the teacher-reviewed score strip only when explicitly enabled. Durable receipts contain a keyed payload digest and follow the existing enrollment-action record lifecycle. They have no separate expiry sweep. Existing mark audit entries record authorized writes. People who can edit the client request can draw arbitrary pixels, so approval for provider processing and restricted institute access still matter. Gemini account terms and retention are unverified for a live rollout. Product processing grants no permission to collect research data or train models. The bulk feature does not use the sticker research collection path.
- **Platform.** React web is the initial release surface, including the mobile browser camera input. Expo can reuse the scoped review/extract/commit contracts and row matching. A later Expo change needs an on-device cropper and recognizer, the same score-strip dimensions, online-only commit with replay support, and tests for camera permissions, cancellation, accessibility and retention. No native dependency was added in this phase.

A persistent job queue and object storage were considered. Ten fixed rows and one bounded provider call permit an initial synchronous flow. Browser text-recognition support varies by device. The local benchmark uses Apple Vision, which is independent of the browser’s detector and the Gemini score path. [Browser text detection proposal](https://wicg.github.io/shape-detection-api/) · [Apple Vision text recognition](https://developer.apple.com/documentation/vision/vnrecognizetextrequest) · [Smart Scan design](SMART_SCAN_DESIGN.md)

## Actual controlled experiment

The corpus contains six generated pages, 60 fixed positions and 26 nonblank target rows. It uses fictional identities and handwriting-style system fonts. Variations include patterned names, two duplicate-name cases without identifiers, initials and typos, different inks, dimming, reduced image scale, rotation, perspective skew, blur, blanks, crossed-out scores, invalid scores and partial pages. The manifest records each row’s ground truth. There are no actual student records, volunteer handwriting or camera captures. [Dataset](../../server/tests/fixtures/bulk-register/manifest.json) · [Machine-readable results](evidence/bulk-register-vision-synthetic-2026-11-25.json)

The run used the app’s alignment, quality gate and roster matcher with Apple Vision accurate text recognition on an Apple Silicon Mac. Row precision and recall count detected nonblank positions. Unread rows on a rejected page count toward missed rows. The numerical denominator contains only valid, readable target scores. The before-review result requires both the correct proposed student and the exact score. These are controlled OCR results for rendered glyphs.

| Metric | Actual result |
| --- | --- |
| Nonblank row precision / recall | 22/22 (100%) / 22/26 (84.6%) |
| Exact name / normalized exact name | 20/25 (80.0%) / 21/25 (84.0%) |
| Character error rate after normalization | 33 edits / 215 characters (15.3%) |
| Exact numeric score | 15/19 (78.9%) |
| Correct roster proposal with exact name only / ranked matcher with identifiers | 15/26 (57.7%) / 18/26 (69.2%) |
| Duplicate-name abstention without an identifier | 2/2 |
| Invalid or crossed-out score kept out of the valid numeric result | 4/4 |
| Correct student and score before review | 11/19 (57.9%) |
| Needed correction or a manual student selection | 8/19 (42.1%) |

One blurred page triggered the grid gate, accounting for four missed rows. An early numeric error involved a handwritten-style zero. Duplicate names remained ambiguous without an identifier. Initials and misspellings remained suggestions for review. The first processed register took 33.49 seconds including cold Vision startup inside its first recognition request. Four subsequent accepted registers took roughly 0.99–1.11 seconds each, and the rejected page took 0.13 seconds. These measurements include the local harness’s geometry and crop preparation. They do not establish browser or live Gemini latency.

There were zero provider calls and **$0 in hosted OCR charges** in the controlled run. At Flash-Lite’s standard rates of $0.30 per million input tokens and $2.50 per million output tokens, an illustrative 1,000 input and 200 billed output tokens cost $0.0008 per register, or $0.00008 per row if all ten rows are used. Actual register costs require stage token counts, including thinking, retries and the observed number of usable rows. [Gemini pricing](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite)

Teacher review time and paired performance against QR scanning or manual entry remain unmeasured. The 30% median time-savings gate requires recruited teachers, equivalent ground-truth marks, and a timed crossover that includes printing, capture, corrections and confirmation. No claim about real handwriting accuracy or commercial unit economics follows from these results.

## Run and verify locally

Install the locked server and web dependencies with the repo-supported Node version. Run the app in an isolated local workspace with fixture accounts, exam records and a database disconnected from production. Build the client with `VITE_BULK_MARKS_ENABLED=true`. Set `BULK_MARKS_ENABLED=true` and set `BULK_MARKS_ALLOWED_INSTITUTE_IDS` to the exact synthetic institute IDs. Leave `BULK_MARKS_GEMINI_ENABLED=false`. Print the template from the exam, upload a fixture image, enter or correct rows and verify them in the existing exam results screen.

```sh
# From the server directory, with a fixture-only JWT secret and dummy database URL
node --import tsx --test tests/bulkMarks.test.ts tests/markWriteSecurity.test.ts tests/stickerOcr.test.ts
./node_modules/.bin/tsc --noEmit

# From the client directory
npm run test:run -- src/pages/BulkMarks.test.tsx src/features/bulk-marks/rosterMatching.test.ts src/pages/ScanMarks.capture.test.tsx
VITE_BULK_MARKS_ENABLED=true npm run build

# From the server directory on macOS with Swift, Apple Vision and ImageMagick
python3 scripts/generateBulkRegisterFixtures.py
node --import tsx scripts/benchmarkBulkRegisters.ts
```

For the PostgreSQL regression, initialize a disposable PostgreSQL cluster with a private Unix socket, no TCP listener, and an empty database named `phase3a_fixture`. Point both `DATABASE_URL` and `BULK_MARKS_TEST_DATABASE_URL` at that socket using Prisma’s `host` query parameter. The test explicitly rejects other database names, hosts and non-temporary socket paths. Apply the current schema only to the disposable database with `./node_modules/.bin/prisma db push --skip-generate`, then run `JWT_SECRET=phase3a-fixture-only NODE_ENV=test node --import tsx --test tests/bulkMarks.postgres.test.ts`. The test creates fictional tenants and records, including a foreign row, concurrent retry, and a forced receipt failure.

### Verification results

- 62 targeted server checks passed, including score extraction contracts, malformed responses, timeout and QR regressions. The server type check passed.
- 8 checks passed on a disposable local PostgreSQL 16 cluster over a private socket, including cross-institute access, duplicates, score bounds, historical corrections, changed enrollment, absent-to-present and ABA conflicts, identity/exam edits, concurrent same-review retries and receipt failure rollback.
- 40 web tests passed, including explicit confirmation, zero-score overwrite and 36 existing QR/camera/OCR tests. The feature-enabled Vite build passed. The full web TypeScript check still reports existing errors elsewhere, including the quiz generator and an unused import in the app router. It reported no bulk feature errors.
- No Expo runtime, isolated staging deployment, real teacher session or live Gemini workload was verified.

## Staging acceptance and rollback

1. Identify the named isolated staging deployment, database and messaging sink from Phase 2.5. Use synthetic records in two institutes. Verify ownerless historical access according to existing rules, support-session denial, one legitimate former-student correction, duplicate review behavior, stale mark protection and receipt replay through the deployed API. Confirm that an unauthorized request causes no marks, audit entries or provider calls.
2. Review Gemini account terms for the exact staging project, obtain the budget and processing approval, and verify the score crop against every allowed layout before changing `BULK_MARKS_GEMINI_ENABLED`. Use a nonblank `BULK_MARKS_GEMINI_APPROVAL` reference with the staging-only Gemini credentials. Test blank, crossed-out, decimal and invalid cells. Check the returned model/usage metadata, provider wait, total request time and charges. Verify that disabled score OCR leaves the manual review path functional.
3. Record the deployment SHA, flags, fixture results, role boundaries, token usage, latency distribution and teacher-review evidence against the acceptance criteria. Keep the rollout closed to real records until the existing authorization, provider, retention and teacher-time gates pass.
4. To stop Gemini calls, set `BULK_MARKS_GEMINI_ENABLED=false`. To stop bulk processing and commits, set `BULK_MARKS_ENABLED=false` or remove the institute from the allowlist. Hide the web entry by rebuilding without its client flag. Existing marks and receipts remain auditable. Review or correct affected marks individually through the existing authorized workflow.

Staging access remains blocked. No isolated app, staging database credential or staging Gemini key was supplied. No production records, deployments, provider configuration or research settings were changed.

## Files and commit

- Server API and authorization changes are in `server/src/routes/api.ts`, `server/src/controllers/bulkMarksController.ts`, `server/src/services/bulkMarksService.ts`, `server/src/services/bulkMarksExtraction.ts` and `server/src/services/markWriteService.ts`. Server feature defaults are in `server/.env.example`.
- Web entry and review are in `client/src/App.tsx`, `client/src/pages/TestDetails.tsx`, `client/src/pages/BulkMarks.tsx`, `client/src/pages/bulkMarksPrint.css` and `client/src/features/bulk-marks/`.
- Automated checks are in `server/tests/bulkMarks.test.ts`, `server/tests/bulkMarks.postgres.test.ts`, `client/src/pages/BulkMarks.test.tsx` and `client/src/features/bulk-marks/rosterMatching.test.ts`.
- Synthetic inputs and evaluation are in `server/tests/fixtures/bulk-register/`, `server/scripts/generateBulkRegisterFixtures.py`, `server/scripts/benchmarkBulkRegisters.ts`, `server/scripts/bulkRegisterVision.swift` and the linked experiment output. The transformation tracker has been updated.

Suggested commit `feat: add teacher-reviewed bulk marks import`.
