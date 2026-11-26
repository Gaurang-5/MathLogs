# M2 final authentication implementation and staging readiness

The accepted M2B source checkpoint is `4862619f0e67be080bc4784d7f2a58f5425ac1de`. The reviewed proposal is preserved at `79291f7eab8c032ecdcffc5e3254fc508b5525c8`. It records the earlier store recommendation. Integration subsequently directed the PostgreSQL-first evaluation. The accepted M2B test evidence and Linux run remain the baseline. Express owns production authentication and sessions. [Contract proposal](M2_AUTHENTICATION_CONTRACT_ACCEPTANCE.md) · [Accepted Linux run](https://github.com/Gaurang-5/MathLogs-CI/actions/runs/45752087511)

## PostgreSQL throttling design under review

Integration directed Backend to evaluate PostgreSQL first. The following are candidate settings for local synthetic validation.

| Budget | Send | Verify | Treatment |
| --- | ---: | ---: | --- |
| Source across OTP purposes | 500 per five minutes | 1,500 per five minutes | Derive the source from the socket peer or an explicitly trusted ingress. Count well-formed requests before checking account state. A common classroom with 200 learners can make a first attempt with headroom for retries. |
| Normalized destination across purposes | 5 per five minutes | 10 per five minutes | A keyed digest prevents the destination from appearing in storage or logs. This budget applies before an account can be identified. |
| Destination within purpose | 3 per five minutes | 6 per five minutes | Rotation and resend share the same verification budget. Keep a 30-second resend cooldown and cap the current challenge at five minutes. An accepted code or proof is single-use. |
| Known account across contact points and purposes | 3 per five minutes | 6 per five minutes | Use a permanent tenant-scoped account identifier when the server can identify the account unambiguously or the caller already proved the selected identity. Use a separate shadow-account bucket with the same limits and response when the account is unknown or unresolved. |

A shared guardian destination has a common destination budget and a shared unresolved-account bucket before proof. Resolving one learner must not debit another learner’s account budget. After a proved choice, each learner uses their own account budget. Separate OTP requests may still encounter the destination cooldown. A generic message should explain that another request may need to wait, without identifying any account or sibling.

A fixed reset can admit almost twice the stated limit across a reset boundary. Use exact rolling windows for small destination and account buckets. Bound source storage with minute buckets that cover the current minute and the preceding five minutes. The source approximation may retain traffic for up to one extra minute. It prevents a reset from creating two separate five-minute allowances close together. Exercise both windows near expiry before ratifying the limits.

Reserve source capacity first in a transaction and return a typed decision from that transaction. Translate it to a response after commit so a denied destination or account cannot roll back the source reservation. Keep source storage bounded once capped. Atomic writes and deterministic lock ordering provide a single decision across workers. PostgreSQL owns time and persistence. A timeout or storage error fails closed before OTP dispatch or proof verification. Current valid sessions must be independent of the OTP budget path.

A well-formed send has a generic response across eligibility, cooldown, destination and account denial. A generic source-only 429 is an open candidate decision. Legacy Express emits source rate-limit responses, and Integration needs to approve the exact candidate status and client handling. Verification denials use the generic invalid-proof response. Service outage gives a generic 503.

## Local transaction preflight

Two independent OS processes used the existing disposable, Unix-socket-only PostgreSQL 16.10 fixture. They contended on the same transaction advisory lock. PostgreSQL delivered 80 commit notifications, including all 40 synthetic identity-denial transactions. Neither of the two rollback controls delivered a notification. Median lock-and-transaction time was 0.094 ms and P95 was 0.210 ms. Available storage was 11,387,108 KiB before and 11,386,592 KiB after. The fixture stopped at the end of the run.

This measurement covers PostgreSQL transaction behavior. OTP table admission, persistence through restart, and concurrent HTTP behavior still need the candidate. The run created no tables, invoked no providers, and used no hosted services.

## Candidate and staging checklist

- Obtain Integration review of account resolution, source 429 behavior, retention and expiry, any private fixture schema, and the local application wiring. Separate fixture-only data from Prisma-owned product tables.
- Test concurrent well-formed sends and verification on two independent application workers, with uniform unknown-account outcomes, separate known-account quotas, a shared guardian contact, a common classroom source, boundary timing, committed source reservations on identity denial, restart durability and a fail-closed outage.
- Confirm learner session and revocation contracts before adding shared schemas or routes. The agreed access credential is one hour. The 30-day absolute recovery window remains a candidate pending security and client review. Reopen the original server-pinned attempt and receipt, preserve the original deadline and last accepted answers, and perform zero content, optimizer or provider calls.
- Keep signup, invite, and account-selection proofs single-use. A lost successful response recovers through fresh authorization or an authenticated outcome lookup. Preserve the original effect and reject the old credential.
- Retain existing session-bound privileged reauthentication. Require Integration approval before changing action, target or revision binding on shared endpoints.
- Keep Marketplace writers and private institute role grants separate. The shared writer transition requires the MKT-2 design review and Integration approval.
- Before hosted staging, select the approved snapshot and two-worker Linux configuration. Obtain founder approval for the project, all-in cost, duration, access, operator and teardown owner. Use private synthetic PostgreSQL, mock providers, restricted access and explicit egress controls. Leave hosted staging and production routing outside the local candidate.

### Candidate handoff

The local baseline is suitable for reproducing the accepted authentication behavior. A forward staging candidate needs a committed contract implementation, an immutable artifact or source digest, and configuration reviewed by Integration. Verify both workers share the same synthetic fixture credentials, budget store and clock. Preflight socket identity, worker origins, and staging-only signing keys before starting the application. Assign a reviewer who can restart a worker, interrupt the budget store safely, and confirm that services continue to reject unauthorized OTP attempts during the fault.

Record a scenario ID, worker count, state before and after the operation, and response and provider-call counts. Use correlated synthetic fixtures that can prove two racing writes produced one accepted version. For learner continuity, record the same attempt ID, pinned-question digest, server cutoff, last accepted answer revision and unique final receipt. Never record answers, OTPs, tokens or private contact information in the shared evidence.

The proposed hosted setup needs a dedicated Linux environment with two app workers, access through a restricted reviewer endpoint, and PostgreSQL reachable only through a private transport. Approve the exact allotment, storage, endpoint, authorized clients and itemized tax-inclusive cost before booking. Set cleanup for the approved expiry before opening reviewer access. Rollback removes reviewer ingress and stops the candidate, then restores only the approved synthetic baseline if another run is authorized. Teardown removes all disposable infrastructure and credentials and verifies final billing.

### Existing hosting constraints

Integration directed planning around the current Heroku footprint and a $13 monthly credit envelope. The production Procfile starts Express. The repository defaults allow three Prisma connections per Express process and up to six database connections per FastAPI auth-fixture process because it has separate read and writer pools of three. With one Express process and two such fixture processes, the configured application-pool ceiling is 15, before workers, health checks or administrative connections. These are source defaults. Live limits and actual usage need an authorized check.

The accepted local profile benchmark sampled about 200 MiB RSS for Express and measured about 85 MiB high-water RSS for FastAPI at concurrency eight. It ran the runtimes separately. Use a dedicated synthetic coexistence test to capture concurrent peak RSS, CPU, per-service P95 and P99, error rates and PostgreSQL pool high water before recommending any shared-host topology. Compare against an exact plan and include headroom for workers, database administration and restarts. Express remains the production session writer. [Local benchmark evidence](evidence/m2b-finalization-results.json) · [Process entry point](../../Procfile) · [Express pool source](../../server/src/prisma.ts) · [FastAPI pool source](../../backend/mathlogs/database.py)
