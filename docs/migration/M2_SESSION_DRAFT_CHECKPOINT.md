# Learner sessions and unsent answers, 27 November 2026

This local checkpoint adds durable learner revocation, preserves unsent pinned-quiz answers, and closes Integration's fresh-tab receipt finding. Express remains the production authority. No shared schema, production configuration, remote deployment or provider was changed.

## Implemented behavior

- With `LEARNER_SESSIONS_ENABLED=true`, Express issues one-hour learner JWTs carrying a random session ID. The proposed table binds each session to the learner and institute with a composite foreign key. Missing, revoked, expired or mismatched sessions are rejected. The flag defaults off; existing issuance remains unchanged while disabled.
- Protected student portal and intelligence routes check durable sessions. Assessment admission, recovery, visuals, operations and receipt reads hold session row locks through their transaction. Revocation waits for an admitted operation to commit, then prevents subsequent operations. The expiry check runs again after acquiring locks.
- `POST /api/student-portal/logout` revokes the current session. The learner dashboard calls it for session-bearing credentials and clears cached dashboard data after success. Network or persistence failures leave logout retryable instead of claiming server revocation succeeded. Persistence failures return `503 SESSION_UNAVAILABLE`; `401` is reserved for rejected credentials. This is current-session revocation, not an all-device or staff revocation interface.
- Python can read the same session contract behind `MATHLOGS_LEARNER_SESSIONS_ENABLED`. In that mode its learner issuance paths return unavailable before consuming proofs; Express is the only issuer. The fixture verifies Python's reader using its restricted auth role. Proposed production grants still need review.
- A tab stores unsent answers, original revision/generation and pending operation IDs in session storage, scoped by institute, learner, quiz and attempt. Credentials and writer keys are excluded. Every mount gets a new writer key. Reload and OTP recovery show accepted answers separately from the draft; takeover and an explicit restore-or-discard choice are required. Restored edits receive new operation IDs, while superseded IDs remain in the draft history. The server still rejects stale revisions and generations.
- A committed receipt is returned from `/attempts/current` before reading question pins. Fresh tabs therefore recover submission acknowledgment even with missing content or no adapter. Active content recovery continues to fail closed.

## Verification

The reproducible `backend/scripts/assessment_acceptance.sh` creates a fresh private Unix-socket PostgreSQL fixture, replays the 38 existing Prisma migrations, applies the two proposals only there, runs verification and stops the cluster.

- 80 Python tests passed against PostgreSQL; Ruff, formatting and strict mypy passed on 41 files.
- Seven assessment service/PostgreSQL tests and three HTTP/session tests passed. The concurrency test observes PostgreSQL blocking revocation behind an admitted transaction, then verifies denial after revocation. Scope mismatch, expired rows, invalid claims, logout and protected-route denial are covered.
- The Chromium journey passed: unsent answers and the pending save ID survive OTP; reload requires explicit takeover and restoration; restored answers are accepted; stale writers fail; lost submit responses recover the same receipt; a fresh tab sees that receipt without content pins; legacy preview/start still work for authenticated enrolled learners.
- Eight focused client tests passed. Server TypeScript passed. Client diagnostics match the existing 130-diagnostic baseline after normalizing shifted line numbers.

The fixture blocked ten external browser requests. Redis used the existing disconnected fallback. These checks are not provider, production-load or complete legacy-regression evidence. Native review agents returned preliminary findings, then stopped with runtime errors; they did not provide a completed independent sign-off.

Integration accepted fresh-tab receipt recovery for the tested local scope after reviewing the eligibility and ownership checks and independently running seven source tests, with two PostgreSQL cases gated off. Integration also found that the logout route classified all revocation failures as `401`, allowing the client to exit while a session remained usable. The route now distinguishes persistence failures. A PostgreSQL trigger regression fails the revocation UPDATE after successful admission, verifies `503` and continued receipt access with the same bearer, then removes the injected failure and verifies successful logout followed by `401`. This scoped review does not close M2 or authorize shared activation.

## Remaining acceptance and migration work

M2 is not closed for shared activation. Integration must review the session proposal together with publication/revision persistence and restricted grants. The public guest quiz flow still issues its older credential and is deliberately rejected by the enabled session guard; it needs an explicit, quiz-scoped guest contract before this flag can cover production. Legacy portal routes perform admission checks but do not hold a session lock through every downstream database or Redis operation. The stronger transaction fence is currently implemented for the pinned assessment service. Those boundaries must be resolved before claiming universal in-flight revocation.

The persistent assessment implementation is still TypeScript. Python's session reader does not by itself migrate quizzes. M3 remains the next domain milestone after M2 acceptance: institute, teacher, batch, learner and enrollment contracts, followed by M4 assessments, M5 finance and M6 providers/workers. Local implementation can proceed within the authorized full migration scope; shared activation, publication and production cutover retain their review gates.

A language change alone is not evidence of lower cost, faster responses or better reliability. Each domain needs an Express comparison, current-role and tenant checks, realistic resource measurements and a tested rollback before ownership transfers. A founder-operated frontend demonstration remains outstanding.
