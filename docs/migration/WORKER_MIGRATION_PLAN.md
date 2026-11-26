# Worker migration plan

| Worker or scheduled responsibility | Current execution and follow-up |
| --- | --- |
| Email delivery | `EmailWorker` polls PostgreSQL `EmailJob`, uses locked claims and Nodemailer. Capture statuses, retry/backoff, provider success and crash windows. |
| WhatsApp delivery | `WhatsappJob` with PostgreSQL NOTIFY, LISTEN plus polling fallback, locked claims and provider delivery. Audit dedicated connection, retries, stale claims, direct OTP sends and provider IDs. |
| Billing and plan lifecycle | Startup and hourly lifecycle sweep, subscription reconciliation and plan notification dispatch, plus a 30-second super-admin billing operation worker. Preserve idempotency by provider event/charge IDs and notification event keys. |
| Support/session expiry | 60-second super-admin sweep. Verify revocation on read and ownership after handover. |
| Learning retention and storage deletion | Queue and worker/interval under fixture gates. Preserve object keys and deletion order with locks/retries. |
| YouTube synchronization | Fixture worker and durable sync jobs with leases and retry rules. Official provider disabled. |
| OCR/cache/OTP and research | TTL cleanup from API and utility timers; research capture retention remains opt-in. Auth cache cleanup is process-local. |
| Quiz generation | Current in-memory state, owner-bound job polling and expiry. Design durable restart and cancel behavior when moving ownership. |
| File/CPU execution | PDF worker threads and PDF parser process. Keep bounded resources and preserve response/timeout contracts. |
| Nightly balance reconciliation | Function exists in source. No startup scheduler was found for it in the audited entry point. Verify external scheduling before moving it. |

The [server startup](../../server/src/index.ts), [worker source index](evidence/source-inventory.csv) and [environment references](evidence/environment-references.csv) identify the current owners. Audit operations launched externally in authorized staging. Preserve existing PostgreSQL state and controlled transactional claims. Define lease expiry/renewal, retry limits, recovery, terminal failures, institute scope and cancellation where supported. Respect provider timeouts and rate limits, and retain auditable reconciliation for uncertain deliveries.

Transfer a queue by pausing enqueue changes, draining or recording active claims, disabling the old consumer, verifying it stopped, then enabling the new consumer under a single owner. Application releases keep an explicit owner record for each queue and each timer. Retry ambiguous sends only after provider status or a durable idempotency key establishes safe behavior. Rehearse concurrent claims, lost acknowledgments, crashes and rollback using fake providers before any cutover.
