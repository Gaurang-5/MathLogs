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
