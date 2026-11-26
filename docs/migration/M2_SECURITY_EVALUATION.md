# M2A security review

These are source findings and synthetic observations. No real account, session or provider was accessed. Treat potential weaknesses as review findings until equivalent isolated endpoint tests establish reach and impact.

| Observation | Decision before transfer |
| --- | --- |
| Distinct unknown-user and wrong-password responses, and student details in the pre-OTP response | Agree on generic credential errors, consistent bounded verification work and minimal OTP responses. Test UI behavior and different account states. |
| Staff authentication supports sessionless and versionless legacy paths, and caches account attributes | Require current account/session/role for protected Python routes. Decide explicitly how sessionless marketplace users reauthenticate. Do not depend on a stale cache for revocation or suspension. |
| Refresh consumption and replacement are separate writes | Use a single transaction with guarded rotation and an approved replay policy. Test race with logout and password change before any transfer. |
| Multiple proof and access purposes share signing infrastructure | Use distinct validation rules and action scope. Reassess shared legacy OTP namespace, stored code format, dev bypass, resend and consumption rules. Use mocked delivery and synthetic codes. |
| CSRF and stored tokens | Preserve header-based bearer behavior and explicit CORS. Treat browser script access and XSS as material. Review cookie/CSRF design separately if credentials later move into cookies. |
| Rate limits and logging | Preserve actor/IP protections with trusted proxy configuration, bound input sizes and bcrypt concurrency, avoid attacker-triggered account lockout, and log only allowlisted event/outcome/correlation data. Never log credentials, contact data, request bodies, path tokens or provider results. |

## Fee fixture review

A one-line separate patch adds `feeDecision: 'LEGACY'` to the mocked active enrollment rows used by legacy payment tests. The replayed migration makes this field non-null with a LEGACY default and enumerates `SELECTED`, `NO_FEE` and `LATER` as other states. The controller requires LEGACY for the after-join case. The correction makes the fictional enrollment consistent with intended **legacy** input. It does not weaken any assertion or settle fee policy for a different enrollment state. The patch remains unapplied in the dedicated branch. Review it independently with the integration owner before touching shared tests. [Fee patch](evidence/m2-fee-fixture-review.patch) · [Migration](../../server/prisma/migrations/20261010100000_explicit_enrollment_fees/migration.sql)

The original suite has two failing positive cases and the corrected temporary fixture passes all nine. Separately, the payment controller checks ownership and installment eligibility across active enrollments using separate predicates. Review whether collection requires permission for the exact target batch. This could be consequential if the intended policy is stricter. The stale fixture and passing control do not establish an authorization bypass.

## Catalog readiness

The assigned database verifies 38 Prisma checksums and four read projections across Admin, Institute, AdminSession and RefreshToken. Inspect full tables and confirm catalog metadata, exact role strings, credentials, nullable institute/session IDs, relationships and timestamp semantics before proposing any narrowly scoped writer grants. Runtime M1 grants deny sensitive columns and all writes. OTP, InviteToken, super-admin security and tenant/enrollment mappings require separate review before their routes enter scope.

None of the five drift tables changes credentials, sessions, institute membership, enrollments or role permissions in the proposed staff slice. `FeeRecord` is indirectly linked to Student via deletion semantics and remains excluded. `LearningRevision` and `LearningSegment` have SQL-generated FTS and stay out of authentication writes. `PlanSubscription` and `PlanSubscriptionCharge` remain billing-owned despite plan information in legacy responses. Use scoped Institute reads for relevant flags. Keep Prisma the only migration authority and notify the integration owner if a new schema change becomes necessary. [M1 catalog report](M1_SCHEMA_PARITY_REPORT.md)
