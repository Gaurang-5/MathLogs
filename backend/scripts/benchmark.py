"""Local synthetic benchmark; refuses configuration rejected by the application."""

import asyncio
import json
import math
import os
import platform
import socket
import subprocess
import sys
import time
from collections.abc import Awaitable, Callable
from typing import Any

import httpx
from sqlalchemy import text
from sqlalchemy.exc import TimeoutError

from mathlogs.database import Database
from mathlogs.settings import Settings, load_settings


def stats(samples: list[float], elapsed: float) -> dict[str, float | int]:
    ordered = sorted(samples)
    return {
        "count": len(samples),
        "p50Ms": ordered[math.ceil(len(ordered) * 0.5) - 1],
        "p95Ms": ordered[math.ceil(len(ordered) * 0.95) - 1],
        "requestsPerSecond": len(samples) / elapsed,
    }


async def measure(
    operation: Callable[[], Awaitable[None]], workers: int, each: int
) -> dict[str, Any]:
    samples = []

    async def worker() -> None:
        for _ in range(each):
            start = time.perf_counter()
            await operation()
            samples.append((time.perf_counter() - start) * 1000)

    start = time.perf_counter()
    await asyncio.gather(*(worker() for _ in range(workers)))
    return stats(samples, time.perf_counter() - start) | {"workers": workers}


def usage(pid: int) -> dict[str, float]:
    raw = subprocess.check_output(
        ["ps", "-p", str(pid), "-o", "rss=", "-o", "time="], text=True
    ).split()
    parts = raw[1].split(":")
    seconds = sum(float(part) * 60**i for i, part in enumerate(reversed(parts)))
    return {"rssMiB": int(raw[0]) / 1024, "cpuSeconds": seconds}


async def main() -> dict[str, Any]:
    settings = load_settings()
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    start = time.perf_counter()
    process = subprocess.Popen(
        [sys.executable, "-m", "mathlogs"],
        env=os.environ | {"MATHLOGS_HTTP_PORT": str(port)},
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    database = Database(settings)
    try:
        async with httpx.AsyncClient(
            base_url=f"http://127.0.0.1:{port}", trust_env=False
        ) as client:
            for _ in range(500):
                if process.poll() is not None:
                    raise RuntimeError("Benchmark application exited")
                try:
                    (await client.get("/livez")).raise_for_status()
                    break
                except httpx.ConnectError:
                    await asyncio.sleep(0.01)
            else:
                raise RuntimeError("Startup deadline exceeded")
            result: dict[str, Any] = {
                "startupMs": (time.perf_counter() - start) * 1000,
                "idle": usage(process.pid),
                "platform": platform.platform(),
                "processor": platform.machine(),
                "logicalCpus": os.cpu_count(),
                "python": platform.python_version(),
                "startupSamples": 1,
                "warmupRequestsPerEndpoint": 20,
            }
            for endpoint in ("/livez", "/readyz"):

                async def request(path: str = endpoint) -> None:
                    (await client.get(path)).raise_for_status()

                for _ in range(20):
                    await request()
                result[endpoint] = await measure(request, 1, 200)
                before, at = usage(process.pid), time.perf_counter()
                result[endpoint + "Concurrent"] = await measure(request, 12, 40)
                after = usage(process.pid)
                result[endpoint + "Concurrent"]["serverCpuPercentOneCore"] = (
                    (after["cpuSeconds"] - before["cpuSeconds"]) / (time.perf_counter() - at) * 100
                )
            result["warm"] = usage(process.pid)

        async def query() -> None:
            async with database.sessions.session() as session:
                assert await session.scalar(text("SELECT 1")) == 1

        for _ in range(20):
            await query()
        result["postgresQuery"] = await measure(query, 1, 200)
        limited = Database(
            Settings.model_validate(
                settings.model_dump()
                | {"pool_size": 1, "pool_overflow": 0, "pool_timeout_seconds": 0.1}
            )
        )
        try:
            async with limited.engine.connect():
                at = time.perf_counter()
                try:
                    async with limited.engine.connect():
                        raise AssertionError("Pool unexpectedly exceeded limit")
                except TimeoutError:
                    result["pool"] = {
                        "size": 1,
                        "overflow": 0,
                        "timeoutMs": (time.perf_counter() - at) * 1000,
                    }
            assert await limited.check()
            result["pool"]["recovered"] = True
        finally:
            await limited.close()
        return result
    finally:
        await database.close()
        process.terminate()
        process.wait(timeout=15)


if __name__ == "__main__":
    print(json.dumps(asyncio.run(main()), indent=2))
