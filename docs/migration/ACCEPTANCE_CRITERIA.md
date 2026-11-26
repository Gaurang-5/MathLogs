# Migration acceptance criteria

| Gate | Evidence |
| --- | --- |
| Behavioral parity | Every route and worker accounted for, tested or explicitly retired by approval. Cover aliases, status/error shapes, file behavior and web plus mobile workflows. |
| Data and migrations | Catalog and migration ledger, existing records/IDs, timestamp and money behavior, synthetic billing reconciliation, trigger/FTS behavior and verified backup restore. Exercise both fresh provisioning and upgrades. |
| Authentication and authorization | Verified legacy tokens/hashes, revocation, claims and institution permissions. Zero unauthorized disclosures/writes observed in reviewed fixture suites. Ownerless exam and adjacent access checks, plus no unresolved high-severity issue. |
| Billing and worker effects | Atomic allocations and marks audit, preserved financial invariants, raw signature and replay fixtures, out-of-order/retry/parallel cases, and verified one owner per effect. |
| AI and private resources | Approved phase flags, unchanged scope, mock provider fixtures, qualified retrieval parity and exact authorized citation handling. Private R2 test in authorized staging. |
| Client and performance | Web build, diagnostic identity comparison against reviewed baseline, Expo build and device tests, equivalent-load performance and cost within ratified limits. |
| Release | Authorized staging sign-off, documented team responsibility, reversible routing and rehearsed recovery, then explicit approval for production. |

Use unit, integration, API contracts, real PostgreSQL, policy, webhook, concurrency, transaction, worker, model/provider fixture, web/mobile end-to-end, migration and load suites. SQLite cannot validate the PostgreSQL behaviors in scope. Record tested cohorts and evidence gaps. The route matrix and unit results alone do not establish readiness. [Performance gates](PERFORMANCE_BENCHMARK_PLAN.md) · [Security gates](SECURITY_REQUIREMENTS.md)
