# Phase 4B YouTube channel integration

**A. GO for Phase 4C development with synthetic and authorized teacher-provided content after phase review.** Existing revisions carry provenance, syllabus scope, independently authored text and optional teacher-checked time ranges. Use those fields for local retrieval experiments.

**B. NO-GO for live YouTube integration.** Isolated staging, private R2, policy approval, channel ownership and credentials remain unverified. The application has no live YouTube transport and grants no embedded playback permission in this phase.

## What works locally

- **Channel management.** Institute administrators can register, attest to permission for, synchronize and disconnect multiple synthetic channels. Staff can browse their institute’s imports and their synchronization status. Public registration and an administrator’s attestation are visible as different states. Both leave platform ownership unverified. A matching registration can add an attestation. Different institutes manage their own copies and permissions.
- **Sync and recovery.** The provider interface supports channel resolution, uploads, playlists, paginated membership and metadata hydration. A database job binds the owner and institute to an idempotency key and leases work to a worker. Checkpoints support interrupted synchronization and retries. One transaction reconciles a complete snapshot, updates metadata, reuses video IDs across playlists and removes unavailable or missing references. A requested retry requires no new upload or data entry. Quota exhaustion ends the job before another provider call, and the administrator can resubmit after the quota day resets.
- **Teacher workflow.** Open **Content library → YouTube channels**, select a playlist or search the display fields, preview an import and open a library draft. Choose a syllabus context that fixes the board, class, subject, textbook and edition, then enter the chapter, exact exercise, question, concept, language and optional playlist label. A suggestion button uses independently supplied teacher text to recognize common English and Hindi identifiers. Conflicting values stay unresolved until a teacher edits them. Original transcripts and annotations can be saved as their own revisions. Each checked range uses integer seconds and validates the ordering and known duration. Teachers explicitly review and publish to their batches. Institute administrators can publish for all enrolled students. A sync never creates a library resource or grants student access.
- **Student workflow.** The existing student library shows published videos and authorized syllabus filters. It supports subject, chapter, exercise, question and teacher-authored playlist matching. Exact exercise queries are scoped by context and chapter. Server reads re-evaluate institute, active enrollment, publication, batch grant and the provider snapshot’s age and availability. Students can see separately labelled fixture metadata and a checked cue. The prepared official player component requires a server-approved ID and a user click. Fixture data has neither, so the application shows a local preview with no embedded request or outbound YouTube link. Existing manual video links still work.
- **Privacy.** Only independent content enters PostgreSQL full-text or classroom classification. Synchronized titles, descriptions and membership remain in a separate display path. Channel disconnect, revocation and expiry remove provider records or scrub them when an existing revision needs a reference. No captions, video bytes, student records, or learning queries are sent to the provider. The approved student projection omits internal managed video IDs, permission references and job records. [Policy assessment](YOUTUBE_CONNECTOR_POLICY.md).

## Architecture decisions and limitations

The connector uses the Phase 4A institute, channel, playlist, video, revision, grants and audit models. Durable PostgreSQL leases and checkpoints support retries across processes with the application’s existing database. An in-memory job store would lose sync progress on restart. An external queue would add operations for a small scheduled workload. The local worker polls every 1.5 seconds and sweeps approximately every minute. Each pass runs up to seven checkpoint steps per job. Jobs expire after two hours. A step has a 4.5-second deadline and up to three retries for transient, rate-limit or timeout errors. The quota ledger counts reserved invocations in Pacific-time days. Jobs, disconnected channel history and quota history are swept after about 30 days. Expiry checks block student access even when cleanup is delayed.

Each sync does a bounded re-enumeration and applies incremental upserts and removals. This catches deletions and membership moves without relying on an ordering assumption. There is no change feed, ETag optimization, periodic automatic refresh, or snapshot that spans multiple independent sync jobs. The prototype caps a channel snapshot at 500 unique IDs, 24 playlists including uploads and 1,200 total memberships. One institute can have up to 25 active fixture channels. Each revision stores one checked time range. Multiple cues can point to the same video through separate annotations. The teacher confirms the mapping’s accuracy. The server checks that the range fits within the duration when that value is available. The player may seek to a nearby keyframe. Public YouTube content remains accessible under YouTube’s own rules, independently of MathLogs enrollment.

A source with expired eligibility is hidden immediately. Videos need a successful refresh within 24 hours to remain eligible. At seven days without refreshing the channel snapshot, the worker expires the connection and strips its provider identifiers. An administrator can register it again. Independently supplied revisions remain available to authorized staff. They require a new valid linkage for student access. User-supplied permission references document the review and do not constitute independent rights verification.

Phase 4B introduces neither paid inference nor object writes. Baseline operating costs are database rows and indexes, worker time, backups and the Google API project quota if approved later. The measured initial fixture sync consumed 10 simulated units. At this mix, 400 local units would cover at most 40 similar complete syncs per day before registration, retries and other traffic. Staging must measure actual consumption, latency and storage for larger channels and confirm how the project quota is shared. [Official quota table](https://developers.google.com/youtube/data/determine_quota_cost).

## Measured local results

| Check | Observed result |
| --- | --- |
| Migration and regressions | 38 migrations applied on a new private PostgreSQL 16 database. Node 22.23.5 passed 12 connector checks and 76 selected existing server checks. Server type checking passed. |
| Web | 46 targeted tests passed. The feature-enabled Vite build and targeted lint passed. The full web type checker reported 135 existing errors across other areas and none in Phase 4B files. |
| Initial sync | 131 unique video records in 342.12 ms across two execution batches, approximately 383 records per second. Used 10 simulated quota units. |
| Repeat sync | 131 current video records in 105.76 ms and 10 simulated units. The test changed a title and description, moved playlist membership, retired one deleted video, inserted a new video and found zero duplicate records. |
| Lexical accuracy | 16/16 independently defined search cases matched their exact expected result sets. All 11 exercise cases matched. Cases included empty results, Hindi text, distinct subjects and editions, exercise 13.1 versus 13.10, and explicit exclusion of a display-only term. |
| Search latency | 0.49 ms median and 2.02 ms P95 across 80 warm local queries. Latency covers the retriever and database round trip over the Unix socket. |
| Row payloads | 67,521 bytes for the initial large channel’s video, playlist, membership and job row payloads. Indexes, filesystem pages, backups and independent resource revisions are excluded. |
| Failure recovery | Rate-limit recovery resumed at the saved video step with an 81.25 ms local completion after advancing a simulated five-second wait. The tests covered timeout abort, expired lease recovery, quota exhaustion, revocation, mid-job disconnection and purge. |
| Authorization and network | Same-institute staff, cross-institute, batch, current enrollment, course context, permission and draft checks passed. The measured clean run used 65 simulated quota units and made zero live YouTube requests. |

These measurements describe synthetic functional behavior and local performance. Live staging, production-scale retrieval, real channel behavior and actual browser playback remain unverified. [JSON benchmark evidence](evidence/phase-4b-local-results.json).

## Install, run and roll back

Use Node 22 and PostgreSQL 16. Install dependencies with `npm ci --prefix server` and `npm ci --prefix client` from the repository root. In a POSIX-compatible shell, provision a disposable local PostgreSQL database. On the tested Mac, `pgbin` resolved to the Homebrew PostgreSQL 16 binaries.

```sh
pgbin="$(brew --prefix postgresql@16)/bin"
fixture_dir="$(mktemp -d /private/tmp/mathlogs-4b.XXXXXX)"
mkdir "$fixture_dir/socket"
"$pgbin/initdb" -D "$fixture_dir/data" -U phase_fixture -A trust
"$pgbin/pg_ctl" -D "$fixture_dir/data" -l "$fixture_dir/postgres.log" \
  -o "-p 55442 -c listen_addresses='' -c unix_socket_directories=$fixture_dir/socket" start
"$pgbin/createdb" -h "$fixture_dir/socket" -p 55442 -U phase_fixture phase4b_fixture

export DATABASE_URL="postgresql://phase_fixture@localhost:55442/phase4b_fixture?host=$fixture_dir/socket"
cd server
./node_modules/.bin/prisma migrate deploy
./node_modules/.bin/prisma generate
./node_modules/.bin/tsc --noEmit
YOUTUBE_TEST_DATABASE_URL="$DATABASE_URL" REDIS_URL=redis://127.0.0.1:1 \
  JWT_SECRET=phase4b-fixture-only GEMINI_API_KEY=fixture-key NODE_ENV=test \
  node --import tsx --test tests/youtubeConnector.test.ts tests/youtubeConnector.postgres.test.ts
cd ../client
VITE_LEARNING_LIBRARY_ENABLED=true VITE_LEARNING_YOUTUBE_ENABLED=true \
  npm run test:run -- src/pages/LearningLibrary.test.tsx
VITE_LEARNING_LIBRARY_ENABLED=true VITE_LEARNING_YOUTUBE_ENABLED=true npm run build
```

For interactive use, use existing local synthetic institutes and set `LEARNING_LIBRARY_ENABLED=true`, `LEARNING_LIBRARY_ALLOWED_INSTITUTES=<synthetic IDs>`, `LEARNING_YOUTUBE_MODE=fixture` and `LEARNING_YOUTUBE_WORKER=true` on a nonproduction server. Keep the client flags above on. Register `@mathlogs-fixture-a` for the large paginated channel or `@mathlogs-fixture-b` for the smaller one, use a fictional permission reference, then select **Synchronize** and **Refresh status**. The server rejects `official` mode and fixture access under production. Re-run the local benchmark on a fresh database to obtain an uncontaminated daily quota total. Stop the disposable server with `"$pgbin/pg_ctl" -D "$fixture_dir/data" stop`.

To roll back locally, disconnect fixture channels while the connector is active, verify metadata removal, then set `LEARNING_YOUTUBE_MODE=disabled` and `LEARNING_YOUTUBE_WORKER=false` and rebuild with `VITE_LEARNING_YOUTUBE_ENABLED=false`. The Phase 4A library flags can remain active. For an urgent shutdown, disable access first and reconcile any pending background deletion in the isolated database. Leave the additive migration in place through a code rollback. Older Phase 4A readers already exclude synchronized video sources. Remove connector tables or added fields only under a reviewed migration after verifying that backups and independent library references are handled.

## Files changed in Phase 4B

| Area | Files |
| --- | --- |
| Prisma and runtime | `server/prisma/schema.prisma`, `server/prisma/migrations/20261125130000_youtube_connector/migration.sql`, `server/.env.example`, `server/src/index.ts` |
| Access and library | `server/src/middleware/auth.ts`, `server/src/routes/learningLibraryRoutes.ts`, `server/src/services/learning/contract.ts`, `server/src/services/learning/library.ts`, `server/src/services/learning/retrieval.ts` |
| Connector | `server/src/services/youtube/fixture.ts`, `server/src/services/youtube/mapping.ts`, `server/src/services/youtube/official.ts`, `server/src/services/youtube/provider.ts`, `server/src/services/youtube/sync.ts`, `server/src/services/youtube/videoPolicy.ts` |
| Web | `client/src/features/learning-library/api.ts`, `ResourceEditor.tsx`, `VideoPlayback.tsx`, `YouTubeChannels.tsx` in the same directory, and `client/src/pages/LearningLibrary.tsx`, `StudentResources.tsx` |
| Tests | `server/tests/youtubeConnector.test.ts`, `server/tests/youtubeConnector.postgres.test.ts`, `client/src/pages/LearningLibrary.test.tsx` |
| Documentation | This report, `YOUTUBE_CONNECTOR_POLICY.md`, `YOUTUBE_LIVE_VALIDATION_PLAN.md`, `evidence/phase-4b-local-results.json`, and `docs/ai-transformation-progress.md` |

The auth change rejects a signed token with no account ID before a database query. It protects the teacher route when a student portal token is sent to it. The Phase 4A revisions and earlier branch work remain in place.

## Acceptance and next gates

The local acceptance checks cover synthetic multi-institute registration and synchronization, explicit teacher classification and publication, scoped student reads, approved-player rendering with mocked props, provider denial cases, auditable removal and regression of the existing library. Phase 4C inputs may include only synthetic and authorized independent teacher content. Keep model evaluation separate from the 4B fixture benchmark.

Before live integration, verify staged isolation and private R2, approve connector terms and commercial use, verify channel control and the credential path, add reviewed transport and revocation wiring, validate real player/privacy behavior and test cleanup and load using the [live validation plan](YOUTUBE_LIVE_VALIDATION_PLAN.md).

Suggested commit `feat: add fixture-gated YouTube channel integration`.
