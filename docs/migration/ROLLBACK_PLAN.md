# Rollback plan

Maintain a versioned route and queue ownership register and a compatible legacy artifact. Keep shared schema changes additive during coexistence. Use monitored staging rehearsals to confirm that legacy can still read data created by Python and resume permitted writes.

1. Detect rollback triggers through error/latency budgets, integrity and authorization alarms, queue duplicates, provider reconciliation and manual incident reports. Identify affected method/path, cohort and queue ownership.
2. Stop expanding traffic. Pause affected writes and side-effect queues if the incident threatens state. Drain requests or record unresolved claims and provider IDs.
3. Switch affected routes to the last compatible legacy artifact. Disable Python consumers before restarting the legacy owner. Preserve correlation keys, durable receipts and ledgers through the switch.
4. Reconcile signed payment events, balance invariants, job attempts and messages already sent. Validate a synthetic smoke suite and reviewed business-critical scenarios, then restore traffic with explicit incident ownership.
5. Use backup/point-in-time recovery only when needed for confirmed data loss or corruption. Review recovery point and effects on finalized payments or messages. Restore to a separate isolated database first, assess divergence and reconcile before any live action.

Before cutover, prove catalog/ledger parity, run a backup restoration from approved staging with defined recovery time and recovery point, test the last compatible artifact, and simulate retries and rollbacks during an active payment and a running worker. Local M0 replay verifies fresh schema and migration ledger restoration. It supplies no production recovery time or data consistency guarantee. [Database strategy](DATABASE_MIGRATION_STRATEGY.md) · [Worker plan](WORKER_MIGRATION_PLAN.md)
