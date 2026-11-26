# M2B local authentication validation

26 November 2026. The founder deferred remote staging until after local implementation and kept the staging gate for acceptance and any production transition. This work is based on `22f95d95fa88c619c03cecd8ab43c57a0a321d91` in the dedicated backend worktree. Express continues to own production authentication and sessions. The Python endpoints require explicit local fixture configuration. [Historical M2A readiness assessment](M2_READINESS_ASSESSMENT.md) · [M2A Linux evidence and checksums](evidence/m2a-linux-results.json) · [Export manifest](evidence/m2a-linux-export-manifest.json)

## Scope and decisions

| Gate | Decision |
| --- | --- |
| A. Local FastAPI authentication | **GO** for the implemented synthetic fixture scope. |
| B. Cross-runtime authentication compatibility | **CONDITIONAL GO**. Staff login, profile read and update, refresh, logout and password change passed the real HTTP comparison. OTP, onboarding and privileged support have FastAPI fixture coverage and still need cross-runtime staging acceptance. |
| C. Multi-tenant authorization | **GO** for the local policies and tested routes. Staging verification remains required before using them with real tenants. |
| D. Linux CI readiness | **CONDITIONAL GO**. The approved M2A snapshot passed Linux Actions. This worktree enables the auth fixture in the workflow. The updated M2B snapshot has not run on Linux CI. |
| E. Remote staging readiness | **NO-GO** pending an authorized isolated host, credentials, a staged auth rollout and verification. |
| F. M3 implementation | **NO-GO**. M3 remains outside the approved scope. |
| G. Production authentication cutover | **NO-GO**. Requires verified M2B Linux CI, staging and security sign-off, a session handover plan and separate approval. |

The [endpoint inventory](evidence/m2b-endpoint-ownership.csv) lists the local routes. Staff and learners have distinct token purposes. The support credential resolves a scoped principal and cannot pass a staff authorization check. Existing tenant, role, enrollment and session state is checked at use. The authorization policies require institute ownership before batch or exam permissions, including ownerless exams. Staff profile edits derive tenant identity from the active session.

The separate fixture writer requires an owned 0700 Unix socket, the correct database name and a matching random isolation marker. The default app uses its read-only role. Even with auth enabled, staging and production cannot start the writer. The readiness endpoint checks both pools when auth is enabled. The fixture role cannot update staff role, institute status or recovery email and cannot access fee or learning data. Prisma remains the only schema migration authority. The auth-specific SQL projections were checked against real PostgreSQL column types, uniqueness and role grants. No Prisma schema, migration history, Node application, client or fee code changed.

Bcrypt verification preserves the legacy 72-byte truncation rule for valid UTF-8. New passwords must fit the bound. Work runs off the event loop with bounded concurrency. JWT verification uses HS256, required time claims and token-purpose validation. Refresh secrets have the existing 80-character wire shape and are stored hashed in the Python fixture. The refresh record binds to session, tenant, role and password version. Rotation and revocation use transactions, and the test suite exercises concurrent refresh and rollback when replacement issuance fails. Current account membership changes invalidate earlier credentials. Missing/incorrect login inputs are indistinguishable, and a recovery-address change needs separate verification. Logs use allowlisted events and fixture tests check redaction. OTP delivery is an injected fixture sink and no provider is configured.

## Compatibility review

- The actual Express client and the FastAPI client used separate freshly migrated databases with equivalent fictional staff fixtures. They matched login/profile/refresh/logout response shapes, the profile update payload, password-change shape, missing-bearer behavior, absence of cookies, known bad-password status, suspension status, refresh replay denial and observed durable revocation. Node-signed staff access was accepted by FastAPI with corresponding local session state. The Node verifier accepted a FastAPI access token using the synthetic key. Express raw refresh records and FastAPI hashed refresh records are separate formats and were never transferred.
- Deliberate differences include generic 401 for unknown users, `Cache-Control: no-store`, same-session logout, same-session and same-action super-admin reauthentication, one-use OTP and setup proof, no learner details before proof, and recovery-email changes requiring separate verification. Only an institute admin may update the institute profile through this local endpoint. Different policy or status behavior needs review before routing users to FastAPI.
- Supported local entry points cover staff passwords, OTP sign-in and selection, learner OTP and account selection, phone signup, setup invite lookup, resend and activation, super-admin step-up, session revocation and support-session start/end. Express retains public bootstrap admin creation, business marketplace registration, public quiz guest registration and routes outside local scope. No standalone password-reset or parent-account workflow was found. Password change and the existing OTP-based sign-in are the supported account access paths. Billing-credit rollover and wider super-admin action classes remain with their Express business routes.
- The React API wrapper used the real FastAPI HTTP endpoints for login, stored bearer, refresh, replay rejection, logout and 403 handling. The real Expo recovery coordinator exercised expiry, a single refresh for concurrent requests, pair persistence and post-logout invalidation through live loopback endpoints. The harness supplies in-memory storage. Full browser UI and physical-device staging remain pending. Four React and ten Expo tests also passed. The web compiler retained the same 137 diagnostic identities as M2A.
- The fee fixture correction remains a separate Integration change. M2B did not consume it. The unrelated enrollment-flow balance failure (1000 observed, 1250 expected) stays outside authentication scope.

## Actual results

The final fresh PostgreSQL run passed **15 tests**, including **9 tests that use real PostgreSQL**. Ruff, format, strict mypy and lockfile checks passed. PostgreSQL 16.10 replayed all 38 Prisma migrations against each fresh cluster. The catalog contained 84 tables, with 29 mapped columns and the additional auth projections verified. The harness used Python 3.13.14 and Node 22.23.5 on macOS arm64 with local Unix sockets and loopback HTTP. Both fixtures were stopped.

The benchmark is a small comparison on the same host, with equivalent synthetic fixtures, bcrypt cost 10 and no active production services. It compares the implemented handlers, whose authorization and query strategies differ. Nearest-rank P99 equals the maximum in samples this small. Query counts are Prisma query events versus SQLAlchemy cursor executions, excluding the latter's driver pre-ping and handshake. Express RSS is sampled and Python RSS is high-water. These measurements do not establish application-wide speed.

| Workload | Requests | Express P50 / P95 / P99 ms | FastAPI P50 / P95 / P99 ms |
| --- | ---: | ---: | ---: |
| Login | 6 | 64.987 / 123.320 / 123.320 | 52.956 / 53.060 / 53.060 |
| Profile and authorization lookup | 30 | 1.964 / 3.076 / 3.248 | 1.429 / 1.821 / 4.370 |
| Refresh | 12 | 2.928 / 4.480 / 4.480 | 2.601 / 3.410 / 3.410 |
| Same-account login, four concurrent | 8 | 255.026 / 321.613 / 321.613 | 56.069 / 107.295 / 107.295 |
| bcrypt verification | 12 | 60.614 / 85.494 / 85.494 | 50.813 / 52.471 / 52.471 |
| JWT verification | 200 | 0.022 / 0.046 / 0.179 | 0.021 / 0.027 / 0.029 |

The concurrent run delivered 15.6 requests/s for Express and 49.3 requests/s for FastAPI, with around 194 MiB and 84 MiB of process RSS respectively. [Full results, CPU, query counts and exact changed-file inventory](evidence/m2b-local-results.json)

## Reproduction

Use the backend worktree, Node 22, the existing client/server installations and PostgreSQL 16 tools. The parity harness expects the generated Prisma client in `server/node_modules` and Vite Node from the existing client lockfile. Its launchers verify separately provisioned fixture identity and bind to loopback. Run from `backend/`:

```bash
uv sync --locked
uv lock --check
.venv/bin/ruff check .
.venv/bin/ruff format --check .
.venv/bin/mypy

# macOS example. On Ubuntu adjust M1_POSTGRES_BIN to the system PG16 binaries.
export M1_POSTGRES_BIN=/opt/homebrew/opt/postgresql@16/bin
py_fixture=$(M2_AUTH_FIXTURE=1 bash scripts/postgres.sh start)
trap 'bash scripts/postgres.sh stop "$py_fixture"' EXIT
js_fixture=$(bash scripts/postgres.sh start)
trap 'bash scripts/postgres.sh stop "$py_fixture"; bash scripts/postgres.sh stop "$js_fixture"' EXIT
source "$py_fixture/env"
export MATHLOGS_ENVIRONMENT=test
.venv/bin/pytest -q
.venv/bin/python -m scripts.schema_check
.venv/bin/python -m scripts.auth_parity --express "$js_fixture" --python "$py_fixture"
```

The local runner can enable auth with `MATHLOGS_AUTH_ENABLED=true` and a separate synthetic `MATHLOGS_AUTH_SIGNING_KEY` of at least 32 bytes. OTP requests require a fixture sink supplied to `create_app`. No credentials or raw logs belong in migration evidence.

Suggested commit message `feat(auth): add isolated MathLogs authentication and authorization`.
