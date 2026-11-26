# M1 database configuration

Only a disposable local PostgreSQL cluster is supported. `DATABASE_URL` is ignored. Settings never load an existing `.env` automatically. The generated fixture environment supplies `MATHLOGS_ENVIRONMENT`, `MATHLOGS_DB_SOCKET`, `MATHLOGS_DB_PORT` and `MATHLOGS_DB_ISOLATION_ID`; `backend/.env.example` contains placeholders only.

The safety boundary combines a fixed database (`mathlogs_m1`), a fixed restricted role (`mathlogs_m1_reader`), an absolute canonical socket directory owned by the current user with mode 0700, TCP disabled at the server, and a random database-level isolation marker. Every physical connection checks database name, role, absence of a TCP server address, marker and read-only transaction mode. A name containing `test` is not accepted as sufficient proof.

Libpq service, address and password overrides are rejected. The connection explicitly selects the socket, role, database, encoding, passfile and timeouts. No production password is read from the existing application URL. Local/test startup fails on absent or invalid configuration. `production` is a recognized but rejected environment. `staging` also requires an explicit authorization flag and disabled API docs; the flag does not itself grant permission to deploy.

The fixture grants SELECT only on reviewed projection columns and the migration ledger. Passwords, raw tokens and the five drift tables are not accessible. The synthetic test owner is confined to the freshly provisioned cluster; tests check its identity before any writes. Runtime transaction helpers can express transactions, but database privileges still forbid runtime writes. Never relax these grants to make an authentication endpoint work without the M2 review.

| Setting | Default and bound |
| --- | --- |
| `MATHLOGS_POOL_SIZE` | 3; 1-10 per process |
| `MATHLOGS_POOL_OVERFLOW` | 0; 0-5 |
| `MATHLOGS_POOL_TIMEOUT_SECONDS` | 1; greater than 0, at most 10 |
| `MATHLOGS_DB_CONNECT_SECONDS` | 2; 1-10 |
| `MATHLOGS_STATEMENT_TIMEOUT_MS` | 750; 50-10000 |
| `MATHLOGS_REQUEST_TIMEOUT_SECONDS` | 3; greater than 0, at most 30 |
| `MATHLOGS_MAX_REQUEST_BYTES` | 16384; 1-65536 |
| `MATHLOGS_REQUEST_CONCURRENCY` | 64; 4-256 |
| `MATHLOGS_DOCS_ENABLED` | false |
| `MATHLOGS_CORS_ORIGINS` | empty JSON list; exact HTTPS or loopback HTTP origins only |
| `MATHLOGS_LOG_LEVEL` | INFO; INFO/WARNING/ERROR |
| `MATHLOGS_HTTP_PORT` | 8001; nonprivileged port, loopback only |

SQLAlchemy uses the async Psycopg dialect and bounded pools with pre-ping. Connection setup and queries are asynchronous. `Sessions.session()` closes after use; `Sessions.transaction()` commits on success and rolls back on error. There is no global session, startup migration, `create_all` or `drop_all`. Existing PostgreSQL enums use `create_type=False`. Async engine disposal runs on application shutdown. Tests confirm separate concurrent connections, reuse, rollback, zero checked-out connections and recovery after query errors.

The Unix-socket restriction is intentional for M1. Future hosted database support requires a separately reviewed allowlist, verified host/instance identity, TLS verification, credentials, network policy, least-privilege roles and explicit environment authorization. A local fixture marker is not a production trust mechanism against a malicious local administrator. Pool size must eventually be multiplied by API processes and workers, with headroom for Express, jobs and migrations.

Setup and shutdown commands are in [the foundation guide](M1_PYTHON_FOUNDATION.md). `stop` terminates only the explicitly selected fixture cluster; it leaves local logs for diagnosis and never deletes an existing application database.
