# Final technology stack

MathLogs will use a Python 3.13 modular monolith for backend application code. React web and Expo stay on their current runtimes and contracts. PostgreSQL remains the system of record. C++20 is available for measured intelligence workloads after the [native evaluation](CPP_NATIVE_ENGINE_STRATEGY.md).

| Layer | Selection | M0 candidate version |
| --- | --- | --- |
| API and serving | FastAPI, Uvicorn, OpenAPI | 0.165.0, 0.54.0 |
| Validation and config | Pydantic 2 and pydantic-settings | 2.14.4, 2.16.3 |
| Database | SQLAlchemy 2.0 with its asyncio extra, Psycopg 3 with binary wheels, PostgreSQL | 2.0.58, 3.3.9; local PostgreSQL 16.10 |
| DDL | Prisma during coexistence, Alembic after approved handover | Prisma 5.22.0; Alembic 1.20.1 |
| HTTP and tests | HTTPX, pytest | 0.28.1, 9.2.0 |
| Tooling | uv, Ruff, mypy | 0.11.23, 0.17.6, 2.4.1 |
| Logging | Structured Python logging and Sentry SDK | 2.77.0 |
| Later providers | Boto3 for S3-compatible R2, redis-py for existing Redis dependencies | 1.44.11, 7.4.1 |
| Research and native | Separate Python environments, optional C++20/CMake/pybind11 | Pin with the workload and platform build |

A disposable uv project resolved the candidate versions on CPython 3.13.14. The probe reflected the migrated PostgreSQL schema, executed a database probe through the async engine, and verified a Pydantic-serialized FastAPI response and generated OpenAPI using HTTPX ASGITransport. Use explicit lifespan management in future integration tests. Async SQLAlchemy needs greenlet through the asyncio extra. These exact versions are a starting pin set for M1, subject to Linux and deployment checks. Boto3, Redis and Sentry were resolved locally. The async driver probe also resolved greenlet 3.5.6. Their service integrations await their owning phases. [Probe results](evidence/stack-results.json)

Use a committed `backend/uv.lock` in M1 and `uv sync --locked` in CI. Pin the Python minor in the deployment build and record the exact patch used by test jobs. Keep provider-specific packages and research dependencies out of M1 unless required by its scope. Use separate research lockfiles for genuine ML compatibility needs. Official references cover [FastAPI and uv](https://docs.astral.sh/uv/guides/integration/fastapi/), [Psycopg on Python 3.13](https://www.psycopg.org/psycopg3/docs/basic/install.html), [SQLAlchemy and Psycopg](https://docs.sqlalchemy.org/en/20/dialects/postgresql.html#module-sqlalchemy.dialects.postgresql.psycopg), [HTTPX ASGI transport](https://www.python-httpx.org/advanced/transports/#asgi-transport), [Alembic comparison limits](https://alembic.sqlalchemy.org/en/latest/autogenerate.html), [Heroku Python runtimes](https://devcenter.heroku.com/articles/python-runtimes), and [Heroku uv support](https://devcenter.heroku.com/articles/python-behavior-in-heroku).
