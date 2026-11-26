# Phase 2.5 implementation readiness

**Decision on 25 November 2026 — CONDITIONAL GO for Phase 3A local work with synthetic fixtures.** Staging acceptance, live Gemini compatibility and use of personal data remain open. Phase 3A starts only after phase review. This phase added authorization checks, regression tests and an evaluation tool. No feature, provider migration, database migration or deployment was performed.

## Authorization decisions

| Surface | Verified behavior and local changes |
| --- | --- |
| Mark writes and offline replay | Phase 0.5 checks the caller’s current institute membership, accessible test, student institute and roster in a serializable transaction. New scores require a current enrollment in a linked batch or the legacy class scope, with teacher or institute-admin batch permissions. A saved mark in the same accessible test permits historical correction even after enrollment ends. The mark and audit entry commit together. Idempotency replays recheck authorization. |
| Manual exam list, details, edit, delete and PDF | Institute and current account membership are part of the database predicate. Assigned exams remain restricted to their owner. The existing ownerless exam workflow is retained for institute members and the list continues to show the caller’s own exams. Cross-institute, missing-institute and other-owner targets return 404. Update and delete enforce scope in the mutation itself. Exam creation connects only institute-local batches. Reads and counts exclude student marks from inconsistent foreign links. |
| QR lookup and recipient roster | Student, test, enrollment and batch agree on institute. The scanner honors the same batch ownership, legacy class and existing-mark rules as direct entry. Result notifications scope both the legacy batch inference and the active recipient roster. Institute admins retain access to institute batches on exams they may access. The general QR lookup still requires an accessible active enrollment. |
| Exam views and online quizzes | The student dashboard and staff exam aggregates/profile scope exam results to the institute. The dashboard includes previously saved scores for students without an active enrollment. Online quiz exports and teacher analytics scope submissions and authorize before auto-grading. Existing ownerless PDF access is limited to the quiz institute. Quiz finalization scopes submissions and linked batches, and atomically claims mirroring to avoid a duplicate test. A submitted score remains eligible for mirroring after a student leaves their batch. |
| Quiz-generation jobs | Both status and result belong to the initiating account, institute and support-session context. Polling verifies current membership and returns the same 404 for absent, expired and inaccessible jobs. Expiry is measured from creation for pending jobs (15 minutes) and finish for results (5 minutes). Responses opt out of caching. The jobs are still process-local. Dyno restarts or a request routed to a different worker can lose a job. |

Relevant sources include the [mark authorization service](../../server/src/services/markWriteService.ts), [exam and job controllers](../../server/src/controllers/testController.ts), [quiz analytics](../../server/src/controllers/analyticsController.ts), [student portal](../../server/src/controllers/studentPortalController.ts) and [quiz job store](../../server/src/services/quizGenerationJobs.ts).

## Gemini compatibility

Google confirms that, effective **1 December 2026**, API calls to `gemini-2.5-flash` will route to `gemini-3.5-flash-lite` and be billed at Flash-Lite rates. Access to the legacy 2.5 models is restricted to previously active users. Google lists `gemini-3.6-flash` as the successor to `gemini-3-flash-preview` and currently shows no shutdown date for that preview. This transition does not change the IDs used by the current sticker OCR code. [Google deprecations](https://aistudio.google.com/docs/deprecations#gemini-2.5-flash-models)

| Workload | Current source configuration | Compatibility to verify in staging |
| --- | --- | --- |
| Quiz and question generation | `gemini-3-flash-preview` then `gemini-2.5-flash`. JSON response MIME type and typed schemas. The quiz paths exercise normal questions, paired variants, single-question regeneration and sibling variants. Requests can include inline PDFs and images. The implementation also accepts TXT references as inline data. | Compare the unchanged primary and alias request with direct `gemini-3.5-flash-lite` and `gemini-3.6-flash` candidates. Verify JSON schema acceptance, exact count, valid options and answer key, marks consistency, variant handling and PDF grounding. Validate image and inline TXT references separately before declaring support for all existing uploads. |
| Sticker OCR | `gemini-3.5-flash-lite` with minimal thinking, then `gemini-3.8-flash` with low thinking. It sends the complete submitted image inline and requests one string score. Output is capped at 1,024 tokens per attempt. | Compare both configured IDs on a marked and blank synthetic sticker. Require the exact decimal and an explicit uncertainty result respectively. Measure latency and token use on each model. A larger independent photo set is needed to estimate accuracy. |

Google documents structured output with a supported schema subset and text, image and PDF inputs for the migration candidates. Its migration guide calls for removing deprecated sampling parameters and unsupported candidate counts and using `thinkingLevel` where supported. The application uses `@google/generative-ai` 0.24.1. Google directs maintained JS integrations to `@google/genai`. The evaluation uses the installed SDK to surface legacy serialization behavior. The migration decision still requires an SDK and API review with live evidence. [Migration guide](https://aistudio.google.com/docs/whats-new-gemini-3.6#migrate-to-gemini-3-5-flash-lite) · [Structured output](https://aistudio.google.com/docs/structured-output) · [3.5 Flash-Lite capabilities](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite) · [3.6 Flash capabilities](https://aistudio.google.com/docs/models/gemini-3.6-flash) · [3.8 Flash capabilities](https://aistudio.google.com/docs/models/gemini-3.8-flash) · [Google JS SDK](https://github.com/googleapis/js-genai)

The current quiz fallback makes one secondary attempt after any thrown primary error, including JSON parsing errors. Its code supplies no common request deadline, backoff or retry classification. Sticker OCR shares a 12-second deadline, allows up to eight seconds on the primary and gives the fallback the remaining time. An explicit `ERROR_UNCERTAIN` returns for manual review without a second model call. Captured product requests retain their schema and payload. Live probes run each model independently, with a 30-second ceiling and a 4,096-token output cap for quiz evaluation. Those probe bounds differ from the current quiz path. They cannot prove the app’s combined retry latency.

### Cost and evidence

| Gemini Developer API model | Standard paid input / output per million tokens in USD |
| --- | --- |
| `gemini-3-flash-preview` | $0.50 / $3.00 |
| `gemini-2.5-flash` legacy and `gemini-3.5-flash-lite` | $0.30 / $2.50 |
| `gemini-3.6-flash` and `gemini-3.8-flash` | $0.75 / $3.75 through 31 December 2026, then $1.50 / $7.50 from 1 January 2027 |

Rates cover the applicable text and visual inputs and include thinking in billed output. Sum input and billed output by model and attempt. Include thinking once, inspect provider usage metadata and reconcile costs against the staging project. PDF/image size, inference retries and the primary/fallback split can change unit economics. The authorization changes add database predicates and current-membership queries. There are no new recurring services or measured latency or cost changes in this phase. [Google pricing](https://aistudio.google.com/docs/pricing) · [Token accounting](https://aistudio.google.com/docs/tokens)

## OCR data handling and permissions

- **Product processing.** The web and Expo clients submit the original image. On a cache miss, the server sends the full uploaded bytes and MIME type to Gemini as inline image data. This can include the entire photographed answer sheet, surroundings, printed student name, QR identifier, scores or any other visible writing. The prompt directs Gemini to ignore those areas. MathLogs does not supply separate student, institute or teacher database identifiers as Gemini request fields in this path.
- **Operational retention.** The active route holds the image in request memory. It does not normally persist the photo. It can retain a tenant-namespaced SHA-256 lookup key and successful result, including raw OCR response text, in PostgreSQL. Reads expire after 60 seconds and cleanup runs every five minutes while the service is running. Provider retention is separate. Google describes limited prompt and response logging for paid services, even where that content is excluded from product improvement. The applicable terms, account tier, settings and deletion process for MathLogs production were not verified. [Gemini API terms](https://aistudio.google.com/docs/terms)
- **Research capture.** The sample configuration disables it. New captures require the exact string `true`, a match in the institute allowlist, a nonempty institutional consent reference, a valid retention setting and a current account in the institute. Support sessions are excluded. With capture enabled, both cache hits and misses can retain the image. The configured private R2 object holds the original image and a linked database row holds capture metadata. A finalized mark can add student name, internal and human IDs, exam and batch details, and score and correction information. Local test storage uses files with mode 0600. Non-production can fall back to those files if R2 fails.
- **Research deletion.** The default is 30 days. The daily process timer purges expired objects first, then their database rows, even when collection is disabled. The service must be running. Cancellation or a retake records an outcome and uses the same expiry. There is no app-level request to delete a capture early. Orphaned objects after a failed database insert and object cleanup, backup expiry, bucket lifecycle and deletion-service reliability still require verification.
- **Permission boundary.** Teacher authentication allows the product OCR workflow. The research configuration requires separately approved capture and retention. A consent reference is an operator-supplied record, with no runtime check of each person’s consent or revocation. Collection approval does not authorize model training. Before any production-derived dataset use, record explicit training scope, permissions, de-identification, access control and deletion handling. The current cohort is adult per the owner. Images and results remain personal data. Production research flags, consent records, R2 policy and existing storage were not inspected.

Sources include the [active scan route](../../server/src/routes/api.ts), [OCR driver](../../server/src/utils/ocr.ts), [research capture service](../../server/src/services/stickerResearchService.ts), [storage adapter](../../server/src/utils/stickerResearchStorage.ts) and [sample environment](../../server/.env.example).

## Local verification and staging runbook

The checks ran on Node 26.13.1 in a network-denied scratch copy with synthetic principals and a fixture key. **72 focused tests and 11 supplemental month-coverage and student-profile checks passed.** One unrelated month-coverage HTTP test was excluded from the final run because the sandbox blocks its loopback listener. The server type check and an additional strict type check of the new runner and regression files passed. The tests exercise Express handlers with mocked Prisma and provider calls and generate a real PDF from synthetic records. They do not validate deployed migrations or PostgreSQL behavior. No live calls or ML experiments ran.

From the workspace root, install the locked server dependencies with `npm ci --prefix server` if needed. Use Node 22 for deployment parity. In a synthetic test environment with outbound calls disabled, run:

```sh
cd server
./node_modules/.bin/tsc --noEmit
JWT_SECRET=phase25-test-only NODE_ENV=test GEMINI_API_KEY=fixture-key \
  DATABASE_URL=postgresql://fixture:fixture@127.0.0.1:1/fixture \
  node --import tsx --test --test-concurrency=1 \
  tests/examAuthorization.test.ts tests/markWriteSecurity.test.ts \
  tests/stickerStudentLookup.test.ts tests/testResultsWhatsApp.test.ts \
  tests/quizGenerationJobSecurity.test.ts tests/stickerResearch.test.ts \
  tests/stickerOcr.test.ts tests/geminiCompatibility.test.ts tests/ocrResult.test.ts \
  tests/studentAlertRecipientService.test.ts tests/stickerQr.test.ts tests/stickerLayout.test.ts
node --import tsx scripts/geminiCompatibility.ts --offline
```

Offline capture reports 24 model/fixture combinations from seven synthetic fixtures. The CLI captures application payloads using an in-process stub. The fixtures are a generated one-page PDF, authored arithmetic requests and two drawn PNG stickers with a decimal or blank writing box. The fixed images include a synthetic student label, a dummy QR-like pattern and a distractor calculation. Fixture checks verify schema and basic consistency. Teachers must review quiz correctness and whether variants test the same concept.

**Staging blocker.** There is no identified isolated MathLogs endpoint or staging database credential in this session. The Heroku CLI had no accessible authenticated identity or usable app list. No `MATHLOGS_STAGING_GEMINI_API_KEY` or staging-specific environment file was available. The local demo setup is not evidence of dedicated staging. A generic local application key was excluded. Staging API, PostgreSQL and live Gemini results are therefore unavailable.

1. Identify the approved staging URL, deployment SHA, database, storage and Redis isolated from production. Verify migrations on that database and route messaging to a test sink. Use two synthetic institutes with independent credentials, active and ended enrollments, an ownerless legacy test and a historical zero score. Keep new research capture off for the baseline.
2. Exercise manual exam reads, updates, deletion, PDF and notifications, `POST /api/marks` and replay, QR lookup, online quiz exports and analytics, and job polling with owner, same-institute nonowner, other-institute and expired/missing cases. Check audit rows, preserve zero-score corrections and verify that unauthorized notification or grading attempts produce no writes. Use only synthetic accounts and contacts.
3. On the isolated Gemini project, supply the unique `MATHLOGS_STAGING_GEMINI_API_KEY` through the staging secret manager and approve the small paid test budget as applicable. From `server/`, run:

   ```sh
   node --import tsx scripts/geminiCompatibility.ts --live --confirm-isolated-staging > phase25-gemini-results.json
   ```

   Record requested and returned model versions, deployment SHA, status, duration and token usage. The command makes up to 24 sequential calls with no automatic retry and exits nonzero if any probe fails. Check the alias both before and after 1 December when access permits. A staging key without prior 2.5 access may fail the alias before rollover. If so, record the status and evaluate the direct successor independently. Assess synthetic image and TXT quiz attachments, combined fallback timeouts and the manual path through the staging application.
4. With capture off, run OCR on both synthetic sheets and verify there are no new research rows or objects. Use pre-seeded expired synthetic rows/objects to verify deletion on the isolated environment. Record application and object versions, retention evidence, consent ownership and the provider data-use review before enabling any personal-image processing in a new workflow.

## Acceptance and remaining work

Local acceptance covers tenant-scoped and ownerless exam access, legitimate historic correction, job access and expiry, default-off research capture and reproducible provider request fixtures. Staging acceptance requires authorized synthetic end-to-end results, including database and deletion checks, plus live provider contract evidence and a reviewed provider configuration decision. Release remains gated on the Phase 3A criteria and cohort/processing approval. [Acceptance criteria](ACCEPTANCE_CRITERIA.md)

Resolve staging ownership and credentials, compare direct Gemini candidates and the legacy alias, measure latency and cost, verify production privacy terms separately, review legacy orphaned records and assess cropping before expanding OCR. An ownerless historical exam with no institute assignment is intentionally inaccessible and requires authorized reconciliation.

## Files changed in this phase

- Server configuration and controllers include `server/.env.example`, `analyticsController.ts`, `studentController.ts`, `studentPortalController.ts` and `testController.ts`.
- Server services and utilities include `markWriteService.ts`, `quizGenerationJobs.ts`, `stickerResearchService.ts`, `studentAlertRecipientService.ts` and `quizBroadcasts.ts`.
- Updated regressions include `markWriteSecurity.test.ts`, `monthCoverageApi.test.ts`, `quizGenerationJobSecurity.test.ts`, `stickerResearch.test.ts`, `stickerStudentLookup.test.ts` and `testResultsWhatsApp.test.ts`.
- Added `examAuthorization.test.ts`, `geminiCompatibility.test.ts`, `server/scripts/geminiCompatibility.ts` and the two synthetic PNGs in `server/tests/fixtures/gemini/`.
- Added this report and updated the [transformation progress tracker](../ai-transformation-progress.md).

Suggested commit message `fix: harden exam access and add Gemini readiness checks`.
