# Backend migration review, 27 November 2026

The migration is not complete. The verified starting checkpoint is `cdb65978657ba90b93f20894c95f587fd5701742` on `migration/python-backend`. This continuation uses its isolated descendant `codex/backend-migration-completion`. The founder authorized the full migration, starting with M2 closure, and paused unrelated feature expansion. That instruction supersedes the earlier M3 deferral in Integration's tracker. Production cutover, shared-schema activation and retirement remain separate decisions.

## Actual implementation

The Python source defines 27 API method/path registrations and three health/version routes. These cover staff password and OTP authentication, refresh/logout, profile, signup/invites, learner OTP/account selection, privileged reauthentication and support sessions. They are isolated candidates: settings reject production, require an owned Unix-socket fixture and use separate signing keys. Four ORM projections cover 29 columns; authentication also uses parameterized SQL. This is not full schema or API coverage.

The existing persistent assessment lifecycle is TypeScript/Prisma. It pins publications, deadlines, answer revisions, writer generations and receipts, behind default-off gates. Its proposed SQL is outside the deployable migration chain. The sealed content adapter is injected by tests from a hash-checked AI source file; the application startup does not wire a persistent production adapter. The browser test uses synthetic revision records. These facts prevent treating its passing tests as a completed Python assessment migration.

## Priority order

| Priority | Work and acceptance requirement |
| --- | --- |
| P1: learner revocation | `assessmentDeliveryRoutes.ts` authenticates JWT claims; the service rechecks active institute, learner and enrollment. Neither this path nor Python learner issuance has a durable learner-session ID and revocation record. Define one Express-owned session contract with Integration, then test revocation racing with writes and receipt reads. Do not introduce another credential issuer. |
| P1: unsent edits | `TakeQuiz.tsx` keeps pending pinned saves and submission operation IDs in React refs, and skips local draft persistence for pinned attempts. Reload or OTP navigation can discard unsent edits. Preserve a learner/tenant/attempt-bound pending operation, distinguish it from acknowledged answers, and fence retries by server revision and writer generation. Never merge an old draft over newer accepted answers. |
| P1: persistent publication integration | Compose the proposed assessment tables with the approved publication/revision store, restricted writer grants, immutable visual and grading pins, and retention controls. Verify migration replay, restore and rollback before shared activation. The isolated proposal rehearsal does not approve production DDL. |
| P1: receipt recovery | Fixed in this continuation: an authenticated receipt-only read no longer needs the content resolver. The client uses it after a lost submit response and when recovery of a known attempt fails. Content recovery still fails closed. Current account, tenant, enrollment and attempt checks remain; session-level revocation is still the separate gap above. |
| P2: production auth integration | Consolidate process-local and PostgreSQL fixture throttling behind the reviewed shared policy. Verify the trusted proxy boundary and Redis coexistence. Review refresh-token storage compatibility and ownership before any routing switch. Current Python settings deliberately prevent such a switch. |
| P2: acceptance | Run the final candidate on authorized Linux, test resource limits and Redis, review exact schema and API changes, and provide the integrated founder walkthrough. Earlier Linux evidence applies to an older export, not automatically to this source. |

## Remaining roadmap

| Milestone | Remaining implementation |
| --- | --- |
| M0-M1 | Refresh the operation inventory against the final integration snapshot. Retain the tested FastAPI foundation, locked dependencies, Prisma replay and fixture isolation. |
| M2 | Close the priorities above; prove expiry/revocation, reconnect, concurrent writers, lost responses, persistent pins and receipts through the existing learner frontend. |
| M3 | Implement institute/batch/student/enrollment APIs, preserving tenant scope, active and historical membership, explicit fee decisions, human IDs, QR/PDF responses, pagination and idempotency. Start with the existing bounded read inventory after M2 acceptance. |
| M4 | Port exam/mark/quiz operations and the accepted assessment lifecycle. Persist grades from immutable receipts and expose results only after authorized release. Preserve original grades through correction revisions and retain legacy assessment behavior. |
| M5 | Port both fee modes, invoices, payment allocation, billing, subscriptions, reconciliation and raw-body signed webhooks. Prove exact amounts and duplicate/out-of-order event handling against the existing financial fixtures. |
| M6 | Port SMTP, WhatsApp, R2 and background jobs with one owner, durable claims, bounded concurrency, retries, outbox/deduplication and recovery. Retain Redis until every dependency has a validated replacement. |
| M7 | Preserve library, retrieval, YouTube and AI/OCR contracts and gates. Reuse existing accepted implementations; no standalone AI expansion or unmeasured C++ work. |
| M8 | Complete operation-level parity, authorization, historical-data checks, concurrency/load and failure recovery. Budget all runtimes and pools together for 512 MiB and 20 database connections. |
| M9 | Prepare and verify staging, deployment packaging, writer switches, backup/restore, rollback and operational monitoring within approved infrastructure. No paid host or production deployment is authorized here. |
| M10 | Retire Express only after an explicitly approved production cutover and observation period. Transfer migration authority separately; do not remove Prisma history or historical records. |

Keep the current FastAPI/Pydantic/SQLAlchemy/psycopg, PyJWT/bcrypt, HTTPX, Express/Prisma and browser tooling. This change adds no dependency or crypto implementation. Current remaining work is domain integration and acceptance, not justification for a new framework. Dependency advisories and Linux footprint still need a release review. The local runtime measurement in older documents is not a representative production load result.

## Changes and verification

`GET /api/student-portal/quizzes/:quizId/attempts/:attemptId/receipt` reads a narrow receipt projection under the existing eligibility and attempt locks. It returns no questions, answers, scoring or private digests, makes no writes and emits `Cache-Control: no-store`. Missing receipts and inaccessible attempts return the existing non-enumerating 404. Missing or corrupt content still returns 409 from content recovery. The endpoint remains inside the default-off assessment router.

The learner client uses the receipt endpoint after a lost response and during recovery of a known attempt. The confirmation dialogs now have accessible names so the browser harness can select the actual confirmation, rather than the background start button. The harness explicitly scans client sources for Tailwind; its previous server working directory omitted responsive CSS. No teacher redesign was made.

Validation at this continuation:

- Python Ruff, formatting and strict mypy passed; all 77 Python tests passed against fresh PostgreSQL 16.10. The baseline replay verified all 38 migrations and 29 mapped columns before applying the assessment proposal to the disposable fixture.
- Eight assessment service/PostgreSQL/HTTP tests passed. Coverage includes concurrent admission/submission, immutable history, receipt-only reads with unavailable content, missing/foreign/revoked eligibility, no content resolver calls, and a receipt read from a new process after commit.
- Chromium passed the actual learner UI journey: active-token expiry, same-learner OTP, missing/corrupt pins, original deadline, stale writer, concurrent submit, discarded response, receipt reload despite corrupt content, replacement publication for a fresh learner, and legacy preview/start. Eight external browser requests were blocked. Providers were not exercised; Redis used the existing disconnected fallback.
- Five existing learner account-selection/reauthentication UI tests passed. Server TypeScript passed. Client TypeScript has 130 diagnostics, byte-for-byte identical to the starting Backend worktree under the same compiler; none are in the changed learner file.

The targeted checks do not constitute full M2 acceptance, full legacy regression, production load testing, provider integration or a founder demonstration. Three requested independent native reviewers started; their turns ended at the usage limit. One returned preliminary findings, but there is no completed independent review sign-off.

[Sanitized results and tested source hashes](evidence/m2-receipt-recovery-results.json)

## Reproduce the persistent browser acceptance

Use installed locked server/client dependencies, the backend Python environment, Node 22 and PostgreSQL 16. Set `M2_NODE_BIN`, `M1_POSTGRES_BIN`, `ASSESSMENT_SEALED_READER_SOURCE`, `ASSESSMENT_BROWSER_PLAYWRIGHT` and `ASSESSMENT_BROWSER_CHROMIUM` to the reviewed local executables/modules. The sealed reader must match the SHA-256 enforced in `server/tests/fixtures/sealedAssessmentPins.ts`.

```sh
bash backend/scripts/assessment_acceptance.sh
```

The runner checks the 5 GiB storage floor, creates a fresh private Unix-socket database, replays Prisma, applies the existing proposal only there, runs the persistent HTTP and browser checks, and stops the cluster on exit. It passes an allowlisted environment to Node, reads no application `.env`, uses synthetic keys and records, and has no deploy or provider step. Fixture files remain in the printed temporary directory for inspection.
