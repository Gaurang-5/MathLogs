#!/usr/bin/env bash
# Rebuild the synthetic M2 assessment fixture; never reuse a caller's database URL.
set -euo pipefail
umask 077
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
backend="$root/backend"
node_bin=${M2_NODE_BIN:-$(command -v node)}
pg_bin=${M1_POSTGRES_BIN:-$(pg_config --bindir)}
: "${ASSESSMENT_SEALED_READER_SOURCE:?Set the reviewed sealed reader source path}"
: "${ASSESSMENT_BROWSER_PLAYWRIGHT:?Set the installed Playwright module path}"
: "${ASSESSMENT_BROWSER_CHROMIUM:?Set the installed Chromium executable path}"
[[ -x "$node_bin" && -x "$pg_bin/psql" && -x "$backend/.venv/bin/python" ]]
[[ $("$node_bin" -p 'process.versions.node.split(".")[0]') == 22 ]]
"$backend/.venv/bin/python" -c 'import shutil; assert shutil.disk_usage(".").free >= 5 * 1024**3, "Keep 5 GiB free"'

fixture=$(env -i PATH="$(dirname "$node_bin"):$PATH" HOME="$HOME" LC_ALL=C \
    M1_POSTGRES_BIN="$pg_bin" M2_AUTH_FIXTURE=1 bash "$backend/scripts/postgres.sh" start)
trap 'M1_POSTGRES_BIN="$pg_bin" bash "$backend/scripts/postgres.sh" stop "$fixture"' EXIT
printf 'Synthetic fixture: %s\n' "$fixture"
source "$fixture/env"
database="postgresql://mathlogs_m1_owner@localhost:55463/mathlogs_m1?host=$MATHLOGS_DB_SOCKET"

# The startup script created this private Unix-socket cluster and replayed Prisma.
# The proposal remains outside the deployable migration directory.
env -i PATH="$PATH" "$pg_bin/psql" -X -h "$MATHLOGS_DB_SOCKET" -p 55463 \
    -U mathlogs_m1_owner -d mathlogs_m1 -v ON_ERROR_STOP=1 \
    -f "$root/server/prisma/proposals/assessment_delivery_v1/migration.sql" > "$fixture/assessment-proposal.log"

env -i PATH="$PATH" "$pg_bin/psql" -X -h "$MATHLOGS_DB_SOCKET" -p 55463 \
    -U mathlogs_m1_owner -d mathlogs_m1 -v ON_ERROR_STOP=1 \
    -f "$root/server/prisma/proposals/learner_sessions_v1/migration.sql" > "$fixture/session-proposal.log"

# FOR SHARE needs UPDATE privilege on at least one column. This disposable
# reader has no INSERT/DELETE grant and the Python module never mutates sessions.
env -i PATH="$PATH" "$pg_bin/psql" -X -h "$MATHLOGS_DB_SOCKET" -p 55463 \
    -U mathlogs_m1_owner -d mathlogs_m1 -v ON_ERROR_STOP=1 \
    -c 'GRANT SELECT, UPDATE (id) ON "StudentPortalSession" TO mathlogs_m2_auth; GRANT UPDATE (id) ON "Student" TO mathlogs_m2_auth;' > "$fixture/session-grants.log"

(cd "$backend" && env -i PATH="$PATH" HOME="$HOME" MATHLOGS_ENVIRONMENT=test \
    MATHLOGS_DB_SOCKET="$MATHLOGS_DB_SOCKET" MATHLOGS_DB_PORT="$MATHLOGS_DB_PORT" \
    MATHLOGS_DB_ISOLATION_ID="$MATHLOGS_DB_ISOLATION_ID" M2_SESSION_PROPOSAL_FIXTURE=1 \
    "$backend/.venv/bin/python" -m pytest -q)

run_node() {
    local mode=$1
    shift
    env -i PATH="$(dirname "$node_bin"):$PATH" HOME="$HOME" LC_ALL=C NODE_ENV=test \
        DOTENV_CONFIG_PATH=/dev/null REDIS_URL=redis://127.0.0.1:1 \
        DATABASE_URL="$database" ASSESSMENT_DELIVERY_TEST_DATABASE_URL="$database" \
        ASSESSMENT_DELIVERY_TEST_MARKER="$MATHLOGS_DB_ISOLATION_ID" \
        ASSESSMENT_DELIVERY_TEST_DISPOSABLE=1 \
        ASSESSMENT_DELIVERY_ENABLED=true ASSESSMENT_DELIVERY_ADMISSION_ENABLED=true \
        LEARNER_SESSIONS_ENABLED="$([[ $mode == service ]] && echo false || echo true)" \
        ASSESSMENT_DELIVERY_REVIEW_FIXTURE=1 \
        ASSESSMENT_DELIVERY_SEALED_HTTP="$([[ $mode == http ]] && echo 1 || echo 0)" \
        ASSESSMENT_DELIVERY_BROWSER="$([[ $mode == browser ]] && echo 1 || echo 0)" \
        JWT_SECRET="fixture-only-assessment-$mode-local-test-signing-key" \
        ASSESSMENT_SEALED_READER_SOURCE="$ASSESSMENT_SEALED_READER_SOURCE" \
        ASSESSMENT_BROWSER_PLAYWRIGHT="$ASSESSMENT_BROWSER_PLAYWRIGHT" \
        ASSESSMENT_BROWSER_CHROMIUM="$ASSESSMENT_BROWSER_CHROMIUM" \
        "$node_bin" --import tsx --test "$@"
}

cd "$root/server"
run_node service tests/assessmentDelivery.test.ts
run_node http tests/learnerSession.test.ts tests/assessmentDeliverySealedHttp.test.ts
run_node browser tests/assessmentDeliveryBrowser.test.ts
