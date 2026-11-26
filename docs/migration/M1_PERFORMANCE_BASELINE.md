# M1 local performance baseline

A single final synthetic run on Apple M3 Pro, 11 logical CPUs, 18 GiB RAM, ARM64 macOS; Python 3.13.14 and PostgreSQL 16.10. The raw platform string is retained in the evidence JSON. The load generator and one Uvicorn process ran on the same machine, HTTP over loopback and PostgreSQL over a private Unix socket. Structured server logging was enabled and redirected to a null sink; no remote telemetry ran.

Startup to first successful liveness request: 319.2 ms (one sample, including process/client setup and 10 ms polling). Idle process RSS: 79.27 MiB. Warm RSS after HTTP workloads: 81.16 MiB. RSS excludes the database and load generator; it is not total system memory.

| Workload | Requests | P50 ms | P95 ms | Requests/s |
| --- | --- | --- | --- | --- |
| Liveness, sequential | 200 | 0.617 | 0.680 | 1596.6 |
| Readiness, sequential | 200 | 1.352 | 1.532 | 727.9 |
| SELECT 1, sequential | 200 | 0.267 | 0.288 | 3703.7 |
| Liveness, 12 clients | 480 | 5.785 | 16.124 | 1428.1 |
| Readiness, 12 clients | 480 | 6.401 | 33.071 | 930.3 |

Each endpoint receives 20 warmup requests, then 200 sequential requests and 12 concurrent workers making 40 requests each. All responses must succeed or the script fails. PostgreSQL SELECT 1 includes session checkout, query and cleanup, with 20 warmups and 200 measured operations. P50/P95 use nearest-rank percentiles. Default pool size is three with no overflow.

Approximate Uvicorn CPU utilization during concurrent liveness: 20.5% of one core; concurrent readiness: 46.1%. These are short-interval `ps` cumulative CPU differences divided by elapsed time, so sampling resolution and scheduler noise matter. They exclude PostgreSQL and the load generator.

A separate pool check holds the only connection in a size-one, zero-overflow pool. The next checkout times out after 101.6 ms for a 100 ms configured deadline, and a query succeeds after release. Integration tests additionally verify reuse, distinct concurrent backend PIDs and cleanup after errors.

Reproduce with `uv run --locked python -m scripts.benchmark` after starting and sourcing the fixture described in the foundation guide. An earlier development run preceded the explicit telemetry disable; only this final configuration is reported in the evidence file.

These small workloads do not compare equivalent business endpoints with Express. They cannot establish whole-application speed, prove Prisma is a bottleneck, or justify C++ optimization. Repeat with realistic isolated workloads and end-to-end tracing after the relevant domains exist; no performance promise follows from M1.
