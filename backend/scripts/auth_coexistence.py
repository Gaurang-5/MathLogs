"""Measure Express and two FastAPI workers on separate, already-running synthetic fixtures."""

import argparse
import asyncio
import json
import secrets
import shutil
import tempfile
from contextlib import AsyncExitStack
from pathlib import Path
from time import perf_counter
from typing import Any

import bcrypt
import httpx

from scripts.auth_parity import PASSWORD, ROOT, connect, describe, fixture_env, launch, stats
from scripts.identity_parity import bearer, seed
from scripts.otp_fixture_acceptance import MIN_FREE, confirm, worker


async def connections(env: dict[str, str]) -> dict[str, int]:
    async with await connect(env) as db:
        rows = await (
            await db.execute(
                "SELECT usename,count(*) FROM pg_stat_activity WHERE datname=current_database() "
                "AND pid<>pg_backend_pid() GROUP BY usename"
            )
        ).fetchall()
    return {str(role): int(str(count)) for role, count in rows}


async def rss_samples(workers: list[asyncio.subprocess.Process]) -> list[int]:
    result = []
    for item in workers:
        ps = await asyncio.create_subprocess_exec(
            "/bin/ps",
            "-o",
            "rss=",
            "-p",
            str(item.pid),
            stdout=asyncio.subprocess.PIPE,
        )
        stdout, _ = await ps.communicate()
        result.append(int(stdout.strip()) * 1024)
    return result


async def sample(
    workers: list[asyncio.subprocess.Process],
    envs: tuple[dict[str, str], dict[str, str]],
    stop: asyncio.Event,
    measurements: dict[str, Any],
) -> None:
    while not stop.is_set():
        rss, left, right = await asyncio.gather(
            rss_samples(workers), connections(envs[0]), connections(envs[1])
        )
        measurements["samplings"] += 1
        measurements["combinedPeakRssBytes"] = max(measurements["combinedPeakRssBytes"], sum(rss))
        measurements["combinedPeakPostgresConnections"] = max(
            measurements["combinedPeakPostgresConnections"],
            sum(left.values()) + sum(right.values()),
        )
        measurements["peakFastApiWriterConnections"] = max(
            measurements["peakFastApiWriterConnections"],
            right.get("mathlogs_m2_auth", 0),
        )
        await asyncio.sleep(0.04)


async def run(express: Path, python: Path, node: str) -> dict[str, Any]:
    node_env, python_env = fixture_env(express), fixture_env(python)
    if (
        node_env["MATHLOGS_DB_SOCKET"] == python_env["MATHLOGS_DB_SOCKET"]
        or node_env["MATHLOGS_DB_ISOLATION_ID"] == python_env["MATHLOGS_DB_ISOLATION_ID"]
    ):
        raise ValueError("Express and FastAPI need separate synthetic fixtures")
    await confirm(python_env, python)
    prefix = "coexist-" + secrets.token_hex(6) + "-"
    phones = ["8" + str(secrets.randbelow(10**9)).zfill(9) for _ in range(5)]
    hashed = bcrypt.hashpw(PASSWORD.encode(), bcrypt.gensalt(rounds=10)).decode()
    await seed(node_env, prefix, phones, hashed)
    await seed(python_env, prefix, phones, hashed)
    python_env |= {
        "MATHLOGS_IDENTITY_PARITY": "1",
        "MATHLOGS_POOL_SIZE": "2",
        "MATHLOGS_POOL_OVERFLOW": "0",
        "MATHLOGS_FIXTURE_OTP_BUDGET_KEY": "fixture-only-" + secrets.token_hex(32),
    }
    result: dict[str, Any] = {
        "memoryBudgetMiB": 512,
        "postgresConnectionLimit": 20,
        "configuredAppConnectionMaximum": 11,
        "combinedPeakRssBytes": 0,
        "combinedPeakPostgresConnections": 0,
        "peakFastApiWriterConnections": 0,
        "samplings": 0,
        "cases": [],
    }
    loader = ROOT / "server/node_modules/tsx/dist/loader.mjs"
    bridge = ROOT / "backend/scripts/express_auth_fixture.cjs"
    with tempfile.TemporaryDirectory(prefix="mathlogs-coexist-") as temporary:
        node_env |= {"HOME": temporary, "MATHLOGS_IDENTITY_PARITY": "1"}
        async with AsyncExitStack() as stack:
            n, origin = await stack.enter_async_context(
                launch(
                    [node, "--import", str(loader), str(bridge), "serve"], node_env, Path(temporary)
                )
            )
            express_client = await stack.enter_async_context(
                httpx.AsyncClient(base_url=origin, trust_env=False)
            )
            a, first = await stack.enter_async_context(worker(python_env))
            b, second = await stack.enter_async_context(worker(python_env))
            clients = [express_client, first, second]
            processes = [n, a, b]
            scratch = {"username": prefix + "staff", "password": PASSWORD}
            authorizations = []
            for client in clients:
                login = await client.post("/api/auth/login", json=scratch)
                assert login.status_code == 200
                refreshed = await client.post(
                    "/api/auth/refresh", json={"refreshToken": login.json()["refreshToken"]}
                )
                assert refreshed.status_code == 200
                headers = bearer(refreshed.json()["token"])
                assert (await client.get("/api/auth/me", headers=headers)).status_code == 200
                authorizations.append(headers)
            stop = asyncio.Event()
            monitor = asyncio.create_task(sample(processes, (node_env, python_env), stop, result))
            try:
                before = await asyncio.gather(*(stats(p) for p in processes))
                for concurrency in (1, 8):
                    counters: list[list[float]] = [[], [], []]
                    failures = 0
                    lanes = asyncio.Semaphore(concurrency)

                    async def profile(
                        index: int,
                        limiter: asyncio.Semaphore = lanes,
                        samples: list[list[float]] = counters,
                    ) -> None:
                        nonlocal failures
                        async with limiter:
                            clock = perf_counter()
                            response = await clients[index].get(
                                "/api/auth/me", headers=authorizations[index]
                            )
                            samples[index].append((perf_counter() - clock) * 1000)
                            failures += response.status_code != 200

                    start = perf_counter()
                    await asyncio.gather(*(profile(index % 3) for index in range(90)))
                    total = perf_counter() - start
                    result["cases"].append(
                        {
                            "concurrency": concurrency,
                            "errors": failures,
                            "combined": describe(
                                [value for case in counters for value in case], total
                            ),
                            "perWorker": [describe(case) for case in counters],
                        }
                    )
                after = await asyncio.gather(*(stats(p) for p in processes))
                result["requestCpuMicros"] = [
                    round(sum(new["cpuMicros"].values()) - sum(old["cpuMicros"].values()))
                    for old, new in zip(before, after, strict=True)
                ]
            finally:
                stop.set()
                await monitor
    return result


def main() -> None:
    if not __debug__:
        raise RuntimeError("Fixture verification needs enabled assertions")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("express", type=Path)
    parser.add_argument("python", type=Path)
    parser.add_argument("node")
    args = parser.parse_args()
    assert shutil.disk_usage(ROOT).free >= MIN_FREE
    print(
        json.dumps(
            asyncio.run(run(args.express.resolve(), args.python.resolve(), args.node)), indent=2
        )
    )


if __name__ == "__main__":
    main()
