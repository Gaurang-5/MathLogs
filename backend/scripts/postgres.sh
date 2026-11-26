#!/usr/bin/env bash
# Disposable PostgreSQL used only by the M1 foundation and its tests.
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
backend="$root/backend"
bin=${M1_POSTGRES_BIN:-$(pg_config --bindir)}
if [[ ! -x "$bin/initdb" || ! -x "$bin/pg_ctl" ]]; then
    printf '%s\n' 'Set M1_POSTGRES_BIN to a PostgreSQL 16 bin directory.' >&2
    exit 1
fi

case "${1:-}" in
    start)
        umask 077
        fixture=$(mktemp -d /tmp/mathlogs-m1.XXXXXX)
        fixture=$(cd "$fixture" && pwd -P)
        cleanup() {
            if [[ -s "$fixture/pg/postmaster.pid" ]]; then
                "$bin/pg_ctl" -D "$fixture/pg" -m fast -w stop >> "$fixture/postgres.log" 2>&1
            fi
            printf 'Fixture startup failed. Logs are in %s\n' "$fixture" >&2
        }
        trap cleanup EXIT
        mkdir -m 700 "$fixture/socket"
        mkdir "$fixture/prisma"
        cp "$root/server/prisma/schema.prisma" "$fixture/prisma/"
        cp -R "$root/server/prisma/migrations" "$fixture/prisma/"
        marker=$("$backend/.venv/bin/python" -c 'import uuid; print(uuid.uuid4())')
        port=55463
        "$bin/initdb" -D "$fixture/pg" -U mathlogs_m1_owner -A trust --no-locale -E UTF8 > "$fixture/init.log" 2>&1
        "$bin/pg_ctl" -D "$fixture/pg" -l "$fixture/postgres.log" -w \
            -o "-c listen_addresses='' -k $fixture/socket -p $port" start >> "$fixture/init.log" 2>&1
        pg() {
            env -i PATH="$PATH" "$bin/psql" -X -h "$fixture/socket" -p "$port" \
                -U mathlogs_m1_owner -v ON_ERROR_STOP=1 "$@"
        }
        pg -d postgres > "$fixture/bootstrap.log" <<SQL
CREATE DATABASE mathlogs_m1;
CREATE ROLE mathlogs_m1_reader LOGIN NOINHERIT;
ALTER DATABASE mathlogs_m1 SET mathlogs.m1_isolation_id = '$marker';
REVOKE CONNECT, TEMP ON DATABASE mathlogs_m1 FROM PUBLIC;
GRANT CONNECT ON DATABASE mathlogs_m1 TO mathlogs_m1_reader;
SQL
        url="postgresql://mathlogs_m1_owner@localhost:$port/mathlogs_m1?host=$fixture/socket"
        (
            cd "$fixture"
            env -i PATH="$PATH" HOME="$HOME" DATABASE_URL="$url" CHECKPOINT_DISABLE=1 \
                node "$root/server/node_modules/prisma/build/index.js" migrate deploy --schema prisma/schema.prisma
        ) > "$fixture/migrations.log" 2>&1
        pg -d mathlogs_m1 >> "$fixture/bootstrap.log" <<'SQL'
GRANT USAGE ON SCHEMA public TO mathlogs_m1_reader;
GRANT SELECT (id, name, slug, status, plan, "coachingFeeMode", timezone, "createdAt", "updatedAt")
    ON "Institute" TO mathlogs_m1_reader;
GRANT SELECT (id, username, "passwordVersion", role, "instituteId") ON "Admin" TO mathlogs_m1_reader;
GRANT SELECT (id, "adminId", "deviceLabel", "lastSeenAt", "expiresAt", "revokedAt", "createdAt")
    ON "AdminSession" TO mathlogs_m1_reader;
GRANT SELECT (id, "adminId", "sessionId", "expiresAt", "createdAt") ON "RefreshToken" TO mathlogs_m1_reader;
GRANT SELECT ON _prisma_migrations TO mathlogs_m1_reader;
SQL
        if [[ "${M2_AUTH_FIXTURE:-0}" == 1 ]]; then
            pg -d mathlogs_m1 -v marker="$marker" < "$backend/scripts/auth_grants.sql" >> "$fixture/bootstrap.log"
        fi
        cat > "$fixture/env" <<ENV
export MATHLOGS_ENVIRONMENT=local
export MATHLOGS_DB_SOCKET=$fixture/socket
export MATHLOGS_DB_PORT=$port
export MATHLOGS_DB_ISOLATION_ID=$marker
ENV
        trap - EXIT
        printf '%s\n' "$fixture"
        ;;
    stop)
        fixture=${2:?Pass the fixture directory printed by start}
        case "$fixture" in
            /tmp/mathlogs-m1.*|/private/tmp/mathlogs-m1.*) ;;
            *) printf '%s\n' 'Expected a disposable M1 fixture directory.' >&2; exit 1 ;;
        esac
        [[ "$fixture" = "$(cd "$fixture" && pwd -P)" && -O "$fixture" && -f "$fixture/env" ]]
        "$bin/pg_ctl" -D "$fixture/pg" -m fast -w stop
        ;;
    *) printf '%s\n' 'Usage: bash scripts/postgres.sh start | stop <fixture-directory>' >&2; exit 1 ;;
esac
