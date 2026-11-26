# M1 Python foundation

26 November 2026. Local implementation on `codex/expo-app`, base commit `a86a36b`, with an existing dirty worktree. M1 adds `backend/` alongside Express. M2 has not started. No production or staging service was accessed.

The application serves `GET /livez`, `GET /readyz` and `GET /version` on loopback port 8001. Readiness returns 503 when the isolated database is unavailable; liveness remains independent. All 280 inventoried legacy registrations retain Express ownership. Existing client contracts, teacher interfaces and Phase 4A-5 work are unchanged by this task.

## Decisions

| Gate | Decision | Remaining work |
| --- | --- | --- |
| A. Local foundation | GO | Nine foundation tests pass with real PostgreSQL; reviewed projections and locked dependencies work locally. |
| B. Isolated staging foundation | CONDITIONAL GO | Requires explicit staging authorization, a verified Linux CI result and a private Unix-socket fixture host. The current runtime deliberately cannot connect to hosted TCP databases. |
| C. M2 authentication and authorization | CONDITIONAL GO for planning only | Obtain explicit M2 approval; freeze the parallel worktree; capture synthetic legacy token/password/session contracts, tenant-denial cases and ownership policy. Review credential-column grants before any auth implementation. |
| D. Production | NO-GO | No authentication/business parity, deployment rehearsal, hosted database support, provider validation or production load evidence. |

## Structure and extension points

`mathlogs/main.py` owns the factory, lifespan, dependency injection and operational routes. `settings.py` validates configuration; `database.py` owns asynchronous Psycopg connections, SQLAlchemy sessions and explicit transactions. `models.py` contains four reviewed read projections. `contracts.py` handles selected wire conventions, and `http.py` bounds requests and emits sanitized structured logs. No future-domain skeletons were generated.

The pool belongs to one application lifespan; sessions are never shared globally. Each new physical connection validates the fixture identity before entering the pool. Shutdown disposes the engine. An unavailable database does not prevent the liveness process from starting. Future domain modules must receive a session and use an explicit transaction for writes.

No integration SDK is initialized. HTTPX is available for future adapters, which must accept an injected transport, explicit timeouts and an authorized destination. Sentry may later consume only the allowlisted operational fields described in the security report. There is no live exporter or DSN setting. FastAPI native tracing, metrics, logs and automatic telemetry configuration are explicitly disabled.

## Locked environment

Python 3.13.14; uv 0.11.23; FastAPI 0.165.0; Uvicorn 0.54.0; SQLAlchemy 2.0.58; Psycopg binary 3.3.9; Pydantic 2.14.4; pydantic-settings 2.16.3; HTTPX 0.28.1. Development: pytest 9.2.0, Ruff 0.17.6 and mypy 2.4.1. PostgreSQL validation used 16.10. The lock records transitive packages. No heavyweight ML or C++ build dependencies were added. Runtime-only installation is `uv sync --locked --no-dev`.

## Reproduce locally

Prerequisites: uv 0.11.23, Node 22 and PostgreSQL 16 binaries. Run from the repository root. An existing `server/node_modules` can be reused; otherwise install its lockfile with `npm ci --prefix server --ignore-scripts`. No global Python packages are needed.

```bash
cd backend
uv sync --locked
# macOS Homebrew; on Linux use /usr/lib/postgresql/16/bin
export M1_POSTGRES_BIN=/opt/homebrew/opt/postgresql@16/bin
fixture=$(bash scripts/postgres.sh start)
source "$fixture/env"
export MATHLOGS_ENVIRONMENT=test
uv run --locked ruff check .
uv run --locked ruff format --check .
uv run --locked mypy
uv run --locked pytest -q
uv run --locked python -m scripts.schema_check
uv run --locked python -m scripts.benchmark
# Start the operational API; stop with Ctrl-C before stopping PostgreSQL.
uv run --locked python -m mathlogs
bash scripts/postgres.sh stop "$fixture"
```

The start script creates a fresh cluster, disables TCP and applies copied Prisma migrations in an environment stripped of application credentials. It prints the fixture directory only after provisioning succeeds. Keep the generated `env` local. `pytest -m 'not postgres'` runs the five unit groups alone; the full acceptance run requires the fixture and must have zero skipped tests.

For the legacy investigation, set `M1_NODE` to an installed Node 22 executable, then run `uv run --locked python -m scripts.legacy_checks`. It uses a temporary working directory, synthetic secrets, an unreachable database URL, mocked providers and a temporary fixture-only test copy. The original two failures remain expected and visible in its JSON output.

## CI and hosting

The separate `python-foundation.yml` workflow installs the lock, checks formatting/lint/types, provisions PostgreSQL 16, validates the catalog and runs pytest. It has read-only repository permissions and no deploy step or production secrets. Local macOS checks passed; the GitHub Linux job has not been executed from this session. Do not claim Linux or Heroku certification from the local result.

Before staging deployment, verify the actual Heroku stack and buildpack support, Python version and uv handling, monorepo build root, frontend Node build order and build artifact, Procfile web command and `$PORT`, release command ownership, separate background worker processes, connection limits per worker, config variables, and rollback with Express. The M1 CLI binds loopback and a private local fixture, so it is not a Heroku release artifact. No Procfile, buildpack, release or production configuration changed. Prisma must remain the only release-time schema writer.

## Validation and limits

Nine pytest groups pass, including four real-PostgreSQL groups; Ruff, formatting and strict mypy pass. The catalog contains 84 public tables including the Prisma ledger, 38 verified migrations, four authored projections and 29 mapped columns. The five drift tables are isolated, not silently repaired. Details and raw evidence: [schema report](M1_SCHEMA_PARITY_REPORT.md), [database configuration](M1_DATABASE_CONFIGURATION.md), [security and legacy investigation](M1_SECURITY_VALIDATION.md), [performance](M1_PERFORMANCE_BASELINE.md), [machine-readable results and exact inventory](evidence/m1-local-results.json).

The earlier 83 legacy passes and 38 AI PostgreSQL fixture passes remain M0 evidence; those complete suites were not rerun for M1. No whole-application or business migration success is claimed. No commit or deployment was made. Suggested commit message: `feat(backend): add isolated Python foundation for MathLogs`.
