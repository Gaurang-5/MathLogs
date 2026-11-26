# API compatibility matrix

## M1 ownership and common contracts

The 280-row Express registry retains ownership of every existing business endpoint. The isolated Python service owns only `GET /livez` (200), `GET /readyz` (200/503) and `GET /version` (200), on its own loopback port. No gateway routing or legacy endpoint replacement occurred.

`backend/mathlogs/contracts.py` provides explicit camelCase aliases, missing-versus-null handling via `exclude_unset`, millisecond UTC formatting for contracts that interpret naive timestamps as UTC, and guarded Decimal-to-JSON-number conversion. Tests cover synthetic pagination fields and unsafe numeric values. These helpers are opt-in per verified route; there is no invented universal pagination envelope. Foundation validation uses sanitized 422 errors, with separate codes for operational 404/405/500/503/504 responses. Existing Express error/status semantics still require route-specific golden fixtures in M2 and later phases. No ORM response auto-exposure is allowed.

The [endpoint registry](evidence/api-endpoints.csv) indexes 280 explicit method/path or method/pattern registrations from the six Express entry and router files. It records source locations, mount policy, declared middleware and handlers, and serving owner. It includes aliases, the conditional debug route, raw webhook, redirects and SPA fallback. Express-generated HEAD/OPTIONS behavior and static file matching belong to the gateway compatibility tests. Source entries establish declared routes. Runtime startup, gates and handler-level policy still need independent verification.

| Family | Contract emphasis | Transfer |
| --- | --- | --- |
| Health, metrics, static and SEO | Existing health and protected metrics, redirects, fallback routing and cache headers. Give isolated Python liveness/readiness separate ownership until reviewed. | M1 foundation, M8 gateway |
| Auth and support | Bearer, refresh rotation, session revocation, validation/error details, scope restrictions and feature flags. | M2 |
| Core and public | Tenant/batch scoping, admissions and enrollment transitions, pagination, phone lookup, identifiers, links, redirects and file output. | M3 |
| Exams, marks and quizzes | Conflicts, offline idempotency, historical marks, quiz limits, timing, autosaves and report/media contracts. | M4 |
| Financial routes and raw webhook | Fee mode, decimal/paise compatibility, amounts and timestamps, PDF/report sorting, payment signatures and duplicate handling. | M5 |
| Provider and worker contracts | Stable job status and retry behavior, protected assets and download links. | M6 |
| Intelligence | Allowlisted gates, revision/ETag and idempotency headers, cursor scope, resource rights, query rejection and source citations. | M7 |

Capture legacy golden requests and responses from synthetic fixtures with providers stubbed. Track per operation client use, query/body rules, aliases, missing vs null, content type and streamed data, status/error body, stale token and tenant denial, concurrency and provider effects. Normalize only documented nondeterminism such as random identifiers and dates. Use exact external datetime formatting, camelCase aliases, legacy number/boolean coercion where observed, and legacy status/error mapping instead of FastAPI defaults where they differ. Compare PDF contents and headers, QR destinations, redirect status and target, upload limits, receipt signatures and caching. Preserve raw webhook bytes before parsing. Validate installed web and Expo workflows against the same versioned scenarios. [Web API](../../client/src/utils/api.ts) · [Expo API](../../mobile/services/api.ts)

Publish OpenAPI where contracts are verified. Keep Express ownership for every row until route tests, authorization, successful staging and an explicit change to the registry. Use separate equivalent database snapshots for write comparisons. Shared-database shadow checks are read-only and provider-free. Cover browser preflight, retries and paused or outdated app versions.


## M2A authentication inventory

Express retains all currently registered authentication, session, invite and learner flows. Python retains its three operational endpoints. The [M2A contract inventory](M2_AUTHENTICATION_AUTHORIZATION.md) distinguishes staff, learner, guest, proof and support credentials, documents their client behavior, and proposes a narrow first implementation slice for explicit review. The [policy matrix](M2_AUTHORIZATION_POLICY_MATRIX.md) records tenant, ownership and enrollment gates. Library compatibility is recorded separately from future endpoint verification. No routing or session ownership changed.


## M2B local ownership

The [M2B route inventory](evidence/m2b-endpoint-ownership.csv) records the isolated FastAPI methods and paths. Authentication writes require a local synthetic database. Express retains production ownership and all existing registrations in the original registry. The [M2B report](M2B_LOCAL_AUTHENTICATION.md) records staff HTTP parity, the tested learner and support flows, and intentional differences.

### M2B identity and privileged contracts

The fixture harness passed 39 HTTP assertions per runtime on separate PostgreSQL databases with equivalent synthetic records. It checked status codes, JSON field names, cookies, signing claims and database effects with in-memory email and WhatsApp mocks. The table combines measured outcomes and source review. [Finalization report and evidence](M2B_FINALIZATION.md)

| Flow | Express reference | FastAPI fixture and Integration decision |
| --- | --- | --- |
| OTP send and cooldown | Staff resend returns 429 during cooldown. Send responses can distinguish whether the account exists. | Generic 200 acknowledges the request without confirming delivery or account existence. During cooldown only the first request sends a code. Keep a client countdown for both responses and retain the entered contact throughout retry. |
| Account selection | The staff and learner selection proofs remain valid for their lifetime. The learner OTP send response includes one learner summary. | Profiles appear after proof and selection consumes it. Clients should disable duplicate selection requests and restart OTP after an expired, consumed or lost selection response. Keep the selected role and tenant from the verified response. |
| Learner credential | The learner token lasts 30 days. The web client stores it under the institute slug. | The token lasts one hour and requires current enrollment. Before changing routing, confirm that web and mobile can reauthenticate the same learner in the same institute and return to the original screen. |
| In-progress assessment | The web quiz client reopens the existing submission using its server identity and merges server autosave data with the local draft. Its autosave uses the stored learner bearer and currently swallows failures. | Session expiry during an attempt still needs staged validation. Preserve the original attempt, draft, server deadline, and existing submission result across reauthentication or reconnect. Resume only after verifying the same learner and tenant. Never create a second attempt or extend its deadline during recovery. |
| Mobile signup | Returns a staff token pair after creating a Basic account and setting business ownership fields. After a successful signup, repeating the request returns 409 for the existing phone. | Consumes the signup proof and returns 401 on reuse. If the response is lost, use a fresh OTP sign-in for the new account. Before retrying signup, prove phone possession and resolve account state without disclosing account existence publicly. |
| Setup invite and lost response | Resend distinguishes unknown and already-set-up phones. Used invite lookup returns 400. A recent successful activation can return another response on retry with the same link. | Resend is generic and used invite lookup returns 404. A used link stays consumed. A client that loses the activation response should offer fresh OTP sign-in or an authorized recovery path using the original verified contact. Verify the account and preferences were created once. |
| Super-admin reauthentication | Ties the challenge to the administrator and action class. | FastAPI also binds verification and consumption to the issuing staff session. Continue with that same session and action. If it expires, changes or loses its action response, request fresh verification and check the prior action's status before retrying. |
| Support delegation | Authorizes a limited set of business routes through the target institute admin. | FastAPI issues a tenant-bound support principal tied to the operator session. A delegated credential cannot act as a regular staff session. Business routes remain with Express. |
| Distributed OTP throttling | Express rate limiting depends on runtime configuration, with additional cooldown and privileged challenge controls. | The fixture uses in-process limits for ordinary OTP attempts. Before multi-worker or production use, agree on shared atomic limits per purpose, contact and network source, with tested expiry and behavior when the limiter store is unavailable. |
| Marketplace ownership, contact and listing | Express mobile signup marks the account claimed, writes the signup phone into public and delivery fields, and initially leaves the listing private. | FastAPI creates Basic fixture records using the private contact and the schema's unclaimed and unlisted defaults. Separate proof of account control from listing consent. Integration and Marketplace need to agree on which workflow may publish a contact or flip a listing. Keep recovery and delivery contact private unless the owner deliberately supplies public contact information. |
