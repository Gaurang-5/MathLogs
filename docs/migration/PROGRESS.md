# Backend migration progress

## M2 local session and draft checkpoint, 27 November 2026

Durable Express-issued learner sessions, current-session logout, transactional assessment revocation, scoped unsent-answer recovery and fresh-tab receipt recovery are implemented behind disabled-by-default gates. Validation passed 80 Python tests, ten assessment/session tests, eight client tests and the expanded Chromium journey. M2 shared acceptance remains open for the composed schema, persistent publication adapter, public guest compatibility and legacy in-flight revocation. [Implementation, evidence and remaining boundaries](M2_SESSION_DRAFT_CHECKPOINT.md).

## Full migration resumed: M2 receipt recovery, 27 November 2026

The founder authorized the full backend migration, starting with M2 closure. Source review confirmed 27 isolated Python API registrations and a default-off Express/Prisma assessment candidate. Receipt-only recovery now survives unavailable content while preserving current learner eligibility and attempt scope. Local validation passed 77 Python tests, eight assessment service/HTTP tests and the pinned learner Chromium journey. M2 remains open for durable learner-session revocation, pending-edit recovery, persistent publication integration and shared acceptance. See the [source review, remaining roadmap and reproduction steps](RESTART_REVIEW_2026_11_27.md). Production remains on Express.

## M2B local validation - 26 November 2026

The founder authorized local M2B and deferred remote staging. Local tests passed 15/15, including nine with PostgreSQL. The staff HTTP comparison and React/Expo loopback checks passed. Prisma migration history and Express production ownership are unchanged. The M2A private Linux result has been preserved. M2B Linux execution and remote staging are pending. M3 and production remain NO-GO. [Local implementation, compatibility exceptions and gates](M2B_LOCAL_AUTHENTICATION.md) · [Local results](evidence/m2b-local-results.json)

## M2A complete - 26 November 2026

M2A was completed in the dedicated `migration/python-backend` worktree after recovery. Local Python and PostgreSQL verification passed again. The original fee failures were reproduced and the corrected fixture passed in a temporary copy. The review patch remains unapplied. Synthetic bcrypt and JWT interoperability passed at the library level. M2B is NO-GO pending Linux CI, authorized staging prerequisite verification and explicit approval. Express retains all existing authentication ownership. [Readiness and reproduction](M2_READINESS_ASSESSMENT.md) · [Actual results](evidence/m2-local-results.json)

## M1 complete locally - 26 November 2026

The authorized isolated foundation is implemented in `backend/`. Local GO; isolated staging CONDITIONAL GO; M2 CONDITIONAL GO for planning only, with implementation awaiting explicit approval; production NO-GO. Nine foundation tests pass with real PostgreSQL, Ruff/format/mypy pass, and all 38 migrations match the ledger. Four projections (29 columns) are verified; five drift tables are isolated. The original fee suite remains 7 passing/2 failing, with 9/9 in a temporary fixture-corrected control. Frontend diagnostics remain 136 by file/code/message. No deployment or M2 implementation occurred. [M1 report and reproduction](M1_PYTHON_FOUNDATION.md) · [Exact changed-file inventory and evidence](evidence/m1-local-results.json).

The M0 decision below is retained as historical context; the user's M1 instruction supplied approval to proceed with the local foundation.

**M0 complete for the local audit. M1 decision is CONDITIONAL GO for an isolated Python foundation only.** The foundation can start after the owner approves the next phase and selects a reviewed worktree snapshot. Require a reproducible Linux Python 3.13 build, explicit fixture-only configuration and the PostgreSQL baseline in CI. Track the fee tests and web type diagnostics from that snapshot. Neither staging access nor a working production provider is needed to start an isolated health and schema foundation.

| Verification | M0 evidence |
| --- | --- |
| Source inventory | 280 explicit method/path or regex registrations. Route bindings, middleware and inherited mounts are recorded. API parity needs per-operation fixtures. |
| PostgreSQL | 38 Prisma migration directories applied to fresh UTF-8 PostgreSQL 16.10. Schema and migration ledger matched after restore into another isolated UTF-8 database. Five table differences between replay and Prisma model were recorded. |
| Python | CPython 3.13.14 and uv resolved the candidate pins. SQLAlchemy reflection, async Psycopg/SQLAlchemy, FastAPI, OpenAPI and HTTPX passed the disposable smoke probe. |
| Targeted legacy server | Under Node 22.23.5, 83 passed and 2 failed. Both failures are fee authorization positive cases expecting HTTP 200 and receiving 403. An earlier Node 26 run also hit an import error in an earlier Copilot source state. The later Node 22 run imported the app and passed the month-coverage suite. Preserve both observations in the run record. |
| PostgreSQL legacy fixtures | 38 passed across bulk marks, library, YouTube, retrieval and Copilot on separate fresh fixture snapshots. The YouTube/retrieval tests used their required local socket paths. |
| Web diagnostics | Node 22 compiler run had 136 TypeScript diagnostics. The preceding phase reported 135. Use the captured list as this snapshot's diagnostic baseline and compare codes and locations once the intended source is frozen. |
| Heroku | Local deployment files and the configured remote were inspected. Read-only stack/buildpack commands required a Heroku login. Live app configuration, staging validation and extension availability remain pending. |

[Validation results](evidence/validation.md) · [Web diagnostic baseline](evidence/web-typecheck.txt) · [Architecture decisions](ARCHITECTURE_DECISIONS.md) · [M0 to M10 roadmap](MIGRATION_ROADMAP.md)

## Risk register

| Priority | Risk and control | Gate |
| --- | --- | --- |
| High | Schema drift affects fee deletion, generated FTS and billing defaults/indexes. Review the installed catalog, preserve migration SQL and test seed/restore in isolated environments. | M1 mapping, M5 finance, M7 FTS |
| High | Tenant scope, stale roles and ownerless exam paths can break silently. Run negative authorization and historical mark tests before moving routes. | M2 to M4 |
| High | Double payment, message or object lifecycle effects during coexistence. Rehearse ownership switches, reconciliation and blocked replays. | M5, M6, M8 |
| High | Provider, R2 or AI gates may be activated accidentally. Keep synthetic/mocked providers and documented allowlists, retention and consent controls. | M6 to M8 |
| Medium | Dirty worktree and moving fixture code obscure regression attribution. Preserve local work, record the frozen source and track exact failure and diagnostic identities. | M1 |
| Medium | Heroku monorepo artifact, pool headroom and client compatibility need staging evidence. Validate build root, route/queue routing, rollout and rollback independently. | M1 design, M8 rehearsal |

## Changed-file inventory

- Architecture, audit and boundary decisions. [Final technology stack](FINAL_TECH_STACK.md), [current system audit](CURRENT_SYSTEM_AUDIT.md), [target architecture](TARGET_ARCHITECTURE.md), [architecture decisions](ARCHITECTURE_DECISIONS.md)
- Compatibility and migration plans. [API compatibility](API_COMPATIBILITY_MATRIX.md), [database strategy](DATABASE_MIGRATION_STRATEGY.md), [authentication](AUTHENTICATION_COMPATIBILITY.md), [workers](WORKER_MIGRATION_PLAN.md), [AI modules](AI_MODULE_MIGRATION_PLAN.md), [C++ strategy](CPP_NATIVE_ENGINE_STRATEGY.md)
- Delivery and safety. [Performance plan](PERFORMANCE_BENCHMARK_PLAN.md), [security requirements](SECURITY_REQUIREMENTS.md), [deployment](DEPLOYMENT_STRATEGY.md), [rollback](ROLLBACK_PLAN.md), [roadmap](MIGRATION_ROADMAP.md), [acceptance](ACCEPTANCE_CRITERIA.md), this progress record and [generated evidence](evidence/validation.md)
- Existing AI documents updated with migration context. [Architecture](../../MATHLOGS_AI_ARCHITECTURE.md), [progress](../ai-transformation-progress.md), [implementation roadmap](../ai-transformation/IMPLEMENTATION_ROADMAP.md)

Suggested commit message

```text
docs(migration): audit MathLogs and define the Python backend roadmap
```
