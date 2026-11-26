"""Exercise the reviewed PostgreSQL OTP adapter on two private loopback workers."""

import argparse
import asyncio
import hmac
import json
import os
import secrets
import shutil
import signal
import subprocess
import sys
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
import psycopg

from mathlogs.identity import BAD_PROOF
from mathlogs.otp_budget import Budget, BudgetStore, OtpThrottle
from scripts.auth_parity import ROOT, connect, fixture_env, launch, line, stats
from scripts.identity_parity import seed

TABLE = "mathlogs_auth_fixture.otp_reservation"
AUTH = "/api/auth/"
STUDENT = "/api/student-portal/"
ONBOARDING = "/api/onboarding/"
MIN_FREE = 5 * 1024**3


class NoReservations(BudgetStore):
    async def reserve(self, budgets: tuple[Budget, ...]) -> bool:
        raise AssertionError("The harness uses the throttle only to derive fixture bucket IDs")


@asynccontextmanager
async def worker(
    env: dict[str, str],
) -> AsyncIterator[tuple[asyncio.subprocess.Process, httpx.AsyncClient]]:
    command = [sys.executable, "-m", "scripts.python_auth_fixture"]
    async with launch(command, env, ROOT / "backend") as (process, url):
        async with httpx.AsyncClient(base_url=url, timeout=8, trust_env=False) as client:
            assert (await client.get("/livez")).status_code == 200
            yield process, client


async def capture(process: asyncio.subprocess.Process) -> dict[str, str] | None:
    process.send_signal(signal.SIGUSR1)
    result: dict[str, str] | None = json.loads(await line(process, b"M2_DELIVERY="))
    return result


async def count(env: dict[str, str], bucket: bytes) -> int:
    async with await connect(env) as db:
        row = await (
            await db.execute(f"SELECT count(*) FROM {TABLE} WHERE bucket=%s", (bucket,))
        ).fetchone()
    assert row is not None and isinstance(row[0], int)
    return row[0]


async def request(client: httpx.AsyncClient, path: str, body: dict[str, str]) -> httpx.Response:
    return await client.post(path, json=body, headers={"X-Forwarded-For": "192.0.2.222"})


def control(folder: Path, binary: Path, action: str, log: Path) -> None:
    args = [str(binary), "-D", str(folder / "pg"), "-w", "-t", "10"]
    if action == "start":
        args += ["-l", str(log), "-o", f"-c listen_addresses='' -k {folder / 'socket'} -p 55463"]
    else:
        args += ["-m", "fast"]
    subprocess.run(
        [*args, action],
        env={"PATH": os.defpath, "LC_ALL": "C"},
        check=True,
        stdout=subprocess.DEVNULL,
        timeout=15,
    )


async def confirm(env: dict[str, str], folder: Path) -> None:
    async with await connect(env) as db:
        row = await (
            await db.execute(
                "SELECT current_setting('mathlogs.m2_auth_isolation_id',true),"
                "current_setting('data_directory'), to_regclass(%s)::text",
                (TABLE,),
            )
        ).fetchone()
        assert row == (env["MATHLOGS_DB_ISOLATION_ID"], str(folder / "pg"), TABLE)


class DropSuccessfulResponse(httpx.AsyncHTTPTransport):
    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        response = await super().handle_async_request(request)
        try:
            assert response.status_code == 200
            await response.aread()
        finally:
            await response.aclose()
        raise httpx.RemoteProtocolError("Synthetic lost verification response", request=request)


async def lost_verification(env: dict[str, str]) -> dict[str, object]:
    env = env | {"MATHLOGS_FIXTURE_OTP_BUDGET_KEY": "fixture-only-" + secrets.token_hex(32)}
    prefix = "lost-otp-" + secrets.token_hex(6) + "-"
    phones = ["8" + str(secrets.randbelow(10**9)).zfill(9) for _ in range(5)]
    await seed(env, prefix, phones, "synthetic-password-unused")
    staff = {"phone": phones[0]}
    async with worker(env) as (first, a), worker(env) as (second, b):
        start = await request(a, AUTH + "send-otp", staff)
        assert start.status_code == 200
        delivery = await capture(first)
        assert delivery
        proof = staff | {"otp": delivery["value"]}
        async with httpx.AsyncClient(
            base_url=a.base_url, transport=DropSuccessfulResponse(trust_env=False), trust_env=False
        ) as lost:
            try:
                await request(lost, AUTH + "verify-otp", proof)
            except httpx.RemoteProtocolError as err:
                assert str(err) == "Synthetic lost verification response"
            else:
                raise AssertionError("The client received the discarded verification response")

        retries = await asyncio.gather(
            request(a, AUTH + "verify-mobile-otp", proof),
            request(b, AUTH + "verify-otp", proof),
        )
        assert all(r.status_code == 400 and r.json() == {"error": BAD_PROOF} for r in retries)
        cooldown = await request(b, AUTH + "send-mobile-otp", staff)
        assert cooldown.status_code == 200 and cooldown.json() == start.json()
        assert await capture(second) is None

        row = (
            'SELECT (SELECT count(*) FROM "AdminSession" WHERE "adminId"=%s),'
            '(SELECT count(*) FROM "RefreshToken" WHERE "adminId"=%s)'
        )
        admin = (prefix + "staff",) * 2
        async with await connect(env) as db:
            counts = await (await db.execute(row, admin)).fetchone()
            assert counts == (1, 1)
            revised = await db.execute(
                "UPDATE \"OtpToken\" SET \"createdAt\"=(now() AT TIME ZONE 'UTC')-interval '31 seconds' "
                "WHERE verified AND otp=%s",
                (otp_digest(env, "staff_login", phones[0], proof["otp"]),),
            )
            assert revised.rowcount == 1

        assert (await request(b, AUTH + "send-mobile-otp", staff)).status_code == 200
        fresh = await capture(second)
        assert fresh and fresh["value"] != delivery["value"]
        old = await request(a, AUTH + "verify-otp", proof)
        assert old.status_code == 400 and old.json() == {"error": BAD_PROOF}
        valid = await request(a, AUTH + "verify-otp", staff | {"otp": fresh["value"]})
        assert valid.status_code == 200 and valid.json()["adminId"] == admin[0]
        async with await connect(env) as db:
            counts = await (await db.execute(row, admin)).fetchone()
            assert counts == (2, 2)

    return {
        "transportDroppedCommittedSuccess": True,
        "concurrentRetryHttp": [400, 400],
        "sessionsAndRefreshTokensAfterRetry": [1, 1],
        "cooldownRedelivered": False,
        "oldCodeAfterReissueHttp": 400,
        "freshProofHttp": 200,
        "sessionsAndRefreshTokensAfterFreshProof": [2, 2],
    }


async def run(folder: Path, binary: Path, log: Path) -> dict[str, object]:
    key = "fixture-only-otp-" + secrets.token_hex(32)
    env = fixture_env(folder) | {
        "MATHLOGS_IDENTITY_PARITY": "1",
        "MATHLOGS_FIXTURE_OTP_BUDGET_KEY": key,
        "MATHLOGS_POOL_SIZE": "2",
        "MATHLOGS_POOL_OVERFLOW": "0",
    }
    hashes = OtpThrottle(NoReservations(), key.encode())
    send_peer = hashes._budget("send", 500, "source", "127.0.0.1").bucket
    verify_peer = hashes._budget("verify", 1500, "source", "127.0.0.1").bucket
    prefix = "otp-" + secrets.token_hex(6) + "-"
    phones = ["8" + str(secrets.randbelow(10**9)).zfill(9) for _ in range(6)]
    assert len(set(phones)) == len(phones)
    staff = {"phone": phones[0]}
    family = {"instituteSlug": prefix + "a", "mobileNumber": phones[1]}
    unknown = {"phone": phones[5]}
    signup = {"phone": phones[3]}
    status: dict[str, object] = {}

    try:
        control(folder, binary, "start", log)
        await confirm(env, folder)
        await seed(env, prefix, phones, "synthetic-password-unused")
        async with worker(env) as (first, a), worker(env) as (second, b):
            replies = await asyncio.gather(
                *(
                    request(
                        a if n % 2 == 0 else b,
                        AUTH + ("send-otp" if n % 2 == 0 else "send-mobile-otp"),
                        staff,
                    )
                    for n in range(8)
                )
            )
            assert all(r.status_code == 200 and r.json() == replies[0].json() for r in replies)
            deliveries = [item for item in (await capture(first), await capture(second)) if item]
            assert len(deliveries) == 1
            assert await count(env, send_peer) == 8
            assert (
                await count(
                    env, hashes._budget("send", 3, "purpose", "staff_login", phones[0]).bucket
                )
                == 3
            )
            status["sendRace"] = {
                "http200": 8,
                "mockDeliveries": 1,
                "sourceCommits": 8,
                "purposeCommits": 3,
            }
            assert (await request(b, AUTH + "send-otp", unknown)).json() == replies[0].json()
            assert await capture(second) is None

            proof = staff | {"otp": deliveries[0]["value"]}
            results = await asyncio.gather(
                request(a, AUTH + "verify-otp", proof),
                request(b, AUTH + "verify-mobile-otp", proof),
            )
            assert sorted(r.status_code for r in results) == [200, 400]
            status["verifyRaceHttp"] = [200, 400]
            successful = next(r.json() for r in results if r.status_code == 200)
            authorization = {"Authorization": "Bearer " + successful["token"]}
            assert next(r.json() for r in results if r.status_code == 400) == {"error": BAD_PROOF}
            assert (await request(a, AUTH + "verify-otp", unknown | {"otp": "000000"})).json() == {
                "error": BAD_PROOF
            }

            # A shared guardian may complete account selection without selecting a sibling implicitly.
            assert (await request(a, STUDENT + "login", family)).status_code == 200
            family_code = await capture(first)
            assert (
                family_code
                and await count(env, hashes._budget("send", 3, "shadow-account", phones[1]).bucket)
                == 1
            )
            selected = await request(
                b, STUDENT + "verify-login-otp", family | {"otp": family_code["value"]}
            )
            options = selected.json()
            assert (
                selected.status_code == 200
                and options["multipleAccounts"]
                and len(options["students"]) == 2
            )
            selection = {
                "selectionToken": options["selectionToken"],
                "studentId": options["students"][0]["id"],
            }
            assert (await request(a, STUDENT + "select-account", selection)).status_code == 200
            assert (await request(b, STUDENT + "select-account", selection)).status_code == 401
            assert (
                await request(b, STUDENT + "login", family | {"instituteSlug": prefix + "b"})
            ).status_code == 200
            assert await capture(second)
            known_learner = hashes._budget(
                "send", 3, "account", "learner", prefix + "b", prefix + "b-learner-0"
            ).bucket
            assert await count(env, known_learner) == 1
            status["identityChecks"] = {
                "unknownGeneric": True,
                "sharedGuardianChoices": 2,
                "uniqueLearnerBudget": True,
                "selectionReplayHttp": 401,
            }

            # Discard the first response and retry using the other alias and worker.
            await request(a, ONBOARDING + "send-phone-otp", signup)
            assert (await request(b, AUTH + "send-signup-otp", signup)).status_code == 200
            challenge = await capture(first)
            assert challenge and await capture(second) is None
            wrong = str((int(challenge["value"]) + 1) % 1_000_000).zfill(6)
            for n in range(6):
                response = await request(
                    a if n % 2 == 0 else b, AUTH + "verify-signup-otp", signup | {"otp": wrong}
                )
                assert response.status_code == 400 and response.json() == {"error": BAD_PROOF}
            status["workerStats"] = [await stats(first), await stats(second)]
            async with await connect(env) as db:
                connections = await (
                    await db.execute(
                        "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND usename='mathlogs_m2_auth'"
                    )
                ).fetchone()
                assert (
                    connections is not None
                    and isinstance(connections[0], int)
                    and 2 <= connections[0] <= 4
                )
                status["writerConnections"] = connections[0]

        before_restart = await count(env, verify_peer)
        assert before_restart == 10
        control(folder, binary, "stop", log)
        control(folder, binary, "start", log)
        await confirm(env, folder)
        async with (
            worker(env) as (third, c),
            worker(env | {"MATHLOGS_REQUEST_TIMEOUT_SECONDS": "0.15"}) as (fourth, d),
        ):
            assert await count(env, verify_peer) == before_restart
            assert await count(env, send_peer) == 13
            async with await connect(env) as db:
                await db.execute(
                    "UPDATE \"OtpToken\" SET \"createdAt\"=(now() AT TIME ZONE 'UTC')-interval '31 seconds' WHERE otp=%s",
                    (otp_digest(env, "signup_otp", phones[3], challenge["value"]),),
                )
            assert (await request(c, ONBOARDING + "send-phone-otp", signup)).status_code == 200
            resend = await capture(third)
            assert resend
            blocked = await request(
                c, ONBOARDING + "verify-phone-otp", signup | {"otp": resend["value"]}
            )
            assert blocked.status_code == 400 and blocked.json() == {"error": BAD_PROOF}
            assert await count(env, verify_peer) == before_restart + 1
            purpose = hashes._budget("verify", 6, "purpose", "signup_otp", phones[3]).bucket
            shadow = hashes._budget("verify", 6, "shadow-account", phones[3]).bucket
            destination = hashes._budget("verify", 10, "destination", phones[3]).bucket
            async with await connect(env) as db:
                await db.execute(
                    f"UPDATE {TABLE} SET admitted_at=now()-interval '301 seconds' WHERE bucket=ANY(%s)",
                    ([purpose, shadow, destination],),
                )
                await db.execute(
                    "UPDATE \"OtpToken\" SET \"expiresAt\"=(now() AT TIME ZONE 'UTC')-interval '1 second' WHERE otp=%s",
                    (otp_digest(env, "signup_otp", phones[3], resend["value"]),),
                )
            expired = await request(
                c, AUTH + "verify-signup-otp", signup | {"otp": resend["value"]}
            )
            assert expired.status_code == 400 and expired.json() == {"error": BAD_PROOF}
            async with await connect(env) as db:
                await db.execute(
                    "UPDATE \"OtpToken\" SET \"expiresAt\"=(now() AT TIME ZONE 'UTC')+interval '1 minute' WHERE otp=%s",
                    (otp_digest(env, "signup_otp", phones[3], resend["value"]),),
                )
            accepted = await request(
                c, ONBOARDING + "verify-phone-otp", signup | {"otp": resend["value"]}
            )
            assert accepted.status_code == 200 and "verificationToken" in accepted.json()
            status["restart"] = {
                "sendReservations": 13,
                "verifyReservations": before_restart,
                "resendRetainedLimit": True,
            }
            status["challenge"] = {
                "lostSendRetryRedelivered": False,
                "expiredVerifyHttp": 400,
                "postWindowVerifyHttp": 200,
            }

            outage_subject = {"phone": phones[2]}
            assert (await request(c, AUTH + "send-signup-otp", outage_subject)).status_code == 200
            outage_code = await capture(third)
            assert outage_code
            outage_proof = outage_subject | {"otp": outage_code["value"]}
            async with await connect(env) as lock:
                await lock.execute(f"LOCK TABLE {TABLE} IN ACCESS EXCLUSIVE MODE")
                side_effects = 'SELECT (SELECT count(*) FROM "OtpToken"), (SELECT count(*) FROM "AdminSession")'
                before = await (await lock.execute(side_effects)).fetchone()
                denied, cancelled = await asyncio.gather(
                    request(c, AUTH + "send-signup-otp", unknown),
                    request(d, AUTH + "verify-signup-otp", outage_proof),
                )
                assert denied.status_code == 503 and cancelled.status_code == 504
                assert (await c.get(AUTH + "me", headers=authorization)).status_code == 200
                assert await capture(third) is None and await capture(fourth) is None
                after = await (await lock.execute(side_effects)).fetchone()
                assert before == after
            recovered = await request(c, AUTH + "verify-signup-otp", outage_proof)
            assert recovered.status_code == 200 and "verificationToken" in recovered.json()

            for path, body, bucket, cap in (
                (AUTH + "send-signup-otp", unknown, send_peer, 500),
                (AUTH + "verify-signup-otp", outage_proof, verify_peer, 1500),
            ):
                async with await connect(env) as db:
                    await db.execute(
                        f"INSERT INTO {TABLE}(bucket) SELECT %s FROM generate_series(1,%s)",
                        (bucket, cap - await count(env, bucket)),
                    )
                capped = await request(c, path, body)
                assert capped.status_code == 429 and await count(env, bucket) == cap
            status["sourceCaps"] = {"send": 500, "verify": 1500, "http": 429}

            async with await connect(env) as db:
                await db.execute(
                    f"INSERT INTO {TABLE}(bucket,admitted_at) SELECT %s,now()-interval '1 year' FROM generate_series(1,3)",
                    (send_peer,),
                )
            async with await psycopg.AsyncConnection.connect(
                host=env["MATHLOGS_DB_SOCKET"],
                port=55463,
                dbname="mathlogs_m1",
                user="mathlogs_m2_auth",
            ) as db:
                removed = await (
                    await db.execute("SELECT mathlogs_auth_fixture.prune_otp_reservations(2)")
                ).fetchone()
                assert removed == (2,)
                removed = await (
                    await db.execute("SELECT mathlogs_auth_fixture.prune_otp_reservations(1)")
                ).fetchone()
                assert removed == (1,)
            assert await count(env, send_peer) == 500
            status["cleanupRows"] = [2, 1]
            control(folder, binary, "stop", log)
            unavailable = await request(c, AUTH + "send-signup-otp", unknown)
            verify_unavailable = await request(c, AUTH + "verify-signup-otp", outage_proof)
            assert (unavailable.status_code, verify_unavailable.status_code) == (503, 503)
            assert await capture(third) is None
            status["failureHttp"] = {
                "lock": 503,
                "timeout": 504,
                "databaseStopped": 503,
                "existingSessionUnderLock": 200,
                "challengeAfterTimeout": 200,
            }

        control(folder, binary, "start", log)
        await confirm(env, folder)
        status["lostVerification"] = await lost_verification(env)
        env.pop("MATHLOGS_FIXTURE_OTP_BUDGET_KEY")
        source_before = await count(env, send_peer)
        async with worker(env) as (default, e):
            assert (await request(e, AUTH + "send-otp", unknown)).status_code == 200
            assert await capture(default) is None and await count(env, send_peer) == source_before
        status["defaultOff"] = True
        suite_env = {
            name: env[name]
            for name in (
                "PATH",
                "MATHLOGS_ENVIRONMENT",
                "MATHLOGS_DB_SOCKET",
                "MATHLOGS_DB_PORT",
                "MATHLOGS_DB_ISOLATION_ID",
            )
        }
        suite = await asyncio.create_subprocess_exec(
            sys.executable,
            "-m",
            "pytest",
            "-q",
            cwd=ROOT / "backend",
            env=suite_env,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
        report, _ = await suite.communicate()
        output = report.decode().splitlines()
        if suite.returncode:
            (log.parent / "regression-failure.log").write_text(report.decode())
            raise AssertionError(
                "PostgreSQL regression suite failed; see the private diagnostic log"
            )
        status["pytest"] = output[-1]
    finally:
        if (folder / "pg" / "postmaster.pid").exists():
            control(folder, binary, "stop", log)
        assert not (folder / "socket" / ".s.PGSQL.55463").exists()
    return status


def otp_digest(env: dict[str, str], purpose: str, destination: str, code: str) -> str:
    key = env["MATHLOGS_AUTH_SIGNING_KEY"].encode()
    subject = hmac.digest(key, f"identity\x00{purpose}\x00{destination}".encode(), "sha256").hex()
    return hmac.digest(key, f"m2:{purpose}:{subject}:{code}".encode(), "sha256").hex()


def main() -> None:
    if not __debug__:
        raise RuntimeError("Fixture verification needs enabled assertions")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixture", type=Path)
    parser.add_argument("pg_ctl", type=Path)
    parser.add_argument("log", type=Path)
    args = parser.parse_args()
    folder = args.fixture.resolve(strict=True)
    for path in (folder, folder / "pg", folder / "socket"):
        assert path.resolve(strict=True) == path and path.stat().st_uid == os.getuid()
        assert path.stat().st_mode & 0o777 == 0o700
    assert not (folder / "pg" / "postmaster.pid").exists()
    assert not (folder / "socket" / ".s.PGSQL.55463").exists()
    assert shutil.disk_usage(folder).free >= MIN_FREE
    print(json.dumps(asyncio.run(run(folder, args.pg_ctl, args.log)), indent=2), flush=True)


if __name__ == "__main__":
    main()
