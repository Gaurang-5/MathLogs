# M2A readiness assessment

This is the historical M2A assessment. The Linux gate for M2A later passed on the approved private Actions snapshot. The founder separately authorized local M2B while retaining the remote staging requirement for acceptance. See the updated [M2B decisions and local results](M2B_LOCAL_AUTHENTICATION.md).

26 November 2026. M2A is complete. **M2B implementation is NO-GO at this checkpoint.** The recovered M1 foundation is reproducible locally. The required GitHub Linux workflow has no run, no isolated staging host or staging authorization was supplied, and M2B requires separate explicit approval.

| Decision | Status | Evidence or gate |
| --- | --- | --- |
| A. M2 implementation readiness | NO-GO | Verify the approved Linux CI workflow and authorized staging prerequisites, resolve the selected scope and security decisions, then obtain explicit M2B approval. |
| B. Local FastAPI authentication | NO-GO | M1 operational endpoints only. The user authorized planning and synthetic probes. |
| C. Cross-runtime authentication compatibility | CONDITIONAL GO for continued verification | Synthetic bcrypt and HS256 library compatibility passed. Authentication routes, DB session behavior and client end-to-end parity are outstanding. |
| D. Isolated staging authentication | NO-GO | Host, owner, synthetic-data authorization, CI artifact and isolated service configuration are unverified. |
| E. M3 Core Educational Operations | NO-GO | M2B and scope/policy sign-off precede M3. |
| F. Production authentication cutover | NO-GO | Requires end-to-end policy, client, isolation, rollback and staged release evidence plus separate approval. |

## Environment and actual checks

The initially clean backend worktree was `/Users/gaurangbhatia/Projects/MathLogs-Backend`, branch `migration/python-backend`, HEAD exactly `aea5c784ca8faaf09628fc757ad52770958b52fb`. Only this worktree's source was edited. Dependency installs use dedicated directories. No large research artifacts were copied. Available volume space observed during the work fell from about 12 GiB to about 10 GiB. Installed directories measured roughly 147 MiB Python, 262 MiB server and 425 MiB client, excluding caches and APFS sharing.

The assigned PostgreSQL 16.10 cluster lives in the recovery runtime's backend directory. It uses port 55463 on the owned 0700 private socket `/private/tmp/mliso-20261126/backend`, with empty `listen_addresses` and a verified Unix connection. Configuration inspection found a local synthetic database URL with no embedded password, a fixture signing setting, and no production endpoint or provider credential variables in that file. Tests received a stripped environment with the Node database URL and signing value removed. The other assigned track ports are distinct. HTTP 8001 was free before testing and returned healthy liveness, readiness and version responses. The session stopped the API and dedicated database after validation.

| Check | Observed result |
| --- | --- |
| Python | uv 0.11.23 and CPython 3.13.14. Locked sync installed 34 platform packages. Existing backend lock unchanged. |
| Local M1 checks | 9 pytest groups passed with zero skips, including all four real PostgreSQL groups. Ruff and format passed. Strict mypy passed on 15 files. |
| Catalog | 38 Prisma migration checksums verified against source. 84 public tables, 4 mapped read projections and 29 verified mapped columns. |
| Legacy fee control | Originals 7 passed and 2 failed. Temporary one-line fixture control 9 passed, no changed assertions. Review patch applies cleanly and remains unapplied. |
| Existing mocked provider checks | 3 legacy Gemini tests and offline receipt probe passed. |
| Expo recovery | 10 existing synthetic tests passed using the Node test runner. |
| Web diagnostic baseline | 137 diagnostics. 136 prior file/code/message identities remain. The extra diagnostic is the pre-existing unused React import in the Phase 5B preview. Plain client npm ci failed on Vite/PWA peer metadata, and the locked install with legacy peers succeeded. No frontend change. |
| Crypto probe | Five bcrypt inputs matched each way at cost 10. Both verified approved HS256 samples. See the evidence for malformed/expired/wrong-key/algorithm and required-expiry checks. |

## Linux and authorized staging

The local workflow `.github/workflows/python-foundation.yml` specifies Ubuntu 24.04, Python 3.13, Node 22 and PostgreSQL 16. GitHub lists MathLogs CI/CD and CodeQL only. The API returns 404 for the Python workflow. Docker has no running local daemon. There is no verified Linux check for this checkpoint. The approved workflow must be made available through a separately reviewed branch publication or run on an authorized equivalent runner with recorded source SHA, logs and job outcomes. This turn's no-push boundary leaves the GitHub workflow unavailable.

The backend runtime is deliberately loopback and socket-only. Staging approval requires a named isolated host, owner, approved worktree/deployment SHA, Unix-socket database restricted to the designated service with synthetic-only data, authorized endpoint reachability, and an isolated key and provider sink. Verify database identity and access grants, health, no external messaging or telemetry, environment/socket settings, and rollback. Verify applicable deployment metadata and process/connection budgets before using a hosted deployment platform. No staging account or platform was queried.

## Reproduction

From the backend worktree root, use the dedicated runtime created during recovery. Do not start this cluster if another approved backend process is already using it.

```bash
runtime=/Users/gaurangbhatia/Projects/MathLogs-Recovery-Storage-20261126/runtimes/backend
(cd backend && UV_CACHE_DIR="$runtime/.cache/uv" uv sync --locked --no-python-downloads)
sh "$runtime/lifecycle.sh" start
trap 'sh "$runtime/lifecycle.sh" stop' EXIT
env -i PATH=/usr/bin:/bin:/opt/homebrew/bin M2_RUNTIME="$runtime" /bin/bash -c '
  set -e
  source "$M2_RUNTIME/environment.sh"
  unset DATABASE_URL JWT_SECRET
  export MATHLOGS_ENVIRONMENT=test
  cd backend
  .venv/bin/ruff check .
  .venv/bin/ruff format --check .
  .venv/bin/mypy
  .venv/bin/python -m pytest -q
  .venv/bin/python -m scripts.schema_check
'
```

Use Node 22 for the commands below. The Prisma client generation reads the schema and writes generated dependencies locally. The synthetic URL cannot be used to access an application database.

```bash
npm ci --prefix server --ignore-scripts --no-audit --no-fund
env -i PATH="$PATH" HOME="$HOME" CHECKPOINT_DISABLE=1 \
  DATABASE_URL='postgresql://fixture:fixture@127.0.0.1:1/unreachable' \
  node server/node_modules/prisma/build/index.js generate --schema server/prisma/schema.prisma
(cd backend && .venv/bin/python -m scripts.legacy_checks)
env -i PATH="$PATH" NODE_ENV=test node --import "$PWD/server/node_modules/tsx/dist/loader.mjs" \
  --test "$PWD/mobile/services/sessionRecovery.test.ts"
npm ci --prefix client --ignore-scripts --no-audit --no-fund --legacy-peer-deps
(cd client && node node_modules/typescript/bin/tsc -b --pretty false --incremental false)
uv run --no-project --python 3.13.14 --with bcrypt==5.0.0 --with PyJWT==2.15.1 \
  docs/migration/evidence/m2-crypto-probe.py
git apply --check docs/migration/evidence/m2-fee-fixture-review.patch
```

## Integration review and M2B acceptance

Ask the integration owner to review the fee patch separately, then ratify the staff endpoint list, tenant and suspension policy, token purpose requirements, sessionless re-login or bridge, login error semantics and server logout behavior. Share only contract/policy decisions and fixture expectations with Phase 5B, including student purpose, current enrollment, ownership, publication and assessment rules. No API, schema or environment contract changed in M2A.

Before M2B starts, record successful Linux CI, verify the authorized staging prerequisites and obtain explicit M2B approval. Before M2B completion, require exact endpoint/role/client contracts or signed exceptions, two isolated DB snapshots for mutation parity, password/JWT interoperability, concurrent refresh and rollback, revoked and cross-tenant denials, secret/redaction tests, environment isolation, Prisma parity, local and Linux checks, an unchanged frontend diagnostic baseline by identity, comparable performance data and one session writer. Track intentional security improvements separately from regressions. Express remains production authentication owner. No use of production records or external delivery is authorized.

The source and planned tests are in the [authentication inventory](M2_AUTHENTICATION_AUTHORIZATION.md), [password design](M2_PASSWORD_COMPATIBILITY.md), [JWT design](M2_JWT_COMPATIBILITY.md), [session ownership](M2_SESSION_OWNERSHIP.md), [authorization matrix](M2_AUTHORIZATION_POLICY_MATRIX.md), [security review](M2_SECURITY_EVALUATION.md) and [performance plan](M2_PERFORMANCE_COMPARISON.md). See [actual results and file inventory](evidence/m2-local-results.json).

Suggested commit message `docs(migration): complete MathLogs M2A readiness assessment`.
