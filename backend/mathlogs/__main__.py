import logging
import os

import uvicorn

from .main import create_app
from .settings import ConfigurationError, load_settings


def main() -> None:
    try:
        settings = load_settings()
        port = int(os.environ.get("MATHLOGS_HTTP_PORT", "8001"))
        if not 1024 <= port <= 65535:
            raise ValueError
    except (ConfigurationError, ValueError):
        raise SystemExit("Invalid or missing isolated MathLogs backend settings") from None

    logging.basicConfig(level=settings.log_level, format="%(message)s")
    uvicorn.run(
        create_app(settings),
        host="127.0.0.1",
        port=port,
        access_log=False,
        server_header=False,
        proxy_headers=False,
        limit_concurrency=settings.request_concurrency,
        backlog=settings.request_concurrency * 2,
        timeout_keep_alive=5,
        timeout_graceful_shutdown=10,
    )


if __name__ == "__main__":
    main()
