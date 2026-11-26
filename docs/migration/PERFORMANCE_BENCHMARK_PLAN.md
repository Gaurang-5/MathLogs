# Performance benchmark plan

Compare current Node and candidate Python using equivalent fixture snapshots, application limits, dependency mocks, database indexes and network profiles. Treat a framework microbenchmark as a component test. Pair application trials, alternate baseline and candidate order, warm both, then report cold and warm measurements separately. Record request count, result distribution, P50/P95/P99, throughput, errors/timeouts, CPU, RSS, connection/queue waits, query count and duration, bytes and equivalent hosting/provider cost. Use a fixed clock and recorded seeds where practical.

| Workload | Measurement |
| --- | --- |
| Auth and core | Login/refresh with legacy hashes, revocation checks, student listing and batch/enrollment writes. Measure idle and peak concurrency plus database saturation. |
| Assessments | Test roster and marks online/offline replay, quiz autosave/submission, live monitoring and AI stubbed job polls. Measure lock conflicts and conditional response parity. |
| Financial | Fee summary, pending/PDF and monthly reports for small and large institutes, payment/allocation/reconciliation and raw webhook replay with fake providers. Track write conflicts and audit rows. |
| Files and AI | QR scans, bounded bulk/upload fixtures, PDFs, authorized content retrieval, queue drain rates, provider-mocked latency and cost. Reproduce the 240-query retrieval evaluation. |
| Workers | Restart, lease expiry, duplicate delivery, missed timer and retry rates. Measure interference with web requests and total connection count. |

Suggested M1 planning gates, to be ratified in M8 before results are inspected: candidate P95 and P99 within 10% of baseline, equivalent-load throughput at least 95% of baseline, and comparable error rates and platform headroom. Sensitive operations require exact behavioral invariants independently of performance. Maintain existing AI targets separately, including approved retrieval recall/rejection by language and the bulk teacher-time gate. Record sample sizes and confidence intervals and review genuine workload tradeoffs before expanding scope.

Earlier isolated TypeScript fee trials measured 98 to 55 ms median for fee summary and 175 to 104 ms for a pending-dues PDF when shared batch rows were fetched once and reused. Those runs used synthetic PostgreSQL records with 1,000 students and bypassed HTTP/network/auth. Carry the read-shape experiment forward as a candidate baseline. Use SQL execution plans, SQL/client timing and response bytes to distinguish database I/O from ORM materialization and application compute. Validate query count and mixed workload effects before adding indexes or caching.
