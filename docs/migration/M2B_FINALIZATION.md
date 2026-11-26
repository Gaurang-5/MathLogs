# M2B authentication finalization

The accepted synthetic baseline starts at `68b2061246da568618ce6fb70f6700e1bbe7c3b5` on `migration/python-backend`. The [28-file inventory and accepted evidence](evidence/m2b-local-results.json) cover that checkpoint. A separate finalization checkpoint preserves the follow-up code and sanitized evidence. The review found no credential signatures or real records in the milestone files. The PostgreSQL writer requires the isolated local fixture, and Express remains the sole production session authority.

## Compatibility and security

The [compatibility matrix](API_COMPATIBILITY_MATRIX.md) records the differences sent to Integration. The local harness passed 39 Express and 39 FastAPI HTTP assertions. It used the actual handlers, equivalent synthetic database records and in-memory email and WhatsApp delivery mocks. Neither runtime set cookies in the exercised paths. The [sanitized results](evidence/m2b-finalization-results.json) record status codes, field names, cache observations, database assertions and timing data.

Both runtimes passed staff and learner OTP login, scoped account selection, Basic account signup, invite activation, privileged reauthentication, session revocation, and support-session start and end. The harness verified setup preferences and support audit rows in PostgreSQL. It checked the Express support ticket list with an active support token and again after the session ended. FastAPI's internal support authorization was tested against an unrelated tenant and a terminated session.

The accepted tests exercise atomic refresh rotation, concurrent replay rejection, revocation, tenant checks, support-token scope and live browser-client session recovery utilities. Additional PostgreSQL assertions cover expired database sessions, current-role changes, invalid token purposes, OTP expiry and throttling, delivery failure and retry, unauthorized onboarding and consumption of reauthentication proof by the issuing session. The focused fixture changes clear failed OTP deliveries and consume undelivered privileged challenges. Both recovery paths return errors without provider details.

Ordinary FastAPI OTP abuse limits are in process and need a shared durable policy for a multi-worker service. Express reauthentication binds the administrator and action class. FastAPI also binds the issuing session. Integration should review that boundary, the shorter learner session, setup recovery and signup ownership fields before approving any routing change.

## Validation and performance

The final run passed **17 tests**, including **11 PostgreSQL tests**. Ruff, formatting, strict mypy and the offline lockfile check passed. PostgreSQL 16.10 schema parity verified 38 migrations, 84 relations and 29 mapped columns. Two new expiry assertions initially used local time in UTC columns. The final run used explicit UTC fixture timestamps. Both fixture clusters stopped, and Integration received the slot release with 8.57 GiB free.

The [original report](M2B_LOCAL_AUTHENTICATION.md) preserves the staff login P50 of 64.987 ms for Express and 52.956 ms for FastAPI. The follow-up measured authenticated profile reads on the same host. Each runtime used an equivalent bcrypt-cost-10 account, eight warm-up requests and three 24-request trials per concurrency level. The table reports the median trial statistic for each metric. The small per-trial sample puts P99 at the maximum. Both runtimes completed all 216 measured requests without errors.

| Concurrency | Express P50 / P95 / P99 ms | FastAPI P50 / P95 / P99 ms | Express / FastAPI requests per second |
| --- | --- | --- | --- |
| 1 | 1.734 / 2.514 / 3.335 | 1.627 / 2.108 / 2.307 | 536 / 581 |
| 4 | 2.875 / 5.088 / 5.905 | 2.931 / 4.236 / 4.656 | 1,155 / 1,211 |
| 8 | 5.928 / 20.056 / 26.712 | 5.519 / 9.857 / 16.861 | 874 / 1,062 |

At concurrency eight, the median per-trial process CPU was 29.5 ms for Express and 18.3 ms for FastAPI. Express sampled RSS was 200 MiB and FastAPI high-water RSS was 85 MiB. The benchmark covers authenticated profile reads on local fixtures. Application-wide performance remains unmeasured.

## Linux export and staging

The [68-file export manifest](evidence/m2b-linux-export-manifest.json) records the archive SHA-256 and every file's SHA-256, Git blob and mode for comparison with the finalization checkpoint. The export contains the foundation workflow, Python application and tests, pinned language and dependency inputs, Prisma schema and 38 SQL migrations. The package excludes product Git history, provider integrations, Express and client application code, and operational evidence. The migration bytes match the successful M2A manifest.

The proposed job runs on Ubuntu 24.04 with Node 22, Python 3.13.14, uv 0.11.23 and PostgreSQL 16. It uses locked dependencies, read-only repository permissions and a disposable database. The workflow pins all three official actions by commit SHA, disables checkout credential persistence and disables dependency caches. The runner installs PostgreSQL from its configured package repository. The 15-minute job costs at most $0.09 before included usage. The [prior M2A run](https://github.com/Gaurang-5/MathLogs-CI/actions/runs/45739066889) covers the earlier snapshot. Private upload and one manual dispatch depend on Integration approving the exact final package. [GitHub runner pricing](https://docs.github.com/en/billing/reference/actions-runner-pricing)

| Readiness gate | Status at checkpoint |
| --- | --- |
| M2B local synthetic behavior | **GO**. The expanded tests and both HTTP suites passed and the founder accepted their scope. |
| Linux foundation verification | **Pending**. Integration must approve the exact private export and dispatch. The hosted job must pass. |
| Client and shared contracts | **Pending**. Integration must settle recovery, learner expiry during an assessment, privileged authorization, distributed throttling, and Marketplace ownership and listing semantics. |
| Staging | **NO-GO**. Requires founder authorization for an isolated Linux host, a named operator and cleanup owner, private access controls, synthetic PostgreSQL, mocked providers, client recovery checks and rollback verification. |
| Production auth cutover and M3 | **NO-GO**. Express continues to issue production sessions. |

## Follow-up file inventory

Integration's first snapshot had nine paths. The later snapshot had ten after `m2b-finalization-results.json` was written. Git confirmed six tracked modifications and four new files before the workflow was hardened. Pinning the Actions and disabling credential persistence and caches added one tracked path, bringing the final checkpoint to eleven files.

| Area | Paths |
| --- | --- |
| Delivery failure and retry | `backend/mathlogs/identity.py`, `backend/mathlogs/super_auth.py` |
| Real HTTP fixture harness | `backend/scripts/identity_parity.py`, `backend/scripts/express_auth_fixture.cjs`, `backend/scripts/python_auth_fixture.py` |
| PostgreSQL authentication regressions | `backend/tests/test_auth.py` |
| Private Linux workflow hardening | `.github/workflows/python-foundation.yml` |
| Compatibility and results | `docs/migration/API_COMPATIBILITY_MATRIX.md`, `docs/migration/M2B_FINALIZATION.md`, `docs/migration/evidence/m2b-finalization-results.json`, `docs/migration/evidence/m2b-linux-export-manifest.json` |
