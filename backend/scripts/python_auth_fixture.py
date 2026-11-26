"""Local Uvicorn entry for the auth comparison. Stats go only to stdout."""

import json
import os
import resource
import signal
import socket
from typing import Any

import uvicorn
from sqlalchemy import event
from sqlalchemy.engine import Engine

from mathlogs.main import create_app

queries = 0


def count(*_: Any) -> None:
    global queries
    queries += 1


def stats(*_: Any) -> None:
    usage = resource.getrusage(resource.RUSAGE_SELF)
    print(
        "M2_STATS="
        + json.dumps(
            {
                "queries": queries,
                "cpuMicros": {"user": usage.ru_utime * 1e6, "system": usage.ru_stime * 1e6},
                "rssBytes": usage.ru_maxrss
                if os.uname().sysname == "Darwin"
                else usage.ru_maxrss * 1024,
            }
        ),
        flush=True,
    )


def main() -> None:
    assert os.environ["MATHLOGS_ENVIRONMENT"] == "test"
    assert os.environ["MATHLOGS_AUTH_SIGNING_KEY"].startswith("fixture-only-")
    event.listen(Engine, "before_cursor_execute", count)
    signal.signal(signal.SIGUSR2, stats)
    with socket.socket() as server:
        server.bind(("127.0.0.1", 0))
        server.listen(128)
        print(f"M2_PORT={server.getsockname()[1]}", flush=True)
        uvicorn.Server(
            uvicorn.Config(
                create_app(),
                log_level="critical",
                access_log=False,
                proxy_headers=False,
                workers=1,
            )
        ).run(sockets=[server])


if __name__ == "__main__":
    main()
