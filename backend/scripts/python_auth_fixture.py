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
    identity_parity = os.environ.get("MATHLOGS_IDENTITY_PARITY") == "1"
    delivery: dict[str, str] | None = None

    def capture(purpose: str, recipient: str, value: str) -> None:
        nonlocal delivery
        delivery = {
            "kind": "setup" if purpose == "setup_invite" else "otp",
            "recipient": recipient,
            "value": value,
        }

    def read_delivery(*_: Any) -> None:
        nonlocal delivery
        print("M2_DELIVERY=" + json.dumps(delivery), flush=True)
        delivery = None

    if identity_parity:
        signal.signal(signal.SIGUSR1, read_delivery)
    with socket.socket() as server:
        server.bind(("127.0.0.1", 0))
        server.listen(128)
        print(f"M2_PORT={server.getsockname()[1]}", flush=True)
        uvicorn.Server(
            uvicorn.Config(
                create_app(otp_sink=capture if identity_parity else None),
                log_level="critical",
                access_log=False,
                proxy_headers=False,
                workers=1,
            )
        ).run(sockets=[server])


if __name__ == "__main__":
    main()
